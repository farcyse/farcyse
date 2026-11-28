import { InputRenderable, TextareaRenderable } from "@opentui/core"
import { expect, test } from "bun:test"
import { setupStart, setupTransition, type KickoffOptions, type SetupForm } from "../../../src/component/setup"
import { createAppFixture } from "../../fixture/app"

const defaults: SetupForm = { url: "", cdp: "http://127.0.0.1:9222", token: "", mode: "skip", flagFormat: "" }

test("setup transitions cover normal flow and each Escape destination", () => {
  expect(setupStart(false)).toBe("init")
  expect(setupStart(true)).toBe("config")
  expect(setupTransition("init", "next")).toBe("config")
  expect(setupTransition("config", "next")).toBe("doctor")
  expect(setupTransition("doctor", "next")).toBe("report")
  expect(setupTransition("report", "next")).toBe("kickoff")
  expect(setupTransition("kickoff", "next")).toBe("closed")
  expect(setupTransition("init", "skip")).toBe("closed")
  expect(setupTransition("config", "skip")).toBe("doctor")
  expect(setupTransition("doctor", "skip")).toBe("kickoff")
  expect(setupTransition("report", "skip")).toBe("closed")
  expect(setupTransition("kickoff", "skip")).toBe("closed")
})

test("startup setup uses keyboard input, masks the token, and puts kickoff in the composer", async () => {
  const init = Promise.withResolvers<void>()
  const draft = "Kickoff FarCyse\nRangkum Doctor"
  const calls: string[] = []
  let saved: SetupForm | undefined
  let options: KickoffOptions | undefined
  await using app = await createAppFixture({
    width: 54,
    height: 24,
    wizard: {
      startupDirectory: process.cwd(),
      load: async () => ({ exists: false, form: defaults }),
      initialize: () => init.promise,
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
    },
  })
  await app.waitForFrame((frame) => frame.includes("Folder ini belum diinisialisasi"))
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("Menginisialisasi workspace"))
  init.resolve()
  await app.waitForFrame((frame) => frame.includes("URL Web Lomba"))
  await app.waitFor(() => app.renderer.currentFocusedEditor instanceof InputRenderable)
  await app.mockInput.typeText("https://contest.example/")
  app.mockInput.pressTab()
  app.mockInput.pressKey(" ")
  await app.waitForFrame((frame) => frame.includes("Extension Token"))
  app.mockInput.pressArrow("down")
  await app.waitForFrame((frame) => frame.includes("› Extension Token"))
  app.mockInput.pressKey("x")
  await app.mockInput.pasteBracketedText("fixture-secret")
  const masked = await app.waitForFrame((frame) => frame.includes("••••"))
  expect(masked).not.toContain("fixture-secret")
  app.mockInput.pressTab()
  await app.waitForFrame((frame) => frame.includes("› Format Flag"))
  await app.mockInput.typeText("CTF{...}")
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("Jalankan preflight check"))
  expect(saved).toMatchObject({
    url: "https://contest.example/",
    mode: "extension",
    token: "xfixture-secret",
    flagFormat: "CTF{...}",
  })
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("WARN") && frame.includes("2/3 lolos"))
  expect(calls).toEqual(["save", "doctor"])
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("[x] Tinjau aturan publik"))
  app.mockInput.pressArrow("down")
  app.mockInput.pressKey(" ")
  await app.waitForFrame((frame) => frame.includes("[ ] Tinjau aturan publik"))
  app.mockInput.pressEnter()
  await app.waitFor(() => app.renderer.currentFocusedEditor?.plainText === draft)
  expect(options).toEqual({ localReadiness: true, publicRules: false })
})

test("Escape leaves a fresh folder untouched and /setup starts at config for an existing workspace", async () => {
  let initialized = false
  let existing = false
  let saved = false
  await using app = await createAppFixture({
    wizard: {
      startupDirectory: process.cwd(),
      load: async () => ({ exists: existing, form: { ...defaults, url: "https://saved.example/" } }),
      initialize: async () => {
        initialized = true
      },
      save: async () => {
        saved = true
      },
      doctor: async () => [],
      kickoff: async () => "",
    },
  })
  await app.waitForFrame((frame) => frame.includes("1/4  Workspace"))
  app.mockInput.pressEscape()
  await app.waitFor(() => app.renderer.currentFocusedEditor instanceof TextareaRenderable)
  expect(initialized).toBe(false)

  existing = true
  const editor = app.renderer.currentFocusedEditor
  if (!(editor instanceof TextareaRenderable)) throw new Error("Expected the chat composer to be focused")
  editor.setText("")
  await app.mockInput.typeText("/setup")
  app.mockInput.pressEnter()
  await app.waitForFrame((frame) => frame.includes("2/4") && frame.includes("https://saved.example/"))
  app.mockInput.pressEscape()
  await app.waitForFrame((frame) => frame.includes("Jalankan preflight check"))
  expect(saved).toBe(false)
  app.mockInput.pressEscape()
  await app.waitForFrame((frame) => frame.includes("4/4  Kickoff manual"))
  app.mockInput.pressEscape()
  await app.waitForFrame((frame) => !frame.includes("Kickoff manual"))
})
