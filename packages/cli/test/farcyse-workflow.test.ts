import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises"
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
    FARCYSE_CONFIG_CONTENT: JSON.stringify({
      model: "farcyse-offline-test/unavailable",
      agents: { forensics: { model: "openai/gpt-5.4-mini" } },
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
    expect(servers.data).toContainEqual({ name: "playwright_fixture", status: { status: "disabled" } })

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
    const imported = path.join(state, "artifacts", "demo", filename)
    expect(await readFile(imported, "utf8")).toBe(sample)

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

    const inboxResult = await request(sessionPath + "/inbox")
    expect(inboxResult.ok).toBe(true)
    const reports = await inboxResult.text()
    expect(reports).toContain("Imported 1 file(s)")
    expect(reports).toContain("was already imported")
    expect(reports).toContain("http sample.har")
    expect(reports).toContain(createHash("sha256").update(sample).digest("hex"))
    expect(reports).toContain("Fast triage suggestion unavailable. Local inventory is complete.")
    expect(reports).toContain("Local review queue: 0 candidate record(s)")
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
