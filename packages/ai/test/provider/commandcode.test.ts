import { expect, test } from "bun:test"
import { Effect } from "effect"
import { ai, LLMClient, LLMEvent, Message, SystemPart } from "../../src/effect.js"
import { CommandCode } from "../../src/providers/commandcode.js"
import { compileRequest } from "../../src/route/client.js"
import { it } from "../lib/effect.js"
import { fixedResponse } from "../lib/http.js"

const commandcode = CommandCode.configure({ apiKey: "fixture" })
const lines = (...events: ReadonlyArray<unknown>) => events.map((event) => JSON.stringify(event)).join("\n") + "\n"

// Captured from a live `/alpha/generate` stream on 2026-11-27.
const usage = {
  inputTokens: 7640,
  inputTokenDetails: { noCacheTokens: 88, cacheReadTokens: 7552 },
  outputTokens: 10,
  outputTokenDetails: { textTokens: 2, reasoningTokens: 8 },
  totalTokens: 7650,
  reasoningTokens: 8,
  cachedInputTokens: 7552,
}

test("Command Code sends the CLI envelope and impersonation headers", () => {
  const model = commandcode.model("deepseek/deepseek-v4-pro")
  expect(model.route.endpoint.baseURL).toBe("https://api.commandcode.ai")
  expect(model.options?.headers).toMatchObject({
    "User-Agent": "cli",
    "x-command-code-version": "1.88.5",
    "x-cli-surface": "cli",
  })
})

it.effect("Command Code lowers history, tools and system cache hints", () =>
  Effect.gen(function* () {
    const prepared = yield* compileRequest(
      ai.request({
        model: commandcode.model("deepseek/deepseek-v4-pro"),
        system: [SystemPart.make("Be terse."), SystemPart.make("Second one.")],
        messages: [
          Message.user("List /tmp"),
          Message.assistant([
            { type: "reasoning", text: "I will list files." },
            { type: "tool-call", id: "call_1", name: "list_files", input: { path: "/tmp" } },
          ]),
          Message.tool({ id: "call_1", name: "list_files", result: { type: "text", value: "a.txt" } }),
        ],
        tools: [{ name: "list_files", description: "List files", inputSchema: { type: "object", properties: {} } }],
        maxTokens: 256,
        providerOptions: { reasoningEffort: "high" },
      }),
    )
    expect(prepared.route).toBe("commandcode")
    expect(prepared.body).toMatchObject({
      config: { workingDir: ".", structure: [], isGitRepo: false },
      memory: null,
      taste: null,
      skills: null,
      permissionMode: "standard",
      mode: "agent",
      params: {
        model: "deepseek/deepseek-v4-pro",
        max_tokens: 256,
        stream: true,
        reasoning_effort: "high",
        system: [
          { type: "text", text: "Be terse.\n" },
          { type: "text", text: "Second one." },
        ],
        tools: [{ name: "list_files", description: "List files", input_schema: { type: "object", properties: {} } }],
        messages: [
          { role: "user", content: [{ type: "text", text: "List /tmp" }] },
          {
            role: "assistant",
            content: [
              { type: "reasoning", text: "I will list files." },
              { type: "tool-call", toolCallId: "call_1", toolName: "list_files", input: { path: "/tmp" } },
            ],
          },
          {
            role: "tool",
            content: [
              {
                type: "tool-result",
                toolCallId: "call_1",
                toolName: "list_files",
                output: { type: "text", value: "a.txt" },
              },
            ],
          },
        ],
      },
    })
  }),
)

it.effect("Command Code clamps max_tokens to the endpoint ceiling", () =>
  Effect.gen(function* () {
    const prepared = yield* compileRequest(
      ai.request({ model: commandcode.model("deepseek/deepseek-v4-pro"), prompt: "Hi", maxTokens: 384_000 }),
    )
    expect(prepared.body).toMatchObject({ params: { max_tokens: 200_000 } })
  }),
)

