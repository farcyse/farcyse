import { expect, test } from "bun:test"
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { parse } from "jsonc-parser"
import { initialize } from "../src/commands/handlers/init"
import { doctorConfigChecks, summarizeDoctor } from "../src/commands/handlers/doctor"
import { loadSetup, saveKickoff, saveSetup, shouldStartSetup } from "../src/services/setup"
import { tmpdir } from "./fixture/tmpdir"

test("startup requires a fresh directory and both terminal streams", async () => {
  await using tmp = await tmpdir()
  const tty = { stdinTTY: true, stdoutTTY: true, noWizard: false }
  expect(shouldStartSetup(tmp.path, tty)).toBe(true)
  expect(shouldStartSetup(tmp.path, { ...tty, stdinTTY: false })).toBe(false)
  expect(shouldStartSetup(tmp.path, { ...tty, stdoutTTY: false })).toBe(false)
  expect(shouldStartSetup(tmp.path, { ...tty, noWizard: true })).toBe(false)
  const metadataOnly = path.join(tmp.path, "partial")
  await mkdir(path.join(metadataOnly, ".farcyse"), { recursive: true })
  expect(shouldStartSetup(metadataOnly, tty)).toBe(false)
  await writeFile(path.join(tmp.path, "farcyse.json"), "{}")
  expect(shouldStartSetup(tmp.path, tty)).toBe(false)
})

test("workspace initialization creates a starter config and local folders", async () => {
  await using tmp = await tmpdir()
  const result = await initialize(tmp.path, false, "workspace")
  expect(result.written).toEqual(["farcyse.json"])
  expect(await readdir(path.join(tmp.path, ".farcyse"))).toEqual(["artifacts", "inbox"])
  expect(await readdir(path.join(tmp.path, "scripts"))).toEqual([])
  expect(await Bun.file(path.join(tmp.path, "farcyse.json")).json()).toEqual({})
})

test("setup edits JSONC in place, preserving sibling fields and older MCP servers", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "farcyse.json")
  const fixture = { type: "local", command: ["npx", "@playwright/mcp", "--extension"], disabled: true }
  const existing = {
    platform: { type: "ctfd", base_url: "https://old.example/", auth_type: "cookie", challenge_list_path: "/list" },
    mcp: {
      timeout: { catalog: 1000 },
      servers: { playwright_fixture: fixture, docs: { type: "remote", url: "https://docs.example" } },
    },
    custom: { keep: true },
  }
  await writeFile(file, JSON.stringify(existing, null, 2).replace("{", "{\n  // preserve this comment"))
  const { form, exists } = await loadSetup(tmp.path)
  expect(exists).toBe(true)
  expect(form.url).toBe(existing.platform.base_url)
  expect(form.mode).toBe("extension")

  await saveSetup(tmp.path, path.join(tmp.path, "secrets"), {
    ...form,
    url: "https://contest.example/",
    flagFormat: "CTF{...}",
    mode: "cdp",
    cdp: "",
  })
  const saved = await readFile(file, "utf8")
  expect(saved).toContain("// preserve this comment")
  expect(parse(saved)).toEqual({
    ...existing,
    platform: { ...existing.platform, base_url: "https://contest.example/" },
    flag_format: "CTF{...}",
    mcp: {
      ...existing.mcp,
      servers: {
        ...existing.mcp.servers,
        playwright_setup: {
          type: "local",
          command: ["npx", "-y", "@playwright/mcp@0.0.86", "--cdp-endpoint", "http://127.0.0.1:9222"],
          disabled: true,
          protocol: "legacy",
        },
      },
    },
  })
  expect(await readdir(tmp.path)).toEqual(["farcyse.json"])
  const summary = summarizeDoctor(await doctorConfigChecks(tmp.path))
  expect(summary).toContainEqual({ label: "Playwright MCP", status: "OK", detail: "cdp-endpoint · belum diaktifkan" })
  expect(summary).toContainEqual({ label: "URL lomba", status: "OK", detail: "Format URL valid" })
})

test("extension token stays outside the project config and is retained when left blank", async () => {
  await using workspace = await tmpdir()
  await using secrets = await tmpdir()
  const token = "fixture-extension-token"
  const { form } = await loadSetup(workspace.path)
  await saveSetup(workspace.path, secrets.path, { ...form, mode: "extension", token })
  const file = path.join(workspace.path, "farcyse.json")
  const saved = await readFile(file, "utf8")
  expect(saved).not.toContain(token)
  const [secret] = await readdir(secrets.path)
  expect(await readFile(path.join(secrets.path, secret), "utf8")).toBe(token + "\n")
  const config = JSON.parse(saved)
  expect(config.mcp.servers.playwright_setup.environment.PLAYWRIGHT_MCP_EXTENSION_TOKEN).toBe(
    `{file:${path.join(secrets.path, secret)}}`,
  )
  expect(JSON.stringify(await doctorConfigChecks(workspace.path))).not.toContain(token)
  const reopened = await loadSetup(workspace.path)
  expect(reopened.form.token).toBe("")
  await saveSetup(workspace.path, secrets.path, reopened.form)
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(config)
})

test("invalid input leaves the authored config and extension token untouched", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "farcyse.json")
  await writeFile(file, '{"custom":42}\n')
  const { form } = await loadSetup(tmp.path)
  await expect(
    saveSetup(tmp.path, path.join(tmp.path, "secrets"), {
      ...form,
      url: "file:///tmp",
      mode: "extension",
      token: "fixture",
    }),
  ).rejects.toThrow("Masukkan URL lomba")
  expect(await readFile(file, "utf8")).toBe('{"custom":42}\n')
  expect(await readdir(tmp.path)).toEqual(["farcyse.json"])
})

test.each([
  { localReadiness: true, publicRules: true },
  { localReadiness: true, publicRules: false },
  { localReadiness: false, publicRules: true },
])("kickoff draft follows the saved selections %j", async (options) => {
  await using tmp = await tmpdir()
  const draft = await saveKickoff(tmp.path, options)
  expect(draft.includes(".farcyse/doctor-report.json")).toBe(options.localReadiness)
  expect(draft.includes("Tanyakan URL lomba")).toBe(options.publicRules)
  expect(await Bun.file(path.join(tmp.path, ".farcyse", "kickoff.json")).json()).toEqual(options)
  expect((await loadSetup(tmp.path)).kickoff).toEqual(options)
})

test("a blank checklist does not write kickoff preferences", async () => {
  await using tmp = await tmpdir()
  await expect(saveKickoff(tmp.path, { localReadiness: false, publicRules: false })).rejects.toThrow("setidaknya satu")
  expect(await readdir(tmp.path)).toEqual([])
})
