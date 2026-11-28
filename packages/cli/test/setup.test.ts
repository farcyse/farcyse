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

test("extension-only form saves the token in an existing entry and preserves other JSONC fields", async () => {
  await using tmp = await tmpdir()
  await using secrets = await tmpdir()
  const file = path.join(tmp.path, "farcyse.json")
  const fixture = {
    type: "local",
    command: ["npx", "@playwright/mcp", "--browser", "chrome", "--extension"],
    disabled: true,
    codemode: false,
    environment: { BROWSER_TEST: "keep" },
  }
  const existing = {
    platform: {
      type: "ctfd",
      base_url: "https://old.example/",
      auth_type: "cookie",
      challenge_list_path: "/list",
    },
    mcp: {
      timeout: { catalog: 1000 },
      servers: {
        playwright_fixture: fixture,
        docs: { type: "remote", url: "https://docs.example" },
      },
    },
    custom: { keep: true },
  }
  await writeFile(file, JSON.stringify(existing, null, 2).replace("{", "{\n  // preserve this comment"))
  const { form, exists } = await loadSetup(tmp.path)
  expect(exists).toBe(true)
  expect(form).toEqual({
    url: existing.platform.base_url,
    token: "",
    flagFormat: "",
    skill: "",
    lightpanda: "skip",
  })

  await saveSetup(tmp.path, secrets.path, {
    ...form,
    url: "https://contest.example/",
    flagFormat: "CTF{...}",
    token: "new-test-token",
  })
  const [secret] = await readdir(secrets.path)
  expect(await readFile(path.join(secrets.path, secret), "utf8")).toBe("new-test-token\n")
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
        playwright_fixture: {
          ...fixture,
          environment: {
            ...fixture.environment,
            PLAYWRIGHT_MCP_EXTENSION_TOKEN: `{file:${path.join(secrets.path, secret)}}`,
          },
        },
      },
    },
  })
  expect(await readdir(tmp.path)).toEqual(["farcyse.json"])
  const summary = summarizeDoctor(await doctorConfigChecks(tmp.path))
  expect(summary).toContainEqual({
    label: "Playwright MCP",
    status: "WARN",
    detail: "extension · nonaktif",
  })
  expect(summary).toContainEqual({
    label: "URL lomba",
    status: "OK",
    detail: "Format URL valid",
  })

})

test("a blank token preserves CDP and the Doctor still checks the original entry", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "farcyse.json")
  const primary = {
    type: "local",
    command: ["npx", "@playwright/mcp", "--cdp-endpoint", "http://localhost:9223"],
  }
  const staged = {
    type: "local",
    command: ["npx", "@playwright/mcp", "--extension"],
    disabled: true,
  }
  const servers = { playwright_setup: staged, playwright_fixture: primary }
  await Bun.write(file, JSON.stringify({ mcp: { servers } }))
  const { form } = await loadSetup(tmp.path)
  expect(summarizeDoctor(await doctorConfigChecks(tmp.path))).toContainEqual({
    label: "Playwright MCP",
    status: "OK",
    detail: expect.stringContaining("--cdp-endpoint"),
  })
  await saveSetup(tmp.path, path.join(tmp.path, "secrets"), {
    ...form,
    flagFormat: "CTF{...}",
  })
  expect(await Bun.file(file).json()).toEqual({
    mcp: { servers },
    flag_format: "CTF{...}",
  })
  expect(await readdir(tmp.path)).toEqual(["farcyse.json"])
})

test.each(["native", "legacy"] as const)(
  "a blank token leaves the existing %s extension enabled and retains its credential reference",
  async (layout) => {
    await using tmp = await tmpdir()
    const file = path.join(tmp.path, "farcyse.json")
    const entry = {
      type: "local",
      command: ["npx", "@playwright/mcp", "--extension"],
      cwd: "browser",
      environment: {
        PLAYWRIGHT_MCP_EXTENSION_TOKEN: "{env:PLAYWRIGHT_MCP_EXTENSION_TOKEN}",
      },
    }
    const mcp = (server: object) =>
      layout === "native" ? { servers: { local_browser: server } } : { local_browser: server }
    await Bun.write(file, JSON.stringify({ mcp: mcp(entry) }))
    const { form } = await loadSetup(tmp.path)
    await saveSetup(tmp.path, path.join(tmp.path, "secrets"), {
      ...form,
      token: "  ",
    })
    await expect(
      saveSetup(tmp.path, path.join(tmp.path, "secrets"), {
        ...form,
        token: "other-token",
      }),
    ).rejects.toThrow("Playwright MCP sedang aktif")
    expect(await Bun.file(file).json()).toEqual({ mcp: mcp(entry) })
    expect(await readdir(tmp.path)).toEqual(["farcyse.json"])
  },
)

