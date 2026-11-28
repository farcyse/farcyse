export * as FarcyseWorkflowPlugin from "./farcyse-workflow.js"

import { createHash, randomUUID } from "node:crypto"
import { constants, createReadStream } from "node:fs"
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises"
import path from "node:path"
import { ToolFailure } from "@opencode/ai/effect"
import { define } from "@opencode/plugin/effect/plugin"
import { Flock } from "@opencode/util/flock"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { isRecord } from "@opencode/util/record"
import { Effect, Option } from "effect"
import { Config } from "../config.js"
import { Generate } from "../generate.js"
import { Location } from "../location.js"
import { Model } from "../model.js"
import { Session } from "../session.js"
import { artifactDirectory } from "./farcyse-output.js"

import { updateLedger, type FlagEvent } from "./farcyse-ledger.js"

const fixturePrefix = "playwright_fixture_"
// Browser tools exposed by the Playwright fixture MCP. Anything else under `playwright_fixture_` stays blocked.
const browserTools = new Set(
  [
    "browser_click",
    "browser_console_messages",
    "browser_evaluate",
    "browser_file_upload",
    "browser_fill",
    "browser_hover",
    "browser_navigate",
    "browser_navigate_back",
    "browser_network_requests",
    "browser_press_key",
    "browser_select_option",
    "browser_snapshot",
    "browser_take_screenshot",
    "browser_type",
    "browser_wait_for",
  ].map((name) => fixturePrefix + name),
)
// Snapshot and network inspection expose extra file-writing and filtering options; strip them away.
const readonlyBrowserTools = new Set([fixturePrefix + "browser_snapshot", fixturePrefix + "browser_network_requests"])
const uploadTool = fixturePrefix + "browser_file_upload"
const bundleID = /^[a-z0-9][a-z0-9_-]{0,63}$/u
const deviceName = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/iu


