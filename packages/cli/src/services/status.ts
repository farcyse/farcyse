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
}

export interface StatusReport {
  challenges: number
  accepted: { total: number; personal: number; team: number }
  candidates: number
  blocked: number
  bytes: number
  originals: number
  derived: number
}

export async function collect(root: string): Promise<StatusReport> {
  const state = path.join(root, ".farcyse")
  const artifacts = path.join(state, "artifacts")
  const rows = await ledgerRows(path.join(state, "flags.jsonl"))
  const records = await manifestRecords(path.join(artifacts, "manifest.json"))
  const accepted = rows.filter((row) => row.status === "accepted")
  return {
    challenges: new Set(records.map((record) => record.challenge_id).filter((id) => id !== null)).size,
    accepted: {
      total: accepted.length,
      personal: accepted.filter((row) => row.source !== "team").length,
      team: accepted.filter((row) => row.source === "team").length,
    },
    candidates: rows.filter((row) => row.status === "candidate").length,
    blocked: await blockedChallenges(artifacts),
    bytes: await directoryBytes(artifacts, path.join(artifacts, "manifest.json")),
    originals: records.filter((record) => record.role === "original").length,
    derived: records.filter((record) => record.role === "derived").length,
  }
}

export function format(report: StatusReport) {
  const summary = `${bytes(report.bytes)} · ${report.originals} original, ${report.derived} derived (deduped)`
  return [
    "FarCyse status",
    "",
    `Challenges: ${report.challenges}`,
    `Accepted:   ${report.accepted.total} (${report.accepted.personal} personal, ${report.accepted.team} team)`,
    `Candidates: ${report.candidates}`,
    `Blocked:    ${report.blocked}`,
    "",
    `Artifacts:  ${summary}`,
  ].join("\n") + "\n"
}

async function optional<T>(operation: Promise<T>) {
  return operation.catch((error: unknown) => {
    if (!isRecord(error) || error.code !== "ENOENT") throw error
    return undefined
  })
}

// The ledger keeps every event; only the latest row per challenge and flag counts, matching /sync.
async function ledgerRows(file: string): Promise<LedgerRow[]> {
  const raw = await optional(readFile(file, "utf8"))
  if (!raw) return []
  const latest = new Map<string, LedgerRow>()
  for (const line of raw.trimEnd().split("\n").filter(Boolean)) {
    const row = JSON.parse(line) as LedgerRow
    latest.set(JSON.stringify([row.challenge_id, row.flag]), row)
  }
  return Array.from(latest.values())
}

async function manifestRecords(file: string): Promise<ArtifactRecord[]> {
  const raw = await optional(readFile(file, "utf8"))
  if (!raw) return []
  const parsed = JSON.parse(raw)
  if (!Array.isArray(parsed)) throw new Error("Expected an array in .farcyse/artifacts/manifest.json")
  return parsed
}

async function blockedChallenges(artifacts: string) {
  const entries = await optional(readdir(artifacts, { withFileTypes: true }))
  if (!entries) return 0
  const statuses = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry) => {
        const text = await optional(readFile(path.join(artifacts, entry.name, "deadends.md"), "utf8"))
        return text?.includes("BLOCKED") ?? false
      }),
  )
  return statuses.filter(Boolean).length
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
