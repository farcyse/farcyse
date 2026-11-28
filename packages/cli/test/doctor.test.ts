import { describe, expect, test } from "bun:test"
import { detectPlaywrightMcpMode, doctorWslChecks, summarizeDoctor } from "../src/commands/handlers/doctor"

describe("doctor playwright MCP preflight", () => {
  test("detects extension/cdp-endpoint/persistent", () => {
    expect(detectPlaywrightMcpMode(["npx", "@playwright/mcp@0.0.86", "--extension"]).mode).toBe("extension")
    expect(
      detectPlaywrightMcpMode(["npx", "@playwright/mcp@0.0.86", "--cdp-endpoint", "http://127.0.0.1:9222"]).mode,
    ).toBe("cdp-endpoint")
    expect(detectPlaywrightMcpMode(["npx", "@playwright/mcp@0.0.86", "--user-data-dir", "/tmp/pw"]).mode).toBe(
      "persistent",
    )
  })

  test("warns on cdp endpoint and flags ambiguous mode", () => {
    const cdp = detectPlaywrightMcpMode(["npx", "@playwright/mcp", "--cdp-endpoint", "http://127.0.0.1:9222"])
    expect(cdp.ok).toBe(true)
    expect(cdp.detail).toContain("WARNING")

    const amb = detectPlaywrightMcpMode([
      "npx",
      "@playwright/mcp",
      "--extension",
      "--cdp-endpoint",
      "http://127.0.0.1:9222",
    ])
    expect(amb.ok).toBe(false)
    expect(amb.detail).toContain("ambiguous")
  })
})

test("checks Ubuntu tool availability and the Python modules in the WSL venv", async () => {
  const python = "/home/contest/ctf-venv/bin/python"
  const result = await doctorWslChecks(async (args) => {
    const output = (stdout: string, code = 0) => ({ stdout, code, stderr: "" })
    if (args[0] === "--list") {
      expect(args).toEqual(["--list", "--quiet"])
      return output("Docker Desktop\r\nUbuntu\r\n")
    }
    expect(args.slice(0, 3)).toEqual(["-d", "Ubuntu", "--"])
    switch (args[3]) {
      case "which":
        return output("/usr/bin/file\n/usr/bin/python3", 1)
      case "printenv":
        expect(args.slice(4)).toEqual(["HOME"])
        return output("/home/contest")
      case "dpkg":
        expect(args.slice(4)).toContain("libewf-tools")
        return output(
          "Package: libewf-tools\nStatus: install ok installed\n\nPackage: jq\nStatus: deinstall ok config-files",
          1,
        )
      case python:
        if (args[4] === "--version") return output("Python 3.14.4")
        expect(args.slice(4, 6)).toEqual(["-I", "-c"])
        expect(args.slice(7)).toEqual(["pwnlib", "capstone", "elftools", "unicorn", "Crypto", "z3", "pyewf"])
        return output("pwnlib capstone elftools unicorn Crypto z3 pyewf")
      default:
        throw new Error(`Unexpected WSL command ${args[3]}`)
    }
  })
  expect(result.tools).toContainEqual(expect.objectContaining({ name: "wsl-distro:Ubuntu", ok: true }))
  expect(result.tools).toContainEqual({ name: "wsl:file", category: "wsl", ok: true })
  expect(result.tools).toContainEqual({ name: "wsl:libewf-tools", category: "wsl", ok: true })
  expect(result.tools).toContainEqual({ name: "wsl:jq", category: "wsl", ok: false })
  expect(result.python).toContainEqual({
    name: "python-venv",
    category: "python",
    ok: true,
    detail: "/home/contest/ctf-venv",
  })
  expect(summarizeDoctor(result.python ?? [])).toContainEqual({
    label: "Python dan venv",
    status: "OK",
    detail: "9/9 lolos",
  })
})

test("stops probing when Ubuntu is absent", async () => {
  const result = await doctorWslChecks(async (args) => {
    expect(args).toEqual(["--list", "--quiet"])
    return { stdout: "Debian", code: 0, stderr: "" }
  })
  expect(result.tools).toEqual([{ name: "wsl-distro:Ubuntu", category: "wsl", ok: false, detail: "Debian" }])
  expect(result.python).toBeUndefined()
})

test("summarizeDoctor includes Lightpanda status", () => {
  expect(
    summarizeDoctor([
      { name: "lightpanda", ok: true, detail: "native · /usr/bin/lightpanda", category: "lightpanda" },
      { name: "playwright-mcp-mode", ok: true, detail: "extension", category: "playwright" },
      { name: "platform-url", ok: false, detail: "URL belum diisi", category: "platform" },
    ]),
  ).toContainEqual({ label: "Lightpanda", status: "OK", detail: "native · /usr/bin/lightpanda" })
})