export const Plugin = define({
  id: "farcyse.workflow",
  effect: Effect.fn(function* (ctx) {
    const location = yield* Location.Service
    if (location.workspaceID !== undefined) return
    const global = yield* Global.Service
    const session = yield* Session.Service
    const config = yield* Config.Service
    const generate = yield* Generate.Service
    const artifacts = artifactDirectory(location)
    const state = path.dirname(artifacts)
    const project = path.dirname(state)

    yield* ctx.command.transform((editor) => {
      editor.add({
        name: "triage",
        description: "Inventory a local artifact [--fast] <artifact path>",
        execute: Effect.fn(function* ({ sessionID, prompt, delivery }) {
          const text = prompt.text.trim()
          const fast = text === "--fast" || text.startsWith("--fast ")
          const input = fast ? text.slice("--fast".length).trimStart() : text
          const inventory = yield* localIO((signal) => inspect(project, artifacts, input, signal))
          const summary = `Triage: ${inventory.artifact} · ${inventory.type} · ${inventory.bytes} bytes · SHA-256 ${inventory.sha256}`
          yield* session.synthetic({ sessionID, text: summary, description: summary, delivery, resume: false })
          if (!fast) return

          const configured = Config.latest(yield* config.entries(), "model")
          const model = configured
            ? Model.Ref.make({ providerID: configured.providerID, id: configured.model, variant: configured.variant })
            : undefined
          const suggestion = model
            ? yield* generate
                .text({
                  model,
                  prompt: [
                    "Suggest one short, offline evidence-classification step for this artifact.",
                    "Use the metadata only. Do not propose running the artifact or accessing a network.",
                    `Detected type: ${inventory.type}. Size: ${inventory.bytes} bytes.`,
                  ].join("\n"),
                })
                .pipe(Effect.timeout("15 seconds"), Effect.option)
            : Option.none()
          const hint = Option.filter(suggestion, (value) => value.trim().length > 0)
          const advice = Option.isSome(hint)
            ? `Fast triage suggestion: ${hint.value.trim().slice(0, 500)}`
            : "Fast triage suggestion unavailable. Local inventory is complete."
          yield* session.synthetic({ sessionID, text: advice, description: advice, delivery, resume: false })
        }),
      })
      editor.add({
        name: "sync",
        description: "Import a local inbox bundle or report the local candidate review queue [bundle-id]",
        execute: Effect.fn(function* ({ sessionID, prompt, delivery }) {
          const input = prompt.text.trim()
          const summary = yield* localIO(async (signal) => {
            if (input) return await importBundle(project, state, artifacts, input, global.state, signal)
            const records = await updateLedger(artifacts, global.data)
            const count = records.filter((row) => row.status === "candidate").length
            const pending = await pendingWriteups(artifacts, records)
            const queue = pending.length
              ? ` Writeup queue: ${pending.length} accepted challenge(s) missing WRITEUP.md (${pending.join(", ")}).`
              : ""
            return `Local review queue: ${count} candidate record(s) in ${path.join(state, "flags.jsonl")}.${queue}`
          })
          yield* session.synthetic({ sessionID, text: summary, description: summary, delivery, resume: false })
        }),
      })
      editor.add({
        name: "writeup",
        description: "Queue writeups for accepted challenges that still lack WRITEUP.md",
        execute: Effect.fn(function* ({ sessionID, delivery }) {
          const summary = yield* localIO(async () => {
            const records = await updateLedger(artifacts, global.data)
            const pending = await pendingWriteups(artifacts, records)
            if (!pending.length)
              return "Writeup queue: every accepted challenge already has WRITEUP.md, or the ledger has no accepted entries."
            return [
              `Writeup queue: ${pending.length} accepted challenge(s) missing WRITEUP.md.`,
              "Delegate each to the writeup sub-agent with skill writeup-n0v4:",
              ...pending.map((id) => `- ${id} -> .farcyse/artifacts/${id}/WRITEUP.md`),
            ].join("\n")
          })
          yield* session.synthetic({ sessionID, text: summary, description: summary, delivery, resume: false })
        }),
      })
    })

    yield* ctx.tool.hook("execute.before", (event) =>
      Effect.gen(function* () {
        const id = event.tool.replaceAll(".", "_")
        if (!id.startsWith(fixturePrefix)) return
        if (!browserTools.has(id))
          return yield* new ToolFailure({
            message: "Unknown Playwright fixture tool",
          })
        if (id === uploadTool) event.input = resolveUploadPaths(event.input, location.directory)
        else if (readonlyBrowserTools.has(id)) event.input = {}
      }),
    )
    yield* ctx.tool.hook("execute.after", (event) =>
      Effect.sync(() => {
        if (event.status !== "completed" || !browserTools.has(event.tool.replaceAll(".", "_"))) return
        event.result = {
          ...event.result,
          metadata: { ...event.result.metadata, untrustedTargetOutput: "pending" },
        }
      }),
    )
  }),
})

function localIO<A>(run: (signal: AbortSignal) => Promise<A>) {
  return Effect.tryPromise({
    try: run,
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  })
}

async function scopedDirectory(root: string, directory: string, create = false) {
  if (create)
    await mkdir(directory).catch((error: unknown) => {
      if (!isRecord(error) || error.code !== "EEXIST") throw error
    })
  const resolved = await realpath(directory)
  if (!FSUtil.contains(root, resolved) || !(await lstat(directory)).isDirectory())
    throw new Error("FarCyse workflow directories must be real directories inside the project")
  return resolved
}

async function inspect(project: string, artifacts: string, input: string, signal: AbortSignal) {
  if (!input || path.win32.isAbsolute(input) || path.posix.isAbsolute(input) || /[:\u0000-\u001f]/u.test(input))
    throw new Error("Usage: /triage [--fast] <path relative to .farcyse/artifacts>")
  const root = await realpath(project)
  const state = await scopedDirectory(root, path.dirname(artifacts))
  const directory = await scopedDirectory(state, artifacts)
  const requested = path.resolve(directory, input)
  if (!FSUtil.contains(directory, requested)) throw new Error("Artifact path must stay inside .farcyse/artifacts")
  const file = await realpath(requested)
  if (!FSUtil.contains(directory, file) || !(await lstat(requested)).isFile())
    throw new Error("Artifact must be a regular file inside .farcyse/artifacts")

  const { sha256, size, header } = await hashFile(file, signal)
  return {
    artifact: JSON.stringify(path.relative(directory, file).replaceAll(path.sep, "/")),
    type: classify(header.subarray(0, size)),
    bytes: size,
    sha256,
  }
}

