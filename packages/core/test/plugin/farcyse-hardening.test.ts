import { describe, expect, test } from "bun:test"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { updateLedger } from "../../src/plugin/farcyse-ledger"
import {
  queueWriteupJobs,
  readArtifactManifest,
  wslShellGuard,
  writeArtifactManifest,
} from "../../src/plugin/farcyse-workflow"

async function tmp() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "farcyse-hardening-"))
  return {
    path: dir,
    async [Symbol.asyncDispose]() {
      await rm(dir, { recursive: true, force: true })
    },
  }
}

describe("farcyse P0 hardening", () => {
  test("legacy manifest object gives clear migration error", async () => {
    await using root = await tmp()
    const artifacts = path.join(root.path, ".farcyse", "artifacts")
    await mkdir(artifacts, { recursive: true })
    await writeFile(
      path.join(artifacts, "manifest.json"),
      JSON.stringify({ challenges: { "1": { files: [] } }, url: "x" }),
    )
    await expect(readArtifactManifest(artifacts)).rejects.toThrow(/sync-manifest\.json[\s\S]*farcyse manifest rebuild/)
  })

  test("artifact manifest accepts ArtifactRecord[] and rejects invalid records", async () => {
    await using root = await tmp()
    const artifacts = path.join(root.path, ".farcyse", "artifacts")
    await mkdir(artifacts, { recursive: true })
    const records: Array<{
      challenge_id: number | string | null
      path: string
      sha256: string
      size: number
      role: "original" | "derived"
      parent_sha: string | null
    }> = [{ challenge_id: 1, path: "1/a.bin", sha256: "a".repeat(64), size: 10, role: "original", parent_sha: null }]
    await writeArtifactManifest(artifacts, records)
    expect(await readArtifactManifest(artifacts)).toEqual(records)

    await writeFile(path.join(artifacts, "manifest.json"), JSON.stringify([{ bad: true }]))
    await expect(readArtifactManifest(artifacts)).rejects.toThrow(/Invalid ArtifactRecord/)
  })

  test("flags.jsonl normalizes vA/vB and dedups accepted (challenge_id, flag, accepted)", async () => {
    await using root = await tmp()
    const artifacts = path.join(root.path, ".farcyse", "artifacts")
    const state = path.dirname(artifacts)
    await mkdir(artifacts, { recursive: true })

    const vA = {
      ts: "2026-11-28T00:00:00Z",
      challenge_id: 7,
      flag: "CTF{same}",
      status: "accepted",
      source: "solver",
      evidence_path: "7/solve.py",
      http_status: 200,
      api_response: { status: "correct" },
    }
    const vB = {
      recorded_at: "2026-11-28T00:00:01Z",
      challenge_id: 7,
      flag: "CTF{same}",
      accepted: true,
      solver: "team",
      evidence: "7/other.py",
      http_code: 201,
      api_response: { status: "correct" },
      artifact_paths: ["7/other.py"],
    }
    const candidate = {
      challenge_id: 7,
      flag: "CTF{same}",
      status: "candidate",
      source: "strings",
      evidence_path: "7/strings.txt",
    }

    const rows = await updateLedger(artifacts, path.join(root.path, "data"), [vA as any, vB as any, candidate as any])
    const accepted = rows.filter((r) => r.status === "accepted" && r.flag === "CTF{same}")
    expect(accepted).toHaveLength(1)
    expect(accepted[0].solver).toBe("solver")
    expect(accepted[0].evidence).toBe("7/solve.py")
    expect(accepted[0].http_code).toBe(200)
    expect(accepted[0].submission_type).toBe("flag")
    expect(Array.isArray(accepted[0].artifact_paths)).toBe(true)

    const raw = await readFile(path.join(state, "flags.jsonl"), "utf8")
    const lines = raw.trim().split("\n").map((l) => JSON.parse(l))
    const acceptedLines = lines.filter((l) => l.status === "accepted" && l.flag === "CTF{same}")
    expect(acceptedLines).toHaveLength(1)
    for (const line of lines) {
      expect(line).toHaveProperty("challenge_id")
      expect(line).toHaveProperty("title")
      expect(line).toHaveProperty("flag")
      expect(line).toHaveProperty("status")
      expect(line).toHaveProperty("api_response")
      expect(line).toHaveProperty("evidence")
      expect(line).toHaveProperty("solver")
      expect(line).toHaveProperty("artifact_paths")
    }
  })

  test("writeup jobs are idempotent and report queued/failed state", async () => {
    await using root = await tmp()
    const artifacts = path.join(root.path, ".farcyse", "artifacts")
    await mkdir(path.join(artifacts, "7"), { recursive: true })
    await writeArtifactManifest(artifacts, [
      { challenge_id: 7, path: "7/a.bin", sha256: "b".repeat(64), size: 1, role: "original", parent_sha: null },
    ])

    const records = [
      {
        ts: "2026-11-28T00:00:00Z",
        challenge_id: 7,
        title: "t",
        flag: "CTF{x}",
        submission_type: "flag" as const,
        status: "accepted" as const,
        http_code: 200,
        api_response: { ok: true },
        evidence: "e",
        solver: "solver" as const,
        artifact_paths: [],
      },
    ]

    const first = await queueWriteupJobs(artifacts, records as any)
    expect(first.some((j) => j.challenge_id === "7" && j.status === "queued")).toBe(true)
    const second = await queueWriteupJobs(artifacts, records as any)
    expect(second.filter((j) => j.challenge_id === "7" && j.status === "queued")).toHaveLength(1)

    const jobsFile = path.join(root.path, ".farcyse", "writeup-jobs.jsonl")
    const jobs = (await readFile(jobsFile, "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
    expect(jobs.filter((j: any) => j.challenge_id === "7" && j.status === "queued")).toHaveLength(1)
  })
})

describe("wslShellGuard", () => {
  test("blocks wsl bash -c/-lc with $ expansion", () => {
    expect(wslShellGuard("wsl bash -lc 'echo $HOME'")).toContain("Blocked unsafe WSL shell invocation")
    expect(wslShellGuard("wsl.exe -d Ubuntu -- bash -c \"echo ${FOO}\"")).toContain("Blocked unsafe WSL shell invocation")
  })

  test("blocks backticks and heredocs in wsl bash -c/-lc", () => {
    expect(wslShellGuard("wsl bash -lc 'echo `id`'")).toContain("Blocked unsafe WSL shell invocation")
    expect(wslShellGuard("wsl bash -lc <<EOF\necho hi\nEOF")).toContain("Blocked unsafe WSL shell invocation")
  })

  test("allows safe literal wsl commands and non-wsl commands", () => {
    expect(wslShellGuard("wsl bash -lc 'ls -la /mnt/c/work'")).toBeUndefined()
    expect(wslShellGuard("bash -lc 'echo $HOME'")).toBeUndefined()
    expect(wslShellGuard("wsl --list --verbose")).toBeUndefined()
  })
})
