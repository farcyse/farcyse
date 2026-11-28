import { readdir, readFile, stat } from "node:fs/promises"
import path from "node:path"
import { isRecord } from "@opencode/util/record"

interface LedgerRow {
  challenge_id: number | string | null
  flag: string
  status: string
  source: string
}

interface ArtifactRecord {
  challenge_id: number | string | null
  role: string
  path: string
}

interface WriteupJob {
  challenge_id: string
  status: "queued" | "running" | "done" | "failed"
  path?: string
  error?: string
}

export interface StatusReport {
  challenges: number
  accepted: { total: number; personal: number; team: number }
  candidates: number
  blocked: number
  missingWriteups: number
  failedWriteupJobs: number
  runningWriteupJobs: number
  duplicateAcceptedFlags: number
  schemaInvalidFlags: number
  activeBlockers: string[]
  bytes: number
  originals: number
  derived: number
}

export async function collect(root: string): Promise<StatusReport> {
  const state = path.join(root, ".farcyse")
  const artifacts = path.join(state, "artifacts")
  const ledger = await ledgerRows(path.join(state, "flags.jsonl"))
  const records = await manifestRecords(path.join(artifacts, "manifest.json"))
  const jobs = await writeupJobs(path.join(state, "writeup-jobs.jsonl"))
  const accepted = ledger.rows.filter((row) => row.status === "accepted")
  const { missingWriteups, failedWriteupJobs, runningWriteupJobs } = await writeupStatus(artifacts, accepted, jobs)
  const activeBlockers = await blockedChallengeNames(artifacts)
  return {
    challenges: new Set(records.map((record) => record.challenge_id).filter((id) => id !== null)).size,
    accepted: {
      total: accepted.length,
      personal: accepted.filter((row) => row.source !== "team").length,
      team: accepted.filter((row) => row.source === "team").length,
    },
    candidates: ledger.rows.filter((row) => row.status === "candidate").length,
    blocked: activeBlockers.length,
    missingWriteups,
    failedWriteupJobs,
    runningWriteupJobs,
    duplicateAcceptedFlags: ledger.duplicateAcceptedFlags,
    schemaInvalidFlags: ledger.schemaInvalidFlags,
    activeBlockers,
    bytes: await directoryBytes(artifacts, path.join(artifacts, "manifest.json")),
    originals: records.filter((record) => record.role === "original").length,
    derived: records.filter((record) => record.role === "derived").length,
  }
}

export function format(report: StatusReport) {
  const summary = `${bytes(report.bytes)} · ${report.originals} original, ${report.derived} derived (deduped)`
  const lines = [
    "FarCyse status",
    "",
    `Challenges: ${report.challenges}`,
    `Accepted:   ${report.accepted.total} (${report.accepted.personal} personal, ${report.accepted.team} team)`,
    `Candidates: ${report.candidates}`,
    `Blocked:    ${report.blocked}`,
    `Writeups:   ${report.missingWriteups} missing, ${report.failedWriteupJobs} failed, ${report.runningWriteupJobs} running`,
    `Flags:      ${report.duplicateAcceptedFlags} duplicate accepted, ${report.schemaInvalidFlags} schema-invalid`,
  ]
  if (report.activeBlockers.length) lines.push(`Blockers:   ${report.activeBlockers.join(", ")}`)
  lines.push("", `Artifacts:  ${summary}`)
  return lines.join("\n") + "\n"
}

async function optional<T>(operation: Promise<T>) {
  return operation.catch((error: unknown) => {
    if (!isRecord(error) || error.code !== "ENOENT") throw error
    return undefined
  })
}

// The ledger keeps every event; only the latest row per challenge and flag counts, matching /sync.
async function ledgerRows(file: string): Promise<{ rows: LedgerRow[]; duplicateAcceptedFlags: number; schemaInvalidFlags: number }> {
  const raw = await optional(readFile(file, "utf8"))
  if (!raw) return { rows: [], duplicateAcceptedFlags: 0, schemaInvalidFlags: 0 }
  const latest = new Map<string, LedgerRow>()
  const accepted = new Set<string>()
  let duplicateAcceptedFlags = 0
  let schemaInvalidFlags = 0
  for (const line of raw.trimEnd().split("\n").filter(Boolean)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      schemaInvalidFlags++
      continue
    }
    if (!isRecord(parsed)) {
      schemaInvalidFlags++
      continue
    }
    const flag = typeof parsed.flag === "string" ? parsed.flag : typeof parsed.candidate === "string" ? parsed.candidate : undefined
    if (flag === undefined) {
      schemaInvalidFlags++
      continue
    }
    const status =
      parsed.status === "accepted" || parsed.accepted === true
        ? "accepted"
        : typeof parsed.status === "string"
          ? parsed.status
          : "candidate"
    const source =
      parsed.solver === "solver" || parsed.solver === "strings" || parsed.solver === "derived" || parsed.solver === "team"
        ? parsed.solver
        : parsed.source === "solver" || parsed.source === "strings" || parsed.source === "derived" || parsed.source === "team"
          ? parsed.source
          : "strings"
    const row: LedgerRow = {
      challenge_id:
        typeof parsed.challenge_id === "number" || typeof parsed.challenge_id === "string" ? parsed.challenge_id : null,
      flag,
      status,
      source,
    }
    const key = JSON.stringify([row.challenge_id, row.flag])
    if (status === "accepted") {
      if (accepted.has(key)) duplicateAcceptedFlags++
      else accepted.add(key)
    }
    latest.set(key, row)
  }
  return { rows: Array.from(latest.values()), duplicateAcceptedFlags, schemaInvalidFlags }
}

