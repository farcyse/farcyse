import { InputRenderable, TextareaRenderable } from "@opentui/core"
import { expect, test } from "bun:test"
import {
  kickoffDefaults,
  setupBack,
  setupStart,
  setupTransition,
  type KickoffOptions,
  type SetupForm,
} from "../../../src/component/setup"
import { createAppFixture } from "../../fixture/app"

const defaults: SetupForm = { url: "", token: "", flagFormat: "", skill: "", lightpanda: "skip" }

test("setup transitions cover normal flow and each Escape destination", () => {
  expect(setupStart(false)).toBe("init")
  expect(setupStart(true)).toBe("config")
  expect(setupTransition("init", "next")).toBe("lightpanda")
  expect(setupTransition("lightpanda", "next")).toBe("config")
  expect(setupTransition("config", "next")).toBe("doctor")
  expect(setupTransition("doctor", "next")).toBe("report")
  expect(setupTransition("report", "next")).toBe("kickoff")
  expect(setupTransition("kickoff", "next")).toBe("closed")
  expect(setupTransition("init", "skip")).toBe("closed")
  expect(setupTransition("lightpanda", "skip")).toBe("config")
  expect(setupTransition("config", "skip")).toBe("doctor")
  expect(setupTransition("doctor", "skip")).toBe("kickoff")
  expect(setupTransition("report", "skip")).toBe("closed")
  expect(setupTransition("kickoff", "skip")).toBe("closed")
  expect(setupBack("init", "init", false)).toBeUndefined()
  expect(setupBack("lightpanda", "init", false)).toBe("init")
  expect(setupBack("config", "config", false)).toBeUndefined()
  expect(setupBack("config", "init", false)).toBe("lightpanda")
  expect(setupBack("doctor", "init", false)).toBe("config")
  expect(setupBack("report", "init", true)).toBe("config")
  expect(setupBack("kickoff", "init", true)).toBe("report")
  expect(setupBack("kickoff", "init", false)).toBe("doctor")
})