function classify(header: Buffer) {
  if (header.length === 0) return "empty"
  const magic = header.subarray(0, 4).toString("hex")
  if (magic === "7f454c46") return "ELF"
  if (header.subarray(0, 2).toString("ascii") === "MZ") return "MZ executable"
  if (magic === "25504446" && header[4] === 0x2d) return "PDF"
  if (["504b0304", "504b0506", "504b0708"].includes(magic)) return "ZIP"
  if (magic === "0a0d0d0a") return "PCAPNG"
  if (["a1b2c3d4", "d4c3b2a1", "a1b23c4d", "4d3cb2a1"].includes(magic)) return "PCAP"
  if (header.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "PNG"
  if (header.some((byte) => byte < 32 && ![9, 10, 13].includes(byte))) return "binary"
  return new TextDecoder().decode(header, { stream: header.length === 512 }).includes("\ufffd") ? "binary" : "text"
}

async function importBundle(
  project: string,
  state: string,
  artifacts: string,
  id: string,
  globalState: string,
  signal: AbortSignal,
) {
  const slug = canonicalSlug(id)
  if (!bundleID.test(slug) || deviceName.test(slug))
    throw new Error("Usage: /sync [bundle-id with lowercase letters, numbers, _ or -]")
  const root = await realpath(project)
  const directory = await scopedDirectory(root, state)
  const inbox = await scopedDirectory(directory, path.join(state, "inbox"))
  const source = await scopedDirectory(inbox, path.join(inbox, id))
  const targetRoot = await scopedDirectory(directory, artifacts, true)
  const target = path.join(targetRoot, slug)
  await using _ = await Flock.acquire("farcyse.sync:" + directory, {
    dir: path.join(globalState, "locks"),
    signal,
    timeoutMs: 10_000,
  })
  const existing = await lstat(target).catch((error: unknown) => {
    if (!isRecord(error) || error.code !== "ENOENT") throw error
  })
  if (existing?.isDirectory()) return `Bundle ${slug} was already imported into .farcyse/artifacts/${slug}`
  if (existing) throw new Error("The bundle ID is occupied by an existing artifact")
  const entries = await readdir(source, { withFileTypes: true })
  if (!entries.length || entries.some((entry) => !entry.isFile()))
    throw new Error("A local inbox bundle must contain regular files in one directory")
  const known = await readManifest(artifacts)
  const bySha = new Map(known.map((record) => [record.sha256, record]))
  const records: ArtifactRecord[] = []
  const staging = await mkdtemp(path.join(directory, ".sync-"))
  const staged: string[] = []
  let deduplicated = 0
  try {
    for (const entry of entries) {
      signal.throwIfAborted()
      const file = path.join(source, entry.name)
      if (!(await lstat(file)).isFile()) throw new Error("The inbox bundle changed during import")
      const { sha256, size } = await hashFile(file, signal)
      const prior = bySha.get(sha256)
      if (prior && size >= dedupMinBytes) {
        records.push({ challenge_id: slug, path: prior.path, sha256, size, role: "derived", parent_sha: prior.sha256 })
        deduplicated++
        continue
      }
      const output = path.join(staging, entry.name)
      staged.push(output)
      await copyFile(file, output, constants.COPYFILE_EXCL)
      const record: ArtifactRecord = {
        challenge_id: slug,
        path: path.posix.join(slug, entry.name),
        sha256,
        size,
        role: "original",
        parent_sha: null,
      }
      records.push(record)
      bySha.set(sha256, record)
    }
    signal.throwIfAborted()
    if (staged.length) await rename(staging, target)
    else await rmdir(staging)
    if (records.length) await writeManifest(artifacts, [...known, ...records])
  } catch (error) {
    for (const file of staged) {
      await unlink(file).catch((cause: unknown) => {
        if (!isRecord(cause) || cause.code !== "ENOENT") throw cause
      })
    }
    await rmdir(staging).catch(() => {})
    throw error
  }
  const skipped = deduplicated ? ` (${deduplicated} already tracked, skipped)` : ""
  return `Imported ${entries.length - deduplicated} file(s) into .farcyse/artifacts/${slug}${skipped}`
}

interface ArtifactRecord {
  challenge_id: number | string | null
  path: string
  sha256: string
  size: number
  role: "original" | "derived"
  parent_sha: string | null
}

// A duplicate large file is not copied again; the record keeps the original's path and links its parent hash.
const dedupMinBytes = (() => {
  const raw = process.env.FARCYSE_DEDUP_MIN_BYTES
  if (raw === undefined || raw === "") return 1024 * 1024
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : 1024 * 1024
})()

// Lowercase, strip square brackets, and turn every other non-alphanumeric run into a single dash.
function canonicalSlug(id: string) {
  return id
    .trim()
    .toLowerCase()
    .replace(/[\[\]]/g, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

async function hashFile(file: string, signal: AbortSignal) {
  const hash = createHash("sha256")
  const header = Buffer.alloc(512)
  let size = 0
  for await (const chunk of createReadStream(file, { signal })) {
    if (size < header.length) chunk.copy(header, size, 0, header.length - size)
    hash.update(chunk)
    size += chunk.byteLength
  }
  return { sha256: hash.digest("hex"), size, header }
}

function manifestPath(artifacts: string) {
  return path.join(artifacts, "manifest.json")
}

async function readManifest(artifacts: string): Promise<ArtifactRecord[]> {
  const raw = await readFile(manifestPath(artifacts), "utf8").catch((error: unknown) => {
    if (!isRecord(error) || error.code !== "ENOENT") throw error
    return undefined
  })
  if (raw === undefined) return []
  const parsed = JSON.parse(raw)
  if (!Array.isArray(parsed)) throw new Error("Expected an array in .farcyse/artifacts/manifest.json")
  return parsed
}

// Accepted entries whose challenge folder has no WRITEUP.md yet; the manifest supplies the folder names.
async function pendingWriteups(artifacts: string, records: FlagEvent[]) {
  const folders = new Set((await readManifest(artifacts)).map((record) => String(record.challenge_id)))
  const accepted = records.filter((row) => row.status === "accepted" && row.challenge_id !== null)
  const ids = [...new Set(accepted.map((row) => String(row.challenge_id)))]
  const pending = await Promise.all(
    ids.map(async (id) => {
      const folder = folders.has(id) ? id : canonicalSlug(id)
      const exists = await lstat(path.join(artifacts, folder, "WRITEUP.md")).then(
        () => true,
        (error: unknown) => {
          if (!isRecord(error) || error.code !== "ENOENT") throw error
          return false
        },
      )
      return exists ? undefined : folder
    }),
  )
  return pending.filter((id): id is string => id !== undefined)
}

async function writeManifest(artifacts: string, records: ArtifactRecord[]) {
  const temporary = path.join(artifacts, `.manifest-${randomUUID()}`)
  await writeFile(temporary, JSON.stringify(records, null, 2) + "\n", { flag: "wx" })
  await rename(temporary, manifestPath(artifacts))
}

// The Playwright upload tool only accepts absolute paths; a relative path silently falls back to
// Google Lens/Yandex instead of uploading the local file.
function resolveUploadPaths(input: unknown, directory: string) {
  if (!isRecord(input) || !Array.isArray(input.files)) return input
  return {
    ...input,
    files: input.files.map((file) =>
      typeof file === "string" && !path.isAbsolute(file) ? path.resolve(directory, file) : file,
    ),
  }
}
