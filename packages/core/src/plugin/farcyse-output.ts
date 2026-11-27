export * as FarcyseOutputPlugin from "./farcyse-output.js"

import { createHash, randomUUID } from "node:crypto"
import { link, mkdir, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { define } from "@opencode/plugin/effect/plugin"
import { Global } from "@opencode/util/global"
import { isRecord } from "@opencode/util/record"
import { Effect, Option, Queue, Schema } from "effect"
import { Location } from "../location.js"

const defaultPattern = String.raw`CTF\{[^}]+\}`
const decodeBlacklist = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)))
const maxQueuedPages = 32

export function artifactDirectory(location: Location.Info) {
  const project = location.project.directory
  const directory = project === path.parse(project).root ? location.directory : project
  return path.join(directory, ".farcyse", "artifacts")
}

export function candidateDirectory(data: string, artifacts: string) {
  return path.join(data, "flag-candidates", digest(artifacts))
}

interface Page {
  readonly source: string
  readonly text: string
}

export const Plugin = define({
  id: "farcyse.tool-output",
  effect: Effect.fn(function* (ctx) {
    const location = yield* Location.Service
    if (location.workspaceID !== undefined) return
    const global = yield* Global.Service
    const directory = artifactDirectory(location)
    const report = candidateDirectory(global.data, directory)
    const pattern = process.env.FARCYSE_FLAG_REGEX ?? defaultPattern
    const blacklist = decodeBlacklist(process.env.FARCYSE_FLAG_BLACKLIST ?? "[]")

    const validPattern = yield* Effect.try(() => {
      if (!pattern || pattern.length > 1024) throw new Error("Invalid pattern length")
      return new RegExp(pattern, "g").source
    }).pipe(Effect.option)
    if (Option.isNone(validPattern))
      yield* Effect.logWarning("Invalid FARCYSE_FLAG_REGEX. Flag harvesting is disabled.")
    if (Option.isNone(blacklist))
      yield* Effect.logWarning("FARCYSE_FLAG_BLACKLIST must be a JSON array of strings. Flag harvesting is disabled.")

    const pages =
      Option.isSome(validPattern) && Option.isSome(blacklist) ? yield* Queue.dropping<Page>(maxQueuedPages) : undefined
    if (pages && Option.isSome(validPattern) && Option.isSome(blacklist)) {
      const pattern = validPattern.value
      const rejected = Array.from(new Set(blacklist.value))
      yield* Queue.take(pages).pipe(
        Effect.flatMap((page) =>
          Effect.gen(function* () {
            const matches = yield* scan(page.text, pattern, rejected).pipe(Effect.timeoutOption("2 seconds"))
            if (Option.isNone(matches)) return yield* Effect.logWarning("FarCyse flag scan timed out")
            if (matches.value.length === 0) return
            yield* Effect.tryPromise(() => save(report, page.source, matches.value))
          }).pipe(Effect.catch(() => Effect.logWarning("FarCyse could not scan or save local flag candidates"))),
        ),
        Effect.forever,
        Effect.forkScoped,
      )
    }

    yield* ctx.tool.hook("execute.after", (event) =>
      Effect.sync(() => {
        if (event.status !== "completed") return
        const { output, content, metadata } = event.result
        const terminal = ["shell", "bash", "kali_tmux"].includes(event.tool)
        if (!terminal && event.tool !== "read") return
        const source = terminal
          ? `terminal:${event.tool}/${event.sessionID}/${event.id}`
          : metadata?.farcyseArtifactPath
        if (typeof source !== "string" && source !== null) return
        event.result = { ...event.result, metadata: { ...metadata, untrustedTargetOutput: "pending" } }
        if (!pages || typeof source !== "string") return
        if (!terminal) {
          if (isRecord(output) && output.type === "text" && typeof output.content === "string")
            Queue.offerUnsafe(pages, { source: path.join(directory, source), text: output.content })
          return
        }
        if (isRecord(output) && typeof output.output === "string") {
          Queue.offerUnsafe(pages, { source, text: output.output })
          return
        }
        if (typeof content === "string") Queue.offerUnsafe(pages, { source, text: content })
        else
          for (const part of content ?? []) {
            if (part.type === "text") Queue.offerUnsafe(pages, { source, text: part.text })
          }
      }),
    )
  }),
})

// Keep the fixed script in the bundle. The operator's pattern and untrusted artifact text
// cross the worker boundary as data, so regex execution stays off the tool's event loop.
const scanner = `
  const { parentPort, workerData } = require("node:worker_threads")
  const { text, source, rejected } = workerData
  const blacklist = new Set(rejected)
  const candidates = new Set()
  for (const [candidate] of text.matchAll(new RegExp(source, "g"))) {
    if (!candidate || candidate.length > 512 || blacklist.has(candidate)) continue
    candidates.add(candidate)
    if (candidates.size === 32) break
  }
  parentPort.postMessage([...candidates])
`

const scan = (text: string, source: string, rejected: string[]) =>
  Effect.tryPromise(async (signal) => {
    const { Worker } = await import("node:worker_threads")
    signal.throwIfAborted()
    const worker = new Worker(scanner, { eval: true, workerData: { text, source, rejected } })
    const stop = () => void worker.terminate()
    signal.addEventListener("abort", stop, { once: true })
    try {
      return await new Promise<readonly string[]>((resolve, reject) => {
        worker.once("message", resolve)
        worker.once("error", reject)
        worker.once("exit", () => reject(new Error("Flag scanner stopped")))
      })
    } finally {
      signal.removeEventListener("abort", stop)
      stop()
    }
  })

const digest = (value: string) => createHash("sha256").update(value).digest("hex")

async function save(directory: string, source: string, candidates: readonly string[]) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  for (const candidate of candidates) {
    const file = path.join(directory, digest(candidate) + ".json")
    const staging = file + "." + randomUUID() + ".tmp"
    // Publish only complete records. An existing path means another scan already reported this candidate.
    try {
      await writeFile(staging, JSON.stringify({ candidate, source }) + "\n", { flag: "wx", mode: 0o600 })
      await link(staging, file).catch((error: unknown) => {
        if (!isRecord(error) || error.code !== "EEXIST") throw error
      })
    } finally {
      await unlink(staging).catch((error: unknown) => {
        if (!isRecord(error) || error.code !== "ENOENT") throw error
      })
    }
  }
}