test("startup setup preserves the extension-only form, report, and checklist through back navigation", async () => {
  const init = Promise.withResolvers<void>()
  const draft = "Kickoff FarCyse\nRangkum Doctor"
  const calls: string[] = []
  let saved: SetupForm | undefined
  let options: KickoffOptions | undefined
  await using app = await createAppFixture({
    width: 54,
    height: 28,
    wizard: {
      startupDirectory: process.cwd(),
      load: async () => ({ exists: false, form: defaults }),
      initialize: () => {
        calls.push("init")
        return init.promise
      },
      save: async (_, form) => {
        calls.push("save")
        saved = form
      },
      doctor: async () => {
        calls.push("doctor")
        return [{ label: "Python dan venv", status: "WARN", detail: "2/3 lolos" }]
      },
      kickoff: async (_, selection) => {
        options = selection
        return draft
      },
      lightpanda: {
        detect: async () => {
          calls.push("lightpanda.detect")
          return {
            installed: true,
            runtime: "native",
            path: "/usr/bin/lightpanda",
            wsl: false,
            docker: false,
            state: "already_installed",
          }
        },
        install: async (runtime) => ({ runtime, command: [runtime] }),
      },
    },
  })
  await app.waitForFrame((frame) => frame.includes("Folder ini belum diinisialisasi"))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("Menginisialisasi workspace"))
  init.resolve()
  await app.waitForFrame((frame) => frame.includes("Lightpanda terdeteksi") && frame.includes("2/5  Lightpanda MCP"))
  app.mockInput.pressEnter()
  const config = await app.waitForFrame((frame) => frame.includes("Kembali Ctrl+B") && frame.includes("Format Flag"))
  expect(config).not.toContain("CDP")
  expect(config).not.toContain("Mode Playwright MCP")
  expect(config.indexOf("URL Web Lomba")).toBeLessThan(config.indexOf("Playwright Extension Token"))
  expect(config.indexOf("Playwright Extension Token")).toBeLessThan(config.indexOf("Format Flag"))
  await app.waitFor(() => app.renderer.currentFocusedEditor instanceof InputRenderable)
  await app.mockInput.typeText("https://contest.example/Xz")
  app.mockInput.pressArrow("left")
  app.mockInput.pressBackspace()
  app.mockInput.pressArrow("right")
  app.mockInput.pressBackspace()
  app.mockInput.pressTab()
  await app.waitForFrame((frame) => frame.includes("› Playwright Extension Token"))
  app.mockInput.pressKey("x")
  await app.mockInput.pasteBracketedText("fixture-secre9t")
  app.mockInput.pressArrow("left")
  app.mockInput.pressBackspace()
  app.mockInput.pressArrow("right")
  const masked = await app.waitForFrame((frame) => frame.includes("••••"))
  expect(masked).not.toContain("fixture-secre")
  app.mockInput.pressTab()
  await app.waitForFrame((frame) => frame.includes("› Format Flag"))
  await app.mockInput.typeText("CTF{...}")
  app.mockInput.pressTab()
  await app.waitForFrame((frame) => frame.includes("› Skill Pribadi"))
  await app.mockInput.typeText("fokus web")
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("Jalankan preflight check"))
  expect(saved).toMatchObject({
    url: "https://contest.example/",
    token: "xfixture-secret",
    flagFormat: "CTF{...}",
    skill: "fokus web",
    lightpanda: "native",
  })
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("WARN") && frame.includes("2/3 lolos"))
  expect(calls).toEqual(["init", "lightpanda.detect", "save", "doctor"])
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("5/5  Mode Kickoff Agen") && frame.includes("[x] Web Recon"))
  app.mockInput.pressArrow("down")
  app.mockInput.pressKey(" ")
  const kickoff = await app.waitForFrame((frame) => frame.includes("[ ] Web Recon"))
  const lines = kickoff.split("\n")
  const row = lines.findIndex((line) => line.includes("Kembali Ctrl+B"))
  expect(row).toBeGreaterThanOrEqual(0)
  await app.mockMouse.click(lines[row].indexOf("Kembali Ctrl+B"), row)
  await app.waitForFrame((frame) => frame.includes("Hasil Doctor") && frame.includes("2/3 lolos"))
  app.mockInput.pressKey("b", { ctrl: true })
  const previous = await app.waitForFrame(
    (frame) =>
      frame.includes("https://contest.example/") &&
      frame.includes("CTF{...}") &&
      frame.includes("fokus web") &&
      frame.includes("••••"),
  )
  expect(previous).not.toContain("fixture-secre")
  await app.waitFor(() => app.renderer.currentFocusedEditor instanceof InputRenderable)
  app.mockInput.pressKey("b", { ctrl: true })
  await app.waitForFrame((frame) => frame.includes("2/5  Lightpanda MCP") && frame.includes("Lightpanda terdeteksi"))
  app.mockInput.pressKey("b", { ctrl: true })
  await app.waitForFrame((frame) => frame.includes("1/5  Workspace") && frame.includes("Workspace FarCyse sudah siap"))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("2/5  Lightpanda MCP"))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("3/5") && frame.includes("••••"))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("Jalankan preflight check"))
  expect(calls).toEqual(["init", "lightpanda.detect", "save", "doctor", "lightpanda.detect", "save"])
  expect(saved).toEqual({
    url: "https://contest.example/",
    token: "xfixture-secret",
    flagFormat: "CTF{...}",
    skill: "fokus web",
    lightpanda: "native",
  })
  app.mockInput.pressEscape()
  await app.waitForFrame((frame) => frame.includes("5/5  Mode Kickoff Agen") && frame.includes("[ ] Web Recon"))
  app.mockInput.pressKey("b", { ctrl: true })
  await app.waitForFrame((frame) => frame.includes("Hasil Doctor") && frame.includes("2/3 lolos"))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("5/5  Mode Kickoff Agen"))
  app.mockInput.pressEnter()
  await app.waitFor(() => app.renderer.currentFocusedEditor?.plainText === draft)
  expect(options).toEqual({ ...kickoffDefaults, publicRules: false })
})