it.effect("Command Code maps reasoning, text and usage", () =>
  Effect.gen(function* () {
    const response = yield* LLMClient.generate(
      ai.request({ model: commandcode.model("deepseek/deepseek-v4-pro"), prompt: "Hi" }),
    ).pipe(
      Effect.provide(
        fixedResponse(
          lines(
            { type: "start" },
            { type: "start-step", request: {}, warnings: [] },
            { type: "reasoning-start", id: "reasoning-0" },
            { type: "reasoning-delta", id: "reasoning-0", text: "Think" },
            { type: "text-start", id: "txt-0" },
            { type: "reasoning-end", id: "reasoning-0" },
            { type: "text-delta", id: "txt-0", text: "hello" },
            { type: "text-end", id: "txt-0" },
            { type: "finish-step", finishReason: "stop", usage },
            { type: "finish", finishReason: "stop", totalUsage: usage },
            { type: "provider-metadata", providerMetadata: { deepseek: {} } },
          ),
        ),
      ),
    )
    expect(response.text).toBe("hello")
    expect(response.reasoning).toBe("Think")
    expect(response.usage).toMatchObject({
      inputTokens: 7640,
      nonCachedInputTokens: 88,
      cacheReadInputTokens: 7552,
      outputTokens: 10,
      reasoningTokens: 8,
      totalTokens: 7650,
    })
    expect(response.events.filter(LLMEvent.is.finish)).toHaveLength(1)
  }),
)

it.effect("Command Code assembles streamed tool input", () =>
  Effect.gen(function* () {
    const response = yield* LLMClient.generate(
      ai.request({ model: commandcode.model("deepseek/deepseek-v4-pro"), prompt: "List /tmp" }),
    ).pipe(
      Effect.provide(
        fixedResponse(
          lines(
            { type: "start" },
            { type: "tool-input-start", id: "call_00", toolName: "list_files", dynamic: false },
            { type: "tool-input-delta", id: "call_00", delta: '{"path"' },
            { type: "tool-input-delta", id: "call_00", delta: ':"/tmp"}' },
            { type: "tool-input-end", id: "call_00" },
            { type: "tool-call", toolCallId: "call_00", toolName: "list_files", input: { path: "/tmp" } },
            { type: "finish-step", finishReason: "tool-calls", usage },
            { type: "finish", finishReason: "tool-calls", totalUsage: usage },
          ),
        ),
      ),
    )
    expect(response.toolCalls).toHaveLength(1)
    expect(response.toolCalls[0]).toMatchObject({ id: "call_00", name: "list_files", input: { path: "/tmp" } })
    expect(response.finishReason).toMatchObject({ normalized: "tool-calls" })
    expect(
      response.events
        .filter((event) => event.type.startsWith("tool-input") || event.type === "tool-call")
        .map((event) => event.type),
    ).toEqual(["tool-input-start", "tool-input-delta", "tool-input-delta", "tool-input-end", "tool-call"])
  }),
)

it.effect("Command Code rejects a truncated stream", () =>
  Effect.gen(function* () {
    const error = yield* LLMClient.generate(
      ai.request({ model: commandcode.model("deepseek/deepseek-v4-pro"), prompt: "Hi" }),
    ).pipe(Effect.provide(fixedResponse(lines({ type: "start" }, { type: "text-start", id: "txt-0" }))), Effect.flip)
    expect(error.reason).toMatchObject({ _tag: "InvalidProviderOutput", classification: "incomplete-stream" })
    expect(error.isRetryable).toBe(true)
  }),
)

it.effect("Command Code surfaces a mid-stream error event", () =>
  Effect.gen(function* () {
    const error = yield* LLMClient.generate(
      ai.request({ model: commandcode.model("claude-fable-5-2"), prompt: "Hi" }),
    ).pipe(
      Effect.provide(
        fixedResponse(
          lines({ type: "start" }, { type: "error", error: { message: "MODEL_NOT_IN_PLAN", statusCode: 403 } }),
        ),
      ),
      Effect.flip,
    )
    expect(error.reason._tag).toBe("InvalidProviderOutput")
    expect(error.message).toContain("MODEL_NOT_IN_PLAN")
  }),
)

it.effect("Command Code ignores unknown events", () =>
  Effect.gen(function* () {
    const response = yield* LLMClient.generate(
      ai.request({ model: commandcode.model("deepseek/deepseek-v4-pro"), prompt: "Hi" }),
    ).pipe(
      Effect.provide(
        fixedResponse(
          lines(
            { type: "start" },
            { type: "something-new", detail: 1 },
            { type: "text-delta", id: "txt-0", text: "OK" },
            { type: "finish", finishReason: "stop", totalUsage: usage },
          ),
        ),
      ),
    )
    expect(response.text).toBe("OK")
  }),
)
