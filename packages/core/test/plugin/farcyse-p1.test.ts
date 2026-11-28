import { describe, expect, test } from "bun:test"
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { appendMetric } from "../../src/plugin/farcyse-workflow"
import { getPlatformAdapter, parsePlatformConfig } from "../../src/plugin/farcyse-platform"

async function tmp() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "farcyse-p1-"))
  return {
    path: dir,
    async [Symbol.asyncDispose]() {
      await rm(dir, { recursive: true, force: true })
    },
  }
}

describe("farcyse P1 platform/metrics", () => {
  test("parsePlatformConfig accepts configured adapter types", () => {
    expect(parsePlatformConfig({ type: "ctfd", base_url: "https://ctf.example" })).toEqual({
      type: "ctfd",
      base_url: "https://ctf.example",
    })
    expect(parsePlatformConfig({ type: "custom-spa-bearer", api_base: "https://api", auth_type: "bearer" })?.type).toBe(
      "custom-spa-bearer",
    )
    expect(parsePlatformConfig({ type: "browser-assisted" })?.type).toBe("browser-assisted")
    expect(parsePlatformConfig({ type: "nope" })).toBeUndefined()
  })

  test("platform adapter writes manual sync manifest without hard failure", async () => {
    await using root = await tmp()
    const cfg = { type: "custom-spa-bearer", base_url: "https://n0va.example", auth_type: "bearer" } as const
    const adapter = getPlatformAdapter(cfg)
    const manifest = adapter.syncManifest({ project: root.path, config: cfg, at: "2026-11-28T00:00:00Z" })
    expect(manifest.status).toBe("manual")
    expect(manifest.platform.type).toBe("custom-spa-bearer")
  })

  test("appendMetric writes metrics.jsonl", async () => {
    await using root = await tmp()
    const state = path.join(root.path, ".farcyse")
    await mkdir(state, { recursive: true })
    await appendMetric(state, { ts: "2026-11-28T00:00:00Z", sessionID: "s1", agent: "web", status: "completed", duration_ms: 12 })
    const raw = await readFile(path.join(state, "metrics.jsonl"), "utf8")
    const row = JSON.parse(raw.trim())
    expect(row.agent).toBe("web")
    expect(row.status).toBe("completed")
  })
})