test("the kickoff checklist exposes six options and stores the toggled wave watch flags", async () => {
  let options: KickoffOptions | undefined
  await using app = await createAppFixture({
    width: 72,
    height: 30,
    wizard: {
      startupDirectory: process.cwd(),
      load: async () => ({ exists: true, form: defaults }),
      initialize: async () => {},
      save: async () => {},
      doctor: async () => [],
      kickoff: async (_, selection) => {
        options = selection
        return "Kickoff FarCyse"
      },
      lightpanda: {
        detect: async () => ({
          installed: true,
          runtime: "native",
          path: "/usr/bin/lightpanda",
          wsl: false,
          docker: false,
          state: "already_installed",
        }),
        install: async (runtime) => ({ runtime, command: [runtime] }),
      },
    },
  })
  await app.waitForFrame((frame) => frame.includes("2/5  Lightpanda MCP"))
  app.mockInput.pressEnter()
  const config = await app.waitForFrame((frame) => frame.includes("3/5") && frame.includes("Skill Pribadi"))
  expect(config.indexOf("Format Flag")).toBeLessThan(config.indexOf("Skill Pribadi"))
  expect(config).toContain("SKILL.md")
  expect(config).toContain("catatan singkat")
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("Jalankan preflight check"))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("Hasil Doctor"))
  app.mockInput.pressEnter()
  const kickoff = await app.waitForFrame(
    (frame) => frame.includes("5/5  Mode Kickoff Agen") && frame.includes("Auto-Watch"),
  )
  for (const label of [
    "Prep Internal",
    "Web Recon",
    "Auto-Watch (Start & Gelombang Baru)",
    "Auto-Sync & Triage",
    "Auto-Submit",
    "Auto-Writeup",
  ])
    expect(kickoff).toContain(label)
  expect(kickoff).toContain("[x] Prep Internal")
  expect(kickoff).toContain("[ ] Auto-Writeup")
  for (let index = 0; index < 5; index++) app.mockInput.pressArrow("down")
  app.mockInput.pressKey(" ")
  await app.waitForFrame((frame) => frame.includes("[x] Auto-Writeup"))
  app.mockInput.pressEnter()
  await app.waitFor(() => options !== undefined)
  expect(options).toEqual({ ...kickoffDefaults, autoWriteup: true })
})

test("Escape leaves a fresh folder untouched and /setup starts at config for an existing workspace", async () => {
  let initialized = false
  let existing = false
  let saved = false
  await using app = await createAppFixture({
    wizard: {
      startupDirectory: process.cwd(),
      load: async () => ({
        exists: existing,
        form: { ...defaults, url: "https://saved.example/" },
      }),
      initialize: async () => {
        initialized = true
      },
      save: async () => {
        saved = true
      },
      doctor: async () => [],
      kickoff: async () => "",
      lightpanda: {
        detect: async () => ({
          installed: true,
          runtime: "native",
          path: "/usr/bin/lightpanda",
          wsl: false,
          docker: false,
          state: "already_installed",
        }),
        install: async (runtime) => ({ runtime, command: [runtime] }),
      },
    },
  })
  await app.waitForFrame((frame) => frame.includes("1/5  Workspace"))
  app.mockInput.pressEscape()
  await app.waitFor(() => app.renderer.currentFocusedEditor instanceof TextareaRenderable)
  expect(initialized).toBe(false)

  existing = true
  const editor = app.renderer.currentFocusedEditor
  if (!(editor instanceof TextareaRenderable)) throw new Error("Expected the chat composer to be focused")
  editor.setText("")
  await app.mockInput.typeText("/setup")
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("2/5  Lightpanda MCP"))
  app.mockInput.pressEnter()
  const config = await app.waitForFrame((frame) => frame.includes("3/5") && frame.includes("https://saved.example/"))
  expect(config).not.toContain("Kembali")
  app.mockInput.pressEscape()
  await app.waitForFrame((frame) => frame.includes("Jalankan preflight check"))
  expect(saved).toBe(false)
  app.mockInput.pressEscape()
  await app.waitForFrame((frame) => frame.includes("5/5  Mode Kickoff Agen"))
  app.mockInput.pressKey("b", { ctrl: true })
  await app.waitForFrame((frame) => frame.includes("Jalankan preflight check"))
  app.mockInput.pressKey("b", { ctrl: true })
  await app.waitForFrame((frame) => frame.includes("3/5") && frame.includes("https://saved.example/"))
  app.mockInput.pressEscape()
  await app.waitForFrame((frame) => frame.includes("Jalankan preflight check"))
  app.mockInput.pressEscape()
  await app.waitForFrame((frame) => frame.includes("5/5  Mode Kickoff Agen"))
  app.mockInput.pressEscape()
  await app.waitForFrame((frame) => !frame.includes("Mode Kickoff Agen"))
})
