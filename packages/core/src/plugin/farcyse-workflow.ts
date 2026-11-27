export * as FarcyseWorkflowPlugin from "./farcyse-workflow.js"

import { createHash } from "node:crypto"
import { constants, createReadStream } from "node:fs"
import { copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rename, rmdir, unlink } from "node:fs/promises"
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
import { artifactDirectory, candidateDirectory } from "./farcyse-output.js"

const fixturePrefix = "playwright_fixture_"
const fixtureTools = new Set([fixturePrefix + "browser_snapshot", fixturePrefix + "browser_network_requests"])
const bundleID = /^[a-z0-9][a-z0-9_-]{0,63}$/u
const deviceName = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/iu
const reportName = /^[0-9a-f]{64}\.json$/u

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
            const queue = candidateDirectory(global.data, artifacts)
            const records = await readdir(queue, { withFileTypes: true }).catch((error: unknown) => {
              if (!isRecord(error) || error.code !== "ENOENT") throw error
              return []
            })
            const count = records.filter((entry) => entry.isFile() && reportName.test(entry.name)).length
            return `Local review queue: ${count} candidate record(s) in ${queue}`
          })
          yield* session.synthetic({ sessionID, text: summary, description: summary, delivery, resume: false })
        }),
      })
    })

    yield* ctx.tool.hook("execute.before", (event) =>
      Effect.gen(function* () {
        const id = event.tool.replaceAll(".", "_")
        if (!id.startsWith(fixturePrefix)) return
        if (!fixtureTools.has(id))
          return yield* new ToolFailure({
            message: "The Playwright fixture server only supports snapshot and network inspection",
          })
        // The MCP tools also expose file-writing and filtering options.
        event.input = {}
      }),
    )
    yield* ctx.tool.hook("execute.after", (event) =>
      Effect.sync(() => {
        if (event.status !== "completed" || !fixtureTools.has(event.tool.replaceAll(".", "_"))) return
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

  const hash = createHash("sha256")
  const header = Buffer.alloc(512)
  let bytes = 0
  for await (const chunk of createReadStream(file, { signal })) {
    if (bytes < header.length) chunk.copy(header, bytes, 0, header.length - bytes)
    hash.update(chunk)
    bytes += chunk.byteLength
  }
  return {
    artifact: JSON.stringify(path.relative(directory, file).replaceAll(path.sep, "/")),
    type: classify(header.subarray(0, bytes)),
    bytes,
    sha256: hash.digest("hex"),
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
  if (!bundleID.test(id) || deviceName.test(id))
    throw new Error("Usage: /sync [bundle-id with lowercase letters, numbers, _ or -]")
  const root = await realpath(project)
  const directory = await scopedDirectory(root, state)
  const inbox = await scopedDirectory(directory, path.join(state, "inbox"))
  const source = await scopedDirectory(inbox, path.join(inbox, id))
  const targetRoot = await scopedDirectory(directory, artifacts, true)
  const target = path.join(targetRoot, id)
  await using _ = await Flock.acquire("farcyse.sync:" + directory, {
    dir: path.join(globalState, "locks"),
    signal,
    timeoutMs: 10_000,
  })
  const existing = await lstat(target).catch((error: unknown) => {
    if (!isRecord(error) || error.code !== "ENOENT") throw error
  })
  if (existing?.isDirectory()) return `Bundle ${id} was already imported into .farcyse/artifacts/${id}`
  if (existing) throw new Error("The bundle ID is occupied by an existing artifact")
  const entries = await readdir(source, { withFileTypes: true })
  if (!entries.length || entries.some((entry) => !entry.isFile()))
    throw new Error("A local inbox bundle must contain regular files in one directory")
  const staging = await mkdtemp(path.join(directory, ".sync-"))
  const staged: string[] = []
  try {
    for (const entry of entries) {
      signal.throwIfAborted()
      const file = path.join(source, entry.name)
      const output = path.join(staging, entry.name)
      if (!(await lstat(file)).isFile()) throw new Error("The inbox bundle changed during import")
      staged.push(output)
      await copyFile(file, output, constants.COPYFILE_EXCL)
    }
    signal.throwIfAborted()
    await rename(staging, target)
  } catch (error) {
    for (const file of staged) {
      await unlink(file).catch((cause: unknown) => {
        if (!isRecord(cause) || cause.code !== "ENOENT") throw cause
      })
    }
    await rmdir(staging)
    throw error
  }
  return `Imported ${entries.length} file(s) into .farcyse/artifacts/${id}`
}
