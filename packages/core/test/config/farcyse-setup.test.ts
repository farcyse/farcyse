import { expect, test } from "bun:test"
import { normalize } from "../../src/config/normalize"

test("core loads workspace settings and leaves the staged Playwright integration disabled", () => {
  const settings = {
    platform: { type: "browser-assisted", base_url: "https://contest.example/" },
    flag_format: "CTF{...}",
    mcp: {
      servers: {
        playwright_setup: {
          type: "local",
          command: ["npx", "-y", "@playwright/mcp@0.0.86", "--extension"],
          disabled: true,
          protocol: "legacy",
        },
      },
    },
  }
  const result = normalize(settings)
  expect(result.type).toBe("normalized")
  if (result.type === "rejected") throw new Error("Core rejected valid setup settings")
  expect(result.diagnostics).toEqual([])
  expect(result.encoded).toMatchObject(settings)
})