test("extension token stays outside the project config and is retained when left blank", async () => {
  await using workspace = await tmpdir()
  await using secrets = await tmpdir()
  const token = "fixture-extension-token"
  const { form } = await loadSetup(workspace.path)
  const file = path.join(workspace.path, "farcyse.json")
  await saveSetup(workspace.path, secrets.path, form)
  expect(await Bun.file(file).json()).toEqual({})
  expect(await readdir(secrets.path)).toEqual([])
  await saveSetup(workspace.path, secrets.path, { ...form, token })
  const saved = await readFile(file, "utf8")
  expect(saved).not.toContain(token)
  const [secret] = await readdir(secrets.path)
  expect(await readFile(path.join(secrets.path, secret), "utf8")).toBe(token + "\n")
  const config = JSON.parse(saved)
  expect(config.mcp.servers.playwright_setup).toMatchObject({
    command: ["npx", "-y", "@playwright/mcp@0.0.86", "--extension"],
    disabled: true,
  })
  expect(config.mcp.servers.playwright_setup.environment.PLAYWRIGHT_MCP_EXTENSION_TOKEN).toBe(
    `{file:${path.join(secrets.path, secret)}}`,
  )
  expect(JSON.stringify(await doctorConfigChecks(workspace.path))).not.toContain(token)
  const reopened = await loadSetup(workspace.path)
  expect(reopened.form.token).toBe("")
  await saveSetup(workspace.path, secrets.path, reopened.form)
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(config)
})

test.each([
  { type: "remote", url: "https://browser.example/mcp" },
  {
    type: "local",
    command: ["npx", "@playwright/mcp", "--cdp-endpoint", "http://localhost:9223"],
    disabled: true,
  },
])("a token neither replaces nor duplicates a non-extension integration %j", async (server) => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "farcyse.json")
  const config = { mcp: { servers: { playwright: server } } }
  await Bun.write(file, JSON.stringify(config))
  const { form } = await loadSetup(tmp.path)
  await expect(
    saveSetup(tmp.path, path.join(tmp.path, "secrets"), {
      ...form,
      token: "new-token",
    }),
  ).rejects.toThrow("Token memerlukan konfigurasi Playwright dalam mode Extension")
  expect(await Bun.file(file).json()).toEqual(config)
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
      token: "fixture",
    }),
  ).rejects.toThrow("Masukkan URL lomba")
  expect(await readFile(file, "utf8")).toBe('{"custom":42}\n')
  expect(await readdir(tmp.path)).toEqual(["farcyse.json"])
})

const kickoffAll = {
  localReadiness: true,
  publicRules: true,
  autoWatch: true,
  autoSync: true,
  autoSubmit: true,
  autoWriteup: true,
}

test.each([
  kickoffAll,
  { ...kickoffAll, autoWriteup: false },
  {
    localReadiness: true,
    publicRules: false,
    autoWatch: false,
    autoSync: false,
    autoSubmit: true,
    autoWriteup: false,
  },
  {
    localReadiness: false,
    publicRules: true,
    autoWatch: true,
    autoSync: false,
    autoSubmit: false,
    autoWriteup: true,
  },
])("kickoff draft follows the saved selections %j", async (options) => {
  await using tmp = await tmpdir()
  const draft = await saveKickoff(tmp.path, options)
  expect(draft.includes(".farcyse/doctor-report.json")).toBe(options.localReadiness)
  expect(draft.includes("Tanyakan URL lomba")).toBe(options.publicRules)
  expect(draft.includes("sync-manifest.json")).toBe(options.autoWatch)
  expect(draft.includes("30 detik")).toBe(options.autoWatch)
  expect(draft.includes("3-5 menit")).toBe(options.autoWatch)
  expect(draft.includes("quick-win")).toBe(options.autoSync)
  expect(draft.includes("boleh langsung mengirim")).toBe(options.autoSubmit)
  expect(draft.includes("minta konfirmasi")).toBe(!options.autoSubmit)
  expect(draft.includes("/writeup")).toBe(options.autoWriteup)
  expect(await Bun.file(path.join(tmp.path, ".farcyse", "kickoff.json")).json()).toEqual(options)
  expect((await loadSetup(tmp.path)).kickoff).toEqual(options)
})

test("a blank checklist does not write kickoff preferences", async () => {
  await using tmp = await tmpdir()
  await expect(
    saveKickoff(tmp.path, {
      localReadiness: false,
      publicRules: false,
      autoWatch: false,
      autoSync: false,
      autoSubmit: false,
      autoWriteup: false,
    }),
  ).rejects.toThrow("setidaknya satu")
  expect(await readdir(tmp.path)).toEqual([])
})

test("a public rules draft can use the saved event URL", async () => {
  await using tmp = await tmpdir()
  await Bun.write(
    path.join(tmp.path, "farcyse.json"),
    JSON.stringify({ platform: { base_url: "https://contest.example/" } }),
  )
  const draft = await saveKickoff(tmp.path, {
    ...kickoffAll,
    localReadiness: false,
    autoWriteup: false,
  })
  expect(draft).toContain('Buka "https://contest.example/" lewat Playwright MCP')
  expect(draft).not.toContain("Tanyakan URL")
})

