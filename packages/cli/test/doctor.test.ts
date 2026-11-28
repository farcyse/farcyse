import { describe, expect, test } from "bun:test"
import { detectPlaywrightMcpMode } from "../src/commands/handlers/doctor"

describe("doctor playwright MCP preflight", () => {
  test("detects extension/cdp-endpoint/persistent", () => {
    expect(detectPlaywrightMcpMode(["npx", "@playwright/mcp@0.0.86", "--extension"]).mode).toBe("extension")
    expect(detectPlaywrightMcpMode(["npx", "@playwright/mcp@0.0.86", "--cdp-endpoint", "http://127.0.0.1:9222"]).mode).toBe("cdp-endpoint")
    expect(detectPlaywrightMcpMode(["npx", "@playwright/mcp@0.0.86", "--user-data-dir", "/tmp/pw"]).mode).toBe("persistent")
  })

  test("warns on cdp endpoint and flags ambiguous mode", () => {
    const cdp = detectPlaywrightMcpMode(["npx", "@playwright/mcp", "--cdp-endpoint", "http://127.0.0.1:9222"])
    expect(cdp.ok).toBe(true)
    expect(cdp.detail).toContain("WARNING")

    const amb = detectPlaywrightMcpMode(["npx", "@playwright/mcp", "--extension", "--cdp-endpoint", "http://127.0.0.1:9222"])
    expect(amb.ok).toBe(false)
    expect(amb.detail).toContain("ambiguous")
  })
})