async function manifestRecords(file: string): Promise<ArtifactRecord[]> {
  const raw = await optional(readFile(file, "utf8"))
  if (!raw) return []
  const parsed = JSON.parse(raw)
  if (!Array.isArray(parsed)) {
    if (isRecord(parsed) && ("challenges" in parsed || "url" in parsed))
      throw new Error(
        "Legacy .farcyse/artifacts/manifest.json detected (object/sync manifest format). Move it to .farcyse/artifacts/sync-manifest.json and rebuild the artifact manifest with `farcyse manifest rebuild`.",
      )
    throw new Error("Expected an array in .farcyse/artifacts/manifest.json")
  }
  return parsed as ArtifactRecord[]
}

async function writeupJobs(file: string): Promise<WriteupJob[]> {
  const raw = await optional(readFile(file, "utf8"))
  if (!raw) return []
  return raw
    .trimEnd()
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        const parsed = JSON.parse(line)
        if (!isRecord(parsed) || typeof parsed.challenge_id !== "string" || typeof parsed.status !== "string") return []
        if (parsed.status !== "queued" && parsed.status !== "running" && parsed.status !== "done" && parsed.status !== "failed")
          return []
        return [
          {
            challenge_id: parsed.challenge_id,
            status: parsed.status,
            path: typeof parsed.path === "string" ? parsed.path : undefined,
            error: typeof parsed.error === "string" ? parsed.error : undefined,
          } satisfies WriteupJob,
        ]
      } catch {
        return []
      }
    })
}

async function writeupStatus(artifacts: string, accepted: LedgerRow[], jobs: WriteupJob[]) {
  const latest = new Map<string, WriteupJob>()
  for (const job of jobs) latest.set(job.challenge_id, job)
  const ids = [...new Set(accepted.map((row) => String(row.challenge_id)).filter((id) => id !== "null"))]
  let missingWriteups = 0
  let failedWriteupJobs = 0
  let runningWriteupJobs = 0
  for (const id of ids) {
    const folder = await resolveChallengeFolder(artifacts, id)
    const exists = await optional(stat(path.join(artifacts, folder, "WRITEUP.md")))
    const job = latest.get(id)
    if (!exists) missingWriteups++
    if (job?.status === "failed" && !exists) failedWriteupJobs++
    if (job?.status === "running" && !exists) runningWriteupJobs++
  }
  return { missingWriteups, failedWriteupJobs, runningWriteupJobs }
}

async function resolveChallengeFolder(artifacts: string, id: string) {
  const entries = await optional(readdir(artifacts, { withFileTypes: true }))
  if (!entries) return id
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (entry.name === id) return id
    if (entry.name.endsWith(`-${id}`)) return entry.name
  }
  return id
}

async function blockedChallengeNames(artifacts: string) {
  const entries = await optional(readdir(artifacts, { withFileTypes: true }))
  if (!entries) return []
  const statuses = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const text = await optional(readFile(path.join(artifacts, entry.name, "deadends.md"), "utf8"))
        return text?.includes("BLOCKED") ? entry.name : undefined
      }),
  )
  return statuses.filter((value): value is string => Boolean(value)).sort()
}

// Derived records reuse their parent's path, so the on-disk total is measured directly instead of summing the manifest.
async function directoryBytes(directory: string, exclude: string): Promise<number> {
  const entries = await optional(readdir(directory, { withFileTypes: true }))
  if (!entries) return 0
  const sizes = await Promise.all(
    entries.map(async (entry) => {
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) return directoryBytes(file, exclude)
      if (!entry.isFile() || file === exclude) return 0
      return (await optional(stat(file)))?.size ?? 0
    }),
  )
  return sizes.reduce((total, size) => total + size, 0)
}

function bytes(value: number) {
  if (value < 1024) return `${value} B`
  const units = ["KB", "MB", "GB", "TB"]
  const exponent = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length)
  const size = value / 1024 ** exponent
  return `${size.toFixed(exponent === 1 ? 0 : 1)} ${units[exponent - 1]}`
}
