import { expect, test } from "bun:test"
import { SessionSystemPrompt } from "@opencode/core/session/system-prompt"

test("renders the default system prompt instructions", () => {
  const prompt = SessionSystemPrompt.make(["edit", "read", "shell"])
  for (const feature of [
    "web",
    "crypto",
    "pwn",
    "reverse",
    "forensics",
    "misc-osint",
    "writeup",
    "/triage",
    "/sync",
    "Flag Harvester",
    "Prompt Injection Shield",
  ]) {
    expect(prompt).toContain(feature)
  }
  expect(prompt).not.toContain("${FARCYSE_TOOL_GUIDANCE}")
  expect(prompt).toContain("Use the edit tool for targeted changes to existing text files")
})