test("lightpanda config is saved, loaded, and reflected in kickoff draft", async () => {
  await using tmp = await tmpdir()
  await using secrets = await tmpdir()
  const file = path.join(tmp.path, "farcyse.json")
  await Bun.write(file, JSON.stringify({ platform: { base_url: "https://contest.example/" } }))
  const { form } = await loadSetup(tmp.path)
  await saveSetup(tmp.path, secrets.path, { ...form, lightpanda: "docker" })
  expect(await Bun.file(file).json()).toMatchObject({
    mcp: {
      servers: {
        lightpanda: {
          type: "local",
          disabled: false,
          protocol: "legacy",
          environment: { LIGHTPANDA_DISABLE_TELEMETRY: "true" },
        },
      },
    },
  })
  const loaded = await loadSetup(tmp.path)
  expect(loaded.form.lightpanda).toBe("docker")
  const draft = await saveKickoff(tmp.path, kickoffAll)
  expect(draft).toContain("Lightpanda MCP")
  expect(draft).toContain("Cookies (termasuk HttpOnly) dan localStorage/sessionStorage")
  expect(draft).toContain("403/Cloudflare Challenge")
})

test("a blank personal skill keeps the saved custom skills", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "farcyse.json")
  const config = {
    custom_skills: [{ name: "lama", source: "catatan lama", instructions: "catatan lama" }],
  }
  await Bun.write(file, JSON.stringify(config))
  const { form } = await loadSetup(tmp.path)
  expect(form.skill).toBe("catatan lama")
  await saveSetup(tmp.path, path.join(tmp.path, "secrets"), {
    ...form,
    skill: "",
  })
  expect(await Bun.file(file).json()).toEqual(config)
})

test("a local SKILL.md file is copied beside built-in skills without overwriting them", async () => {
  await using tmp = await tmpdir()
  await using source = await tmpdir()
  const builtin = path.join(tmp.path, ".farcyse", "skills", "web-playbook", "SKILL.md")
  await mkdir(path.dirname(builtin), { recursive: true })
  await writeFile(builtin, "# builtin\n")
  const mine = path.join(source.path, "web-playbook.md")
  await writeFile(mine, "# my skill\n")
  const { form } = await loadSetup(tmp.path)
  await saveSetup(tmp.path, path.join(tmp.path, "secrets"), {
    ...form,
    skill: mine,
  })
  expect(await readFile(builtin, "utf8")).toBe("# builtin\n")
  expect(await readFile(path.join(tmp.path, ".farcyse", "skills", "web-playbook-custom", "SKILL.md"), "utf8")).toBe(
    "# my skill\n",
  )
  expect(await Bun.file(path.join(tmp.path, "farcyse.json")).json()).toEqual({
    custom_skills: [
      {
        name: "web-playbook-custom",
        source: mine,
        path: ".farcyse/skills/web-playbook-custom/SKILL.md",
      },
    ],
  })
  expect((await loadSetup(tmp.path)).form.skill).toBe(mine)
  const draft = await saveKickoff(tmp.path, kickoffAll)
  expect(draft).toContain("Skill Pribadi di .farcyse/skills/web-playbook-custom/SKILL.md")
})

test("a local skill folder is copied with its supporting files", async () => {
  await using tmp = await tmpdir()
  await using source = await tmpdir()
  const folder = path.join(source.path, "My Skill")
  await mkdir(folder)
  await writeFile(path.join(folder, "SKILL.md"), "# dir skill\n")
  await writeFile(path.join(folder, "notes.txt"), "helper\n")
  const { form } = await loadSetup(tmp.path)
  await saveSetup(tmp.path, path.join(tmp.path, "secrets"), {
    ...form,
    skill: folder,
  })
  expect(await readFile(path.join(tmp.path, ".farcyse", "skills", "my-skill", "SKILL.md"), "utf8")).toBe(
    "# dir skill\n",
  )
  expect(await readFile(path.join(tmp.path, ".farcyse", "skills", "my-skill", "notes.txt"), "utf8")).toBe("helper\n")
  expect((await Bun.file(path.join(tmp.path, "farcyse.json")).json()).custom_skills).toEqual([
    {
      name: "my-skill",
      source: folder,
      path: ".farcyse/skills/my-skill/SKILL.md",
    },
  ])
})

test("a short note is stored as a custom instruction and referenced by the kickoff draft", async () => {
  await using tmp = await tmpdir()
  const { form } = await loadSetup(tmp.path)
  await saveSetup(tmp.path, path.join(tmp.path, "secrets"), {
    ...form,
    skill: "fokus ke pwn dan crypto",
  })
  expect(await Bun.file(path.join(tmp.path, "farcyse.json")).json()).toEqual({
    custom_skills: [
      {
        name: "catatan-pribadi",
        source: "fokus ke pwn dan crypto",
        instructions: "fokus ke pwn dan crypto",
      },
    ],
  })
  expect(await readdir(tmp.path)).toEqual(["farcyse.json"])
  const draft = await saveKickoff(tmp.path, kickoffAll)
  expect(draft).toContain("Skill Pribadi (catatan): fokus ke pwn dan crypto")
})
