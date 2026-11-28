import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { initialize } from "../src/commands/handlers/init"
import { isolatedEnv, transpilerCache } from "./fixture/environment"
import { tmpdir } from "./fixture/tmpdir"

const entry = [
  process.execPath,
  "run",
  "--preload",
  path.join(import.meta.dir, "../src/preload.ts"),
  path.join(import.meta.dir, "../src/index.ts"),
]

test("FarCyse CLI serves the local workflow and specialist preset", async () => {
  await using root = await tmpdir()
  const workspace = path.join(root.path, "project")
  const state = path.join(workspace, ".farcyse")
  const artifacts = path.join(state, "artifacts")
  const inbox = path.join(state, "inbox", "demo")
  const sample = '{"log":{"entries":[]}}\n'
  const filename = "http sample.har"
  const password = "step4-local-test"
  await mkdir(inbox, { recursive: true })
  const git = Bun.spawnSync(["git", "init", "--quiet", "--template="], { cwd: workspace })
  if (!git.success) throw new Error(git.stderr.toString())
  await writeFile(path.join(inbox, filename), sample)
  await writeFile(path.join(state, "outside.txt"), "out of scope")
  await initialize(workspace, false)
  const env = isolatedEnv(root.path, {
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH ?? transpilerCache,
    FARCYSE_PASSWORD: password,
    FARCYSE_CONFIG: undefined,
    FARCYSE_CONFIG_PROJECT_DISABLE: undefined,
    FARCYSE_DISABLE_PROJECT_CONFIG: undefined,
    FARCYSE_DEDUP_MIN_BYTES: "0",
    FARCYSE_CONFIG_CONTENT: JSON.stringify({
      model: "farcyse-offline-test/unavailable",
      agents: { forensics: { model: "openai/gpt-5.4-mini" } },
      // Keep the fixture MCP registered (not disabled) without spawning the real Playwright
      // npx server, whose child processes outlive the test server on Windows and lock the temp dir.
      mcp: { servers: { playwright_fixture: { type: "local", command: ["node", "-e", ""], protocol: "legacy" } } },
    }),
  })
  const server = Bun.spawn([...entry, "serve", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: workspace,
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  const reader = server.stdout.getReader()
  const stderr = new Response(server.stderr).text()
  try {
    const url = await listen(reader, AbortSignal.timeout(50_000))
    const authorization = "Basic " + btoa("opencode:" + password)
    const location = new URLSearchParams({ "location[directory]": workspace }).toString()
    const request = (endpoint: string, data?: unknown) =>
      fetch(new URL(endpoint, url), {
        method: data === undefined ? "GET" : "POST",
        headers: { authorization, "content-type": "application/json" },
        body: data === undefined ? undefined : JSON.stringify(data),
        signal: AbortSignal.timeout(10_000),
      })
    const cli = Bun.spawn([...entry, "--server", url, "debug", "agents"], {
      cwd: workspace,
      env,
      stdout: "pipe",
      stderr: "pipe",
    })
    const [agentText, agentError, exitCode] = await Promise.all([
      new Response(cli.stdout).text(),
      new Response(cli.stderr).text(),
      cli.exited,
    ])
    expect({ exitCode, agentError }).toEqual({ exitCode: 0, agentError: "" })
    const agents: { id: string; mode: string; model?: { providerID: string; id: string } }[] = JSON.parse(agentText)
    const playbooks = {
      web: "web-playbook",
      crypto: "crypto-playbook",
      pwn: "pwn-rev-playbook",
      reverse: "pwn-rev-playbook",
      forensics: "forensics-misc-playbook",
      "misc-osint": "forensics-misc-playbook",
      writeup: "writeup-n0v4",
    }
    for (const [id, skill] of Object.entries(playbooks)) {
      expect(agents.find((agent) => agent.id === id)).toMatchObject({
        mode: "subagent",
        permissions: expect.arrayContaining([{ action: "skill", resource: skill, effect: "allow" }]),
        model: { providerID: "openai", id: id === "forensics" ? "gpt-5.4-mini" : "gpt-5.5" },
      })
    }
    const skills = await request("/api/skill?" + location)
    expect(skills.ok).toBe(true)
    const catalog: { data: { id: string; name: string; description?: string }[] } = await skills.json()
    for (const id of new Set(Object.values(playbooks))) {
      expect(catalog.data.find((item) => item.id === id)).toMatchObject({ name: id, description: expect.any(String) })
      const body = await request(`/api/experimental/skill/${id}/file/SKILL.md?${location}`)
      expect(body.ok).toBe(true)
      const template = await readFile(path.join(state, "skills", id, "SKILL.md"), "utf8")
      expect((await body.text()).trim()).toBe(template.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim())
    }
    const commands = await request("/api/command?" + location)
    expect(commands.ok).toBe(true)
    const commandList: { data: { name: string }[] } = await commands.json()
    expect(commandList.data.map(({ name }) => name)).toEqual(expect.arrayContaining(["triage", "sync"]))
    const mcp = await request("/api/mcp?" + location)
    expect(mcp.ok).toBe(true)
    const servers: { data: { name: string; status: { status: string } }[] } = await mcp.json()
    expect(servers.data.find((s) => s.name === "playwright_fixture")?.status.status).not.toBe("disabled")
    const template = JSON.parse(await readFile(path.join(workspace, "farcyse.json"), "utf8"))
    expect(template.mcp.servers.playwright_fixture).toMatchObject({
      type: "local",
      command: ["npx", "-y", "@playwright/mcp@0.0.86", "--cdp-endpoint", "http://127.0.0.1:9222"],
      protocol: "legacy",
    })
    expect(template.mcp.servers.playwright_fixture.disabled).not.toBe(true)

    const created = await request("/api/session", { title: "FarCyse local workflow", location: { directory: workspace } })
    expect(created.ok).toBe(true)
    const session: { data: { id: string } } = await created.json()
    const config = await request("/api/config?" + location)
    expect(config.ok).toBe(true)
    const entries = await config.json()
    expect(entries).toContainEqual(
      expect.objectContaining({
        info: expect.objectContaining({ model: { providerID: "openai", model: "gpt-5.4-mini" } }),
      }),
    )
    expect(entries.at(-1).info.model).toEqual({ providerID: "farcyse-offline-test", model: "unavailable" })
    const sessionPath = "/api/session/" + session.data.id
    const command = (name: string, text: string) => request(sessionPath + "/command", { name, text })
    const synced = await command("sync", "demo")
    expect(synced.status).toBe(204)
    const imported = path.join(artifacts, "demo", filename)
    expect(await readFile(imported, "utf8")).toBe(sample)
    const manifest = JSON.parse(await readFile(path.join(artifacts, "manifest.json"), "utf8"))
    expect(manifest).toEqual([
      {
        challenge_id: "demo",
        path: "demo/" + filename,
        sha256: createHash("sha256").update(sample).digest("hex"),
        size: Buffer.byteLength(sample),
        role: "original",
        parent_sha: null,
      },
    ])

    await writeFile(path.join(inbox, filename), "later version")
    expect((await command("sync", "demo")).status).toBe(204)
    expect(await readFile(imported, "utf8")).toBe(sample)
    expect((await command("triage", "demo/" + filename)).status).toBe(204)
    expect((await command("triage", "--fast demo/" + filename)).status).toBe(204)
    expect((await command("sync", "")).status).toBe(204)
    expect((await command("triage", "../outside.txt")).status).toBeGreaterThanOrEqual(400)
    expect((await command("triage", "https://example.invalid/challenge")).status).toBeGreaterThanOrEqual(400)
    expect((await command("sync", "../outside")).status).toBeGreaterThanOrEqual(400)
    await symlink(state, path.join(state, "artifacts", "outside"), process.platform === "win32" ? "junction" : "dir")
    expect((await command("triage", "outside/outside.txt")).status).toBeGreaterThanOrEqual(400)

    const slugInbox = path.join(state, "inbox", "My Challenge [Web]")
    await mkdir(slugInbox, { recursive: true })
    await writeFile(path.join(slugInbox, "note.txt"), "<html>hello</html>")
    expect((await command("sync", "My Challenge [Web]")).status).toBe(204)
    expect(await readFile(path.join(artifacts, "my-challenge-web", "note.txt"), "utf8")).toBe("<html>hello</html>")
    expect(await readdir(artifacts)).not.toContain("my-challenge-web[-1]")

    const dupeInbox = path.join(state, "inbox", "dupe")
    await mkdir(dupeInbox, { recursive: true })
    await writeFile(path.join(dupeInbox, filename), sample)
    expect((await command("sync", "dupe")).status).toBe(204)
    const dedupManifest = JSON.parse(await readFile(path.join(artifacts, "manifest.json"), "utf8")) as Array<{
      challenge_id: string
      path: string
      sha256: string
      size: number
      role: string
      parent_sha: string | null
    }>
    expect(dedupManifest).toContainEqual({
      challenge_id: "dupe",
      path: "demo/" + filename,
      sha256: createHash("sha256").update(sample).digest("hex"),
      size: Buffer.byteLength(sample),
      role: "derived",
      parent_sha: createHash("sha256").update(sample).digest("hex"),
    })
    expect(await readdir(artifacts)).not.toContain("dupe")

    const inboxResult = await request(sessionPath + "/inbox")
    expect(inboxResult.ok).toBe(true)
    const reports = await inboxResult.text()
    expect(reports).toContain("Imported 1 file(s)")
    expect(reports).toContain("was already imported")
    expect(reports).toContain("http sample.har")
    expect(reports).toContain(createHash("sha256").update(sample).digest("hex"))
    expect(reports).toContain("Fast triage suggestion unavailable. Local inventory is complete.")
    expect(reports).toContain("Local review queue: 0 candidate record(s)")

    await writeFile(
      path.join(state, "flags.jsonl"),
      JSON.stringify({
        challenge_id: "demo",
        title: "Demo",
        flag: "CTF{accepted}",
        status: "accepted",
        source: "solver",
        evidence_path: imported,
        attempts_left: 0,
        api_response: { status: "correct" },
        submission_type: "file",
        artifact_paths: ["demo/" + filename],
      }) + "\n",
    )
    expect((await command("sync", "")).status).toBe(204)
    expect((await command("writeup", "")).status).toBe(204)
    const queued = await (await request(sessionPath + "/inbox")).text()
    expect(queued).toContain("Writeup queue: 1 accepted challenge(s) missing WRITEUP.md")
    expect(queued).toContain("demo -> .farcyse/artifacts/demo/WRITEUP.md")

    await writeFile(path.join(artifacts, "demo", "WRITEUP.md"), "# Demo\n")
    expect((await command("writeup", "")).status).toBe(204)
    const done = await (await request(sessionPath + "/inbox")).text()
    expect(done).toContain("every accepted challenge already has WRITEUP.md")
  } finally {
    if (server.exitCode === null) server.kill()
    await server.exited
    await reader.cancel()
    const errors = await stderr
    if (errors) console.log(errors.trimEnd())
  }
}, 85_000)

async function listen(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal) {
  const decoder = new TextDecoder()
  let output = ""
  const deadline = () => void reader.cancel()
  signal.addEventListener("abort", deadline, { once: true })
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) throw new Error("FarCyse CLI did not open a local port: " + output)
      output += decoder.decode(part.value, { stream: true })
      const url = /server listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1]
      if (url) return url
    }
  } finally {
    signal.removeEventListener("abort", deadline)
  }
}
