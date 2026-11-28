import { type FileHandle, lstat, mkdir, open, readdir, readFile, realpath } from "node:fs/promises"
import { createHash } from "node:crypto"
import path from "node:path"
import { Flock } from "@opencode/util/flock"
import { isRecord } from "@opencode/util/record"

export interface FlagEvent {
  challenge_id: number | string | null
  title: string
  flag: string
  status: "candidate" | "verified_submit" | "accepted" | "rejected"
  source: "solver" | "strings" | "derived" | "team"
  evidence_path: string
  attempts_left: number | null
  api_response: unknown
  // File/key (checker-only) solves have no flag string; the default is a normal flag submission.
  submission_type?: "flag" | "file"
  artifact_paths?: string[]
}

export function candidate(flag: string, evidence_path: string): FlagEvent {
  return {
    challenge_id: null,
    title: "",
    flag,
    status: "candidate",
    source: "strings",
    evidence_path,
    attempts_left: null,
    api_response: null,
  }
}

async function optional<T>(operation: Promise<T>) {
  return operation.catch((error: unknown) => {
    if (!isRecord(error) || error.code !== "ENOENT") throw error
    return undefined
  })
}

async function regular(file: string) {
  const stat = await optional(lstat(file))
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error(`Expected a regular file: ${file}`)
  return stat !== undefined
}

// The same lock covers legacy import, duplicate detection and appending across processes.
export async function updateLedger(artifacts: string, data: string, events: FlagEvent[] = []) {
  const directory = path.dirname(artifacts)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  if (!(await lstat(directory)).isDirectory()) throw new Error("Expected a real .farcyse directory")
  const file = path.join(await realpath(directory), "flags.jsonl")
  return Flock.withLock(
    file,
    async () => {
      const existing = (await regular(file)) ? await readFile(file, "utf8") : ""
      if (existing && !existing.endsWith("\n")) throw new Error("Incomplete final flag ledger record")
      const latest = new Map<string, FlagEvent>()
      const key = (row: FlagEvent) => JSON.stringify([row.challenge_id, row.flag])
      for (const line of existing.trimEnd().split("\n").filter(Boolean)) {
        const row: FlagEvent = JSON.parse(line)
        latest.set(key(row), row)
      }
      const legacy = path.join(data, "flag-candidates", createHash("sha256").update(artifacts).digest("hex"))
      const pending: FlagEvent[] = []
      for (const name of (await optional(readdir(legacy))) ?? []) {
        if (!/^[0-9a-f]{64}\.json$/.test(name)) continue
        const row = JSON.parse(await readFile(path.join(legacy, name), "utf8"))
        if (typeof row.candidate === "string" && typeof row.source === "string")
          pending.push(candidate(row.candidate, row.source))
      }
      const flat = path.join(directory, "flags.json")
      if (await regular(flat)) {
        const rows = JSON.parse(await readFile(flat, "utf8"))
        if (!Array.isArray(rows)) throw new Error("Expected an array in flags.json")
        for (const row of rows) {
          if (typeof row === "string") pending.push(candidate(row, flat))
          else if (isRecord(row) && typeof (row.flag ?? row.candidate) === "string") {
            const item = candidate(
              String(row.flag ?? row.candidate),
              typeof row.evidence_path === "string" ? row.evidence_path : flat,
            )
            if (typeof row.challenge_id === "number" || typeof row.challenge_id === "string")
              item.challenge_id = row.challenge_id
            if (typeof row.title === "string") item.title = row.title
            pending.push(item)
          } else throw new Error("Unrecognized legacy flag record")
        }
      }
      const lines: string[] = []
      for (const row of [...pending, ...events]) {
        if (row.status === "accepted" && row.api_response == null) throw new Error("accepted requires api_response")
        if (row.status === "candidate" && latest.has(key(row))) continue
        lines.push(JSON.stringify({ ts: new Date().toISOString(), ...row }) + "\n")
        latest.set(key(row), row)
      }
      if (lines.length) {
        await using handle: FileHandle = await open(file, "a", 0o600)
        await handle.writeFile(lines.join(""))
      }
      return Array.from(latest.values())
    },
    { dir: path.join(data, "locks") },
  )
}
