import { type FileHandle, lstat, mkdir, open, readdir, readFile, realpath, writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import path from "node:path"
import { Flock } from "@opencode/util/flock"
import { isRecord } from "@opencode/util/record"

export type FlagStatus = "candidate" | "verified_submit" | "accepted" | "rejected"
export type FlagSource = "solver" | "strings" | "derived" | "team"
export type FlagSubmissionType = "flag" | "file"

export interface FlagEvent {
  ts?: string
  challenge_id: number | string | null
  title: string
  category?: string
  flag: string
  submission_type?: FlagSubmissionType
  status: FlagStatus
  http_code?: number | null
  api_response: unknown
  evidence: string
  solver: FlagSource
  artifact_paths: string[]
  // Legacy compatibility fields retained in memory only when normalizing old rows.
  source?: FlagSource
  evidence_path?: string
  attempts_left?: number | null
}

export function candidate(flag: string, evidence_path: string): FlagEvent {
  return {
    challenge_id: null,
    title: "",
    flag,
    submission_type: "flag",
    status: "candidate",
    http_code: null,
    api_response: null,
    evidence: evidence_path,
    solver: "strings",
    artifact_paths: [],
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

function asStatus(value: unknown): FlagStatus | undefined {
  if (value === "candidate" || value === "verified_submit" || value === "accepted" || value === "rejected") return value
  if (value === true) return "accepted"
  return undefined
}

function asSource(value: unknown): FlagSource | undefined {
  if (value === "solver" || value === "strings" || value === "derived" || value === "team") return value
  return undefined
}

function asSubmissionType(value: unknown): FlagSubmissionType | undefined {
  if (value === "flag" || value === "file") return value
  return undefined
}

function normalizeFlagEvent(value: unknown): FlagEvent | undefined {
  if (!isRecord(value)) return undefined
  const flag = typeof value.flag === "string" ? value.flag : typeof value.candidate === "string" ? value.candidate : undefined
  if (flag === undefined) return undefined
  const status = asStatus(value.status) ?? (value.accepted === true ? "accepted" : undefined) ?? "candidate"
  const solver = asSource(value.solver) ?? asSource(value.source) ?? "strings"
  const evidence =
    typeof value.evidence === "string"
      ? value.evidence
      : typeof value.evidence_path === "string"
        ? value.evidence_path
        : ""
  const artifact_paths = Array.isArray(value.artifact_paths)
    ? value.artifact_paths.filter((item): item is string => typeof item === "string")
    : []
  const http_code =
    typeof value.http_code === "number"
      ? value.http_code
      : typeof value.http_status === "number"
        ? value.http_status
        : null
  const submission_type = asSubmissionType(value.submission_type) ?? "flag"
  const ts = typeof value.ts === "string" ? value.ts : typeof value.recorded_at === "string" ? value.recorded_at : undefined
  const category = typeof value.category === "string" ? value.category : undefined
  const title = typeof value.title === "string" ? value.title : ""
  const challenge_id =
    typeof value.challenge_id === "number" || typeof value.challenge_id === "string" ? value.challenge_id : null
  return {
    ...(ts ? { ts } : {}),
    challenge_id,
    title,
    ...(category ? { category } : {}),
    flag,
    submission_type,
    status,
    http_code,
    api_response: "api_response" in value ? value.api_response : null,
    evidence,
    solver,
    artifact_paths,
  }
}

function flagKey(row: FlagEvent) {
  return JSON.stringify([row.challenge_id, row.flag])
}

function dedupAccepted(rows: FlagEvent[]) {
  const out: FlagEvent[] = []
  const accepted = new Set<string>()
  for (const row of rows) {
    if (row.status !== "accepted") {
      out.push(row)
      continue
    }
    const key = flagKey(row)
    if (accepted.has(key)) continue
    accepted.add(key)
    out.push(row)
  }
  return out
}

export function canonicalizeFlagEvent(row: FlagEvent): FlagEvent {
  const normalized = normalizeFlagEvent(row)
  if (!normalized) throw new Error("Invalid flag event")
  return normalized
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
      const parsedExisting: FlagEvent[] = []
      for (const line of existing.trimEnd().split("\n").filter(Boolean)) {
        const normalized = normalizeFlagEvent(JSON.parse(line))
        if (normalized) parsedExisting.push(normalized)
      }
      const latest = new Map<string, FlagEvent>()
      for (const row of parsedExisting) latest.set(flagKey(row), row)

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
          const normalized = normalizeFlagEvent(row)
          if (!normalized) throw new Error("Unrecognized legacy flag record")
          pending.push(normalized)
        }
      }

      const incoming = [...pending, ...events].map((row) => canonicalizeFlagEvent(row))
      const appended: FlagEvent[] = []
      for (const row of incoming) {
        if (row.status === "accepted" && row.api_response == null) throw new Error("accepted requires api_response")
        const key = flagKey(row)
        if (row.status === "candidate" && latest.has(key)) continue
        if (row.status === "accepted" && parsedExisting.some((item) => item.status === "accepted" && flagKey(item) === key))
          continue
        if (row.status === "accepted" && appended.some((item) => item.status === "accepted" && flagKey(item) === key))
          continue
        const stamped = { ts: row.ts ?? new Date().toISOString(), ...row }
        appended.push(stamped)
        latest.set(key, stamped)
        parsedExisting.push(stamped)
      }

      const deduped = dedupAccepted(parsedExisting)
      const changed = deduped.length !== parsedExisting.length || deduped.some((row, i) => {
        const prev = parsedExisting[i]
        return !prev || JSON.stringify(row) !== JSON.stringify(prev)
      })
      if (changed) {
        const text = deduped.map((row) => JSON.stringify(row) + "\n").join("")
        await writeFile(file, text, { flag: "w", mode: 0o600 })
      } else if (appended.length) {
        await using handle: FileHandle = await open(file, "a", 0o600)
        await handle.writeFile(appended.map((row) => JSON.stringify(row) + "\n").join(""))
      }
      return Array.from(new Map(deduped.map((row) => [flagKey(row), row])).values())
    },
    { dir: path.join(data, "locks") },
  )
}
