import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { mkdir, readdir, rename, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { isRecord } from "@opencode/util/record"

export interface ArtifactRecord {
  challenge_id: number | string | null
  path: string
  sha256: string
  size: number
  role: "original" | "derived"
  parent_sha: string | null
}

export interface RebuildResult {
  records: number
  files: number
  skipped: number
  warnings: string[]
}

export interface RebuildOptions {
  exclude?: string[]
}

const sha256Pattern = /^[0-9a-f]{64}$/u
const legacyManifestError =
  "Legacy .farcyse/artifacts/manifest.json detected (object/sync manifest format). Move it to .farcyse/artifacts/sync-manifest.json and rebuild the artifact manifest with `farcyse manifest rebuild`."

function isArtifactRecord(value: unknown): value is ArtifactRecord {
  if (!isRecord(value)) return false
  const id = value.challenge_id
  if (id !== null && typeof id !== "number" && typeof id !== "string") return false
  if (typeof value.path !== "string" || !value.path) return false
  if (typeof value.sha256 !== "string" || !sha256Pattern.test(value.sha256)) return false
  if (typeof value.size !== "number" || !Number.isInteger(value.size) || value.size < 0) return false
  if (value.role !== "original" && value.role !== "derived") return false
  if (value.parent_sha !== null && (typeof value.parent_sha !== "string" || !sha256Pattern.test(value.parent_sha)))
    return false
  return true
}

export function assertArtifactRecords(value: unknown): ArtifactRecord[] {
  if (!Array.isArray(value)) {
    if (isRecord(value) && ("challenges" in value || "url" in value)) throw new Error(legacyManifestError)
    throw new Error("Expected an array of ArtifactRecord in .farcyse/artifacts/manifest.json")
  }
  value.forEach((item, index) => {
    if (!isArtifactRecord(item))
      throw new Error(`Invalid ArtifactRecord at index ${index} in .farcyse/artifacts/manifest.json`)
  })
  return value
}

function excluded(rel: string, patterns: string[]) {
  const normalized = rel.replaceAll("\\", "/")
  return patterns.some((pattern) => {
    const p = pattern.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "")
    if (!p) return false
    return normalized === p || normalized.startsWith(p + "/")
  })
}

async function collectFiles(root: string, current: string, out: string[], exclude: string[]) {
  const entries = await readdir(current, { withFileTypes: true })
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const full = path.join(current, entry.name)
    const rel = path.relative(root, full).replaceAll("\\", "/")
    if (excluded(rel, exclude)) continue
    if (entry.isDirectory()) {
      await collectFiles(root, full, out, exclude)
      continue
    }
    if (entry.isFile()) out.push(full)
  }
}

async function hashFile(file: string) {
  const hash = createHash("sha256")
  let size = 0
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk)
    size += chunk.byteLength
  }
  return { sha256: hash.digest("hex"), size }
}

function challengeId(folder: string): number | string | null {
  if (/^\d+$/.test(folder)) return Number(folder)
  const match = folder.match(/-(\d+)$/)
  if (match) return Number(match[1])
  return folder || null
}

function roleFor(rel: string) {
  const base = path.posix.basename(rel).toLowerCase()
  if (base === "manifest.json" || base === "sync-manifest.json" || base === "writeup-jobs.jsonl") return undefined
  if (base === "writeup.md" || base === "notes.md" || base === "deadends.md" || base === "blockers.json") return "derived" as const
  if (base.startsWith(".") || rel.includes("/.")) return "derived" as const
  return "original" as const
}

export async function rebuildManifest(root: string, opts: RebuildOptions = {}): Promise<RebuildResult> {
  const artifacts = path.join(root, ".farcyse", "artifacts")
  const warnings: string[] = []
  const exclude = opts.exclude ?? []
  let files = 0
  let skipped = 0
  const records: ArtifactRecord[] = []

  let entries: import("node:fs").Dirent[] = []
  try {
    entries = await readdir(artifacts, { withFileTypes: true })
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") {
      await mkdir(artifacts, { recursive: true })
      await writeManifestFile(artifacts, [])
      return { records: 0, files: 0, skipped: 0, warnings: [] }
    }
    throw error
  }

  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const full = path.join(artifacts, entry.name)
    const topRel = entry.name
    if (excluded(topRel, exclude)) {
      skipped++
      continue
    }
    if (entry.isFile()) {
      const lower = entry.name.toLowerCase()
      if (lower === "manifest.json" || lower === "sync-manifest.json") continue
      skipped++
      warnings.push(`Skipped top-level file: ${entry.name}`)
      continue
    }
    if (!entry.isDirectory()) {
      skipped++
      continue
    }
    const id = challengeId(entry.name)
    const filesInDir: string[] = []
    await collectFiles(artifacts, full, filesInDir, exclude)
    for (const file of filesInDir) {
      files++
      const rel = path.relative(artifacts, file).replaceAll(path.sep, "/")
      const role = roleFor(rel)
      if (!role) {
        skipped++
        continue
      }
      const info = await stat(file)
      if (!info.isFile()) {
        skipped++
        continue
      }
      const { sha256, size } = await hashFile(file)
      records.push({
        challenge_id: id,
        path: rel,
        sha256,
        size,
        role,
        parent_sha: null,
      })
    }
  }

  records.sort((a, b) => a.path.localeCompare(b.path))
  assertArtifactRecords(records)
  await writeManifestFile(artifacts, records)
  return { records: records.length, files, skipped, warnings }
}

async function writeManifestFile(artifacts: string, records: ArtifactRecord[]) {
  await mkdir(artifacts, { recursive: true })
  const temporary = path.join(artifacts, `.manifest-${randomUUID()}`)
  await writeFile(temporary, JSON.stringify(records, null, 2) + "\n", { flag: "wx" })
  await rename(temporary, path.join(artifacts, "manifest.json"))
}
