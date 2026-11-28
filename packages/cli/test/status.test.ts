import { expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { collect, format } from "../src/services/status"
import { isolatedEnv } from "./fixture/environment"
import { tmpdir } from "./fixture/tmpdir"

test("status summarizes the deduped ledger, manifest, and blocked folders", async () => {
  await using root = await tmpdir()
  const state = path.join(root.path, ".farcyse")
  const artifacts = path.join(state, "artifacts")
  await mkdir(path.join(artifacts, "one"), { recursive: true })

  const deadends = "BLOCKED: exhausted the public mirror\n"
  await writeFile(path.join(artifacts, "one", "deadends.md"), deadends)
  await writeFile(path.join(artifacts, "one", "a.bin"), Buffer.alloc(1000, 1))
  await writeFile(path.join(artifacts, "one", "b.bin"), Buffer.alloc(2000, 2))

  const row = (value: Record<string, unknown>) => JSON.stringify(value) + "\n"
  await writeFile(
    path.join(state, "flags.jsonl"),
    [
      row({ challenge_id: 1, flag: "CTF{first}", status: "candidate", source: "strings" }),
      row({ challenge_id: 1, flag: "CTF{first}", status: "candidate", source: "strings" }),
      row({ challenge_id: 1, flag: "CTF{ok}", status: "accepted", source: "solver", api_response: { status: "correct" } }),
      row({ challenge_id: 2, flag: "CTF{team}", status: "accepted", source: "team", api_response: { status: "correct" } }),
      row({ challenge_id: 3, flag: "CTF{no}", status: "rejected", source: "solver" }),
    ].join(""),
  )
  await writeFile(
    path.join(artifacts, "manifest.json"),
    JSON.stringify([
      { challenge_id: 1, path: "one/a.bin", sha256: "a", size: 1000, role: "original", parent_sha: null },
      { challenge_id: 1, path: "one/b.bin", sha256: "b", size: 2000, role: "original", parent_sha: null },
      { challenge_id: 2, path: "one/a.bin", sha256: "a", size: 1000, role: "derived", parent_sha: "a" },
    ]),
  )

  const report = await collect(root.path)
  expect(report).toEqual({
    challenges: 2,
    accepted: { total: 2, personal: 1, team: 1 },
    candidates: 1,
    blocked: 1,
    missingWriteups: 2,
    failedWriteupJobs: 0,
    runningWriteupJobs: 0,
    duplicateAcceptedFlags: 0,
    schemaInvalidFlags: 0,
    activeBlockers: ["one"],
    bytes: 3000 + Buffer.byteLength(deadends),
    originals: 2,
    derived: 1,
  })
  expect(format(report)).toContain("Challenges: 2")
  expect(format(report)).toContain("Accepted:   2 (1 personal, 1 team)")
  expect(format(report)).toContain("Candidates: 1")
  expect(format(report)).toContain("Blocked:    1")
  expect(format(report)).toContain("Writeups:   2 missing, 0 failed, 0 running")
  expect(format(report)).toContain("Flags:      0 duplicate accepted, 0 schema-invalid")
  expect(format(report)).toContain("Blockers:   one")
  expect(format(report)).toContain("2 original, 1 derived (deduped)")
})

test("status reports zeroes before a project is initialized", async () => {
  await using root = await tmpdir()
  const report = await collect(root.path)
  expect(report).toEqual({
    challenges: 0,
    accepted: { total: 0, personal: 0, team: 0 },
    candidates: 0,
    blocked: 0,
    missingWriteups: 0,
    failedWriteupJobs: 0,
    runningWriteupJobs: 0,
    duplicateAcceptedFlags: 0,
    schemaInvalidFlags: 0,
    activeBlockers: [],
    bytes: 0,
    originals: 0,
    derived: 0,
  })
  expect(format(report)).toContain("Challenges: 0")
})

test("the status command prints the summary without starting a server", async () => {
  await using root = await tmpdir()
  await mkdir(path.join(root.path, ".farcyse", "artifacts", "demo"), { recursive: true })
  await writeFile(
    path.join(root.path, ".farcyse", "flags.jsonl"),
    JSON.stringify({
      challenge_id: "demo",
      flag: "CTF{ok}",
      status: "accepted",
      source: "solver",
      api_response: { status: "correct" },
    }) + "\n",
  )
  await writeFile(
    path.join(root.path, ".farcyse", "artifacts", "manifest.json"),
    JSON.stringify([
      { challenge_id: "demo", path: "demo/a.bin", sha256: "a", size: 10, role: "original", parent_sha: null },
    ]),
  )
  await writeFile(path.join(root.path, ".farcyse", "artifacts", "demo", "deadends.md"), "BLOCKED: no path\n")

  const child = Bun.spawn(
    [
      process.execPath,
      "--preload",
      path.join(import.meta.dir, "../src/preload.ts"),
      path.join(import.meta.dir, "../src/index.ts"),
      "status",
    ],
    { cwd: root.path, env: isolatedEnv(root.path), stdout: "pipe", stderr: "pipe" },
  )
  const [stdout, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited])
  expect(exitCode).toBe(0)
  expect(stdout).toContain("FarCyse status")
  expect(stdout).toContain("Challenges: 1")
  expect(stdout).toContain("Accepted:   1 (1 personal, 0 team)")
  expect(stdout).toContain("Blocked:    1")
}, 30_000)

test("status reports duplicate accepted and schema-invalid flags and running jobs", async () => {
  await using root = await tmpdir()
  const state = path.join(root.path, ".farcyse")
  const artifacts = path.join(state, "artifacts")
  await mkdir(path.join(artifacts, "9"), { recursive: true })
  await writeFile(
    path.join(state, "flags.jsonl"),
    [
      JSON.stringify({ challenge_id: 9, flag: "CTF{dup}", status: "accepted", source: "solver", api_response: { ok: true } }),
      JSON.stringify({ challenge_id: 9, flag: "CTF{dup}", status: "accepted", source: "team", api_response: { ok: true } }),
      "not json",
      JSON.stringify({ challenge_id: 9, status: "accepted", source: "solver" }),
      "",
    ].join("\n"),
  )
  await writeFile(
    path.join(artifacts, "manifest.json"),
    JSON.stringify([{ challenge_id: 9, path: "9/a.bin", sha256: "a".repeat(64), size: 1, role: "original", parent_sha: null }]),
  )
  await writeFile(
    path.join(state, "writeup-jobs.jsonl"),
    JSON.stringify({ ts: "2026-11-28T00:00:00Z", challenge_id: "9", status: "running", path: ".farcyse/artifacts/9/WRITEUP.md" }) + "\n",
  )
  await writeFile(path.join(artifacts, "9", "deadends.md"), "BLOCKED: stuck\n")

  const report = await collect(root.path)
  expect(report.duplicateAcceptedFlags).toBe(1)
  expect(report.schemaInvalidFlags).toBe(2)
  expect(report.runningWriteupJobs).toBe(1)
  expect(report.failedWriteupJobs).toBe(0)
  expect(report.missingWriteups).toBe(1)
  expect(report.activeBlockers).toEqual(["9"])
  const out = format(report)
  expect(out).toContain("1 duplicate accepted, 2 schema-invalid")
  expect(out).toContain("1 missing, 0 failed, 1 running")
  expect(out).toContain("Blockers:   9")
})

