import { expect, test } from "bun:test"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { rebuildManifest } from "../src/services/manifest"
import { collect } from "../src/services/status"
import { tmpdir } from "./fixture/tmpdir"

test("manifest rebuild creates ArtifactRecord[] and skips sync/writeup/meta files", async () => {
  await using root = await tmpdir()
  const artifacts = path.join(root.path, ".farcyse", "artifacts", "7")
  await mkdir(artifacts, { recursive: true })
  await writeFile(path.join(artifacts, "sample.bin"), "hello")
  await writeFile(path.join(artifacts, "WRITEUP.md"), "# writeup")
  await writeFile(path.join(root.path, ".farcyse", "artifacts", "sync-manifest.json"), JSON.stringify({ ok: true }))
  await writeFile(path.join(root.path, ".farcyse", "writeup-jobs.jsonl"), "")

  const result = await rebuildManifest(root.path)
  expect(result.records).toBeGreaterThan(0)

  const manifest = JSON.parse(await readFile(path.join(root.path, ".farcyse", "artifacts", "manifest.json"), "utf8"))
  expect(Array.isArray(manifest)).toBe(true)
  expect(manifest.some((r: any) => r.path.endsWith("sample.bin"))).toBe(true)
  expect(manifest.some((r: any) => r.path.endsWith("WRITEUP.md"))).toBe(true)
  expect(manifest.every((r: any) => r.path !== "sync-manifest.json")).toBe(true)
  for (const r of manifest) {
    expect(typeof r.sha256).toBe("string")
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(typeof r.size).toBe("number")
    expect(["original", "derived"]).toContain(r.role)
  }
})

test("status reports legacy manifest migration error clearly", async () => {
  await using root = await tmpdir()
  const artifacts = path.join(root.path, ".farcyse", "artifacts")
  await mkdir(artifacts, { recursive: true })
  await writeFile(path.join(artifacts, "manifest.json"), JSON.stringify({ challenges: {} }))

  await expect(collect(root.path)).rejects.toThrow(/sync-manifest\.json[\s\S]*farcyse manifest rebuild/)
})

test("status counts missing writeups and failed writeup jobs", async () => {
  await using root = await tmpdir()
  const state = path.join(root.path, ".farcyse")
  const artifacts = path.join(state, "artifacts")
  await mkdir(path.join(artifacts, "7"), { recursive: true })
  await writeFile(
    path.join(state, "flags.jsonl"),
    JSON.stringify({
      ts: "2026-11-28T00:00:00Z",
      challenge_id: 7,
      title: "x",
      flag: "CTF{x}",
      submission_type: "flag",
      status: "accepted",
      http_code: 200,
      api_response: { ok: true },
      evidence: "e",
      solver: "solver",
      artifact_paths: [],
    }) + "\n",
  )
  await writeFile(
    path.join(artifacts, "manifest.json"),
    JSON.stringify([{ challenge_id: 7, path: "7/a.bin", sha256: "a".repeat(64), size: 1, role: "original", parent_sha: null }]),
  )
  await writeFile(
    path.join(state, "writeup-jobs.jsonl"),
    JSON.stringify({ ts: "2026-11-28T00:00:00Z", challenge_id: "7", status: "failed", path: ".farcyse/artifacts/7/WRITEUP.md", error: "boom" }) + "\n",
  )

  const report = await collect(root.path)
  expect(report.missingWriteups).toBe(1)
  expect(report.failedWriteupJobs).toBe(1)
})
