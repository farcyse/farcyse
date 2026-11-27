import { Effect, Schema } from "effect"
import { Route } from "../route/client.js"
import { Endpoint } from "../route/endpoint.js"
import { Framing } from "../route/framing.js"
import { Protocol } from "../route/protocol.js"
import { LLMEvent, Usage, type FinishReasonDetails, type LLMRequest } from "../schema/index.js"
import { JsonObject, ProviderShared } from "./shared.js"
import { Lifecycle } from "./utils/lifecycle.js"
import { ToolStream } from "./utils/tool-stream.js"

const ADAPTER = "commandcode"
export const DEFAULT_BASE_URL = "https://api.commandcode.ai"
export const PATH = "/alpha/generate"
/** The endpoint's own ceiling; the catalog advertises more for some models, but the CLI API validates against this. */
const MAX_OUTPUT_TOKENS = 200_000

export type ProviderOptionsInput = {
  /** Command Code forwards this straight to the upstream model. */
  readonly reasoningEffort?: string
}

// The CLI sends a fixed environment snapshot with every request; the server validates every key is present but does
// not read the values, so a minimal snapshot is enough.
const Config = Schema.Struct({
  workingDir: Schema.String,
  date: Schema.String,
  environment: Schema.String,
  structure: Schema.Array(Schema.String),
  isGitRepo: Schema.Boolean,
  currentBranch: Schema.String,
  mainBranch: Schema.String,
  gitStatus: Schema.String,
  recentCommits: Schema.Array(Schema.String),
})

const SystemPart = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String,
  cache_control: Schema.optional(Schema.Struct({ type: Schema.Literal("ephemeral") })),
})

const ToolCall = Schema.Struct({
  type: Schema.Literal("tool-call"),
  toolCallId: Schema.String,
  toolName: Schema.String,
  input: Schema.Unknown,
})

const ReasoningPart = Schema.Struct({ type: Schema.Literal("reasoning"), text: Schema.String })
const TextPart = Schema.Struct({ type: Schema.Literal("text"), text: Schema.String })
const ImagePart = Schema.Struct({
  type: Schema.Literal("image"),
  image: Schema.String,
  mimeType: Schema.String,
})
const ToolResult = Schema.Struct({
  type: Schema.Literal("tool-result"),
  toolCallId: Schema.String,
  toolName: Schema.String,
  output: Schema.Struct({
    type: Schema.Literals(["text", "error-text"]),
    value: Schema.String,
  }),
})

const AssistantWireMessage = Schema.Struct({
  role: Schema.Literal("assistant"),
  content: Schema.Array(Schema.Union([TextPart, ReasoningPart, ToolCall])),
})
const ToolWireMessage = Schema.Struct({ role: Schema.Literal("tool"), content: Schema.Array(ToolResult) })
const UserWireMessage = Schema.Struct({
  role: Schema.Literal("user"),
  content: Schema.Array(Schema.Union([TextPart, ImagePart])),
})
const WireMessage = Schema.Union([AssistantWireMessage, ToolWireMessage, UserWireMessage])

const WireTool = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  input_schema: JsonObject,
})

const Body = Schema.Struct({
  config: Config,
  memory: Schema.Null,
  taste: Schema.Null,
  skills: Schema.Null,
  permissionMode: Schema.Literal("standard"),
  mode: Schema.Literal("agent"),
  threadId: Schema.optional(Schema.String),
  params: Schema.Struct({
    model: Schema.String,
    messages: Schema.Array(WireMessage),
    tools: Schema.optional(Schema.Array(WireTool)),
    system: Schema.optional(Schema.Array(SystemPart)),
    max_tokens: Schema.optional(Schema.Number),
    stream: Schema.Literal(true),
    temperature: Schema.optional(Schema.Number),
    reasoning_effort: Schema.optional(Schema.String),
  }),
})

const NativeUsage = Schema.Struct({
  inputTokens: Schema.optional(Schema.Number),
  outputTokens: Schema.optional(Schema.Number),
  totalTokens: Schema.optional(Schema.Number),
  inputTokenDetails: Schema.optional(
    Schema.Struct({
      noCacheTokens: Schema.optional(Schema.Number),
      cacheReadTokens: Schema.optional(Schema.Number),
    }),
  ),
  outputTokenDetails: Schema.optional(Schema.Struct({ reasoningTokens: Schema.optional(Schema.Number) })),
})

// One NDJSON event. Every field but `type` is optional so a new event or new detail never fails the stream.
const Event = Schema.Struct({
  type: Schema.String,
  id: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  toolCallId: Schema.optional(Schema.String),
  delta: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  input: Schema.optional(Schema.Unknown),
  finishReason: Schema.optional(Schema.String),
  rawFinishReason: Schema.optional(Schema.String),
  usage: Schema.optional(NativeUsage),
  totalUsage: Schema.optional(NativeUsage),
  error: Schema.optional(Schema.Unknown),
})
type Event = typeof Event.Type

type State = {
  readonly lifecycle: Lifecycle.State
  readonly tools: ToolStream.State<string>
  readonly finished: boolean
}

const fromRequest = Effect.fn("CommandCode.fromRequest")(function* (request: LLMRequest) {
  const options = yield* ProviderShared.validateWith(
    Schema.decodeUnknownEffect(Schema.Struct({ reasoningEffort: Schema.optional(Schema.String) })),
  )(request.providerOptions ?? {})
  const definitions = ProviderShared.flattenTools(request.tools)
  const messages: (typeof WireMessage.Type)[] = []
  // Tool results carry the tool name rather than a lookup, so remember it from the assistant call.
  const names = new Map<string, string>()

  for (const message of request.messages) {
    if (message.role === "system") {
      messages.push({
        role: "user",
        content: [{ type: "text", text: (yield* ProviderShared.wrappedSystemUpdate("Command Code", message)).text }],
      })
      continue
    }
    if (message.role === "tool") {
      const content: (typeof ToolResult.Type)[] = []
      for (const part of message.content) {
        if (part.type !== "tool-result")
          return yield* ProviderShared.unsupportedContent("Command Code", "tool", ["tool-result"])
        content.push({
          type: "tool-result",
          toolCallId: part.id,
          toolName: names.get(part.id) ?? part.name,
          output: { type: "text", value: ProviderShared.toolResultText(part) },
        })
      }
      if (content.length > 0) messages.push({ role: "tool", content })
      continue
    }
    if (message.role === "assistant") {
      const content: (typeof AssistantWireMessage.Type)["content"][number][] = []
      for (const part of message.content) {
        if (part.type === "text") {
          content.push({ type: "text", text: part.text })
          continue
        }
        if (part.type === "reasoning") {
          content.push({ type: "reasoning", text: part.text })
          continue
        }
        if (part.type === "tool-call") {
          if (part.providerExecuted) continue
          names.set(part.id, part.name)
          content.push({ type: "tool-call", toolCallId: part.id, toolName: part.name, input: part.input })
          continue
        }
        return yield* ProviderShared.unsupportedContent("Command Code", "assistant", ["text", "reasoning", "tool-call"])
      }
      if (content.length > 0) messages.push({ role: "assistant", content })
      continue
    }
    const content: (typeof UserWireMessage.Type)["content"][number][] = []
    for (const part of message.content) {
      if (part.type === "text") {
        content.push({ type: "text", text: part.text })
        continue
      }
      if (part.type === "media" && part.media.mediaType.startsWith("image/")) {
        content.push({
          type: "image",
          image: (yield* ProviderShared.requireInlineMedia("Command Code", part.media)).dataUrl,
          mimeType: part.media.mediaType,
        })
        continue
      }
      return yield* ProviderShared.unsupportedContent("Command Code", "user", ["text", "media"])
    }
    if (content.length > 0) messages.push({ role: "user", content })
  }

  if (definitions.some((tool) => tool.native !== undefined))
    return yield* ProviderShared.invalidRequest("Command Code does not support provider-defined tools")

  const lastSystem = request.system.length - 1
  return {
    config: {
      workingDir: ".",
      date: new Date().toISOString().slice(0, 10),
      environment: "unknown",
      structure: [],
      isGitRepo: false,
      currentBranch: "",
      mainBranch: "",
      gitStatus: "",
      recentCommits: [],
    },
    memory: null,
    taste: null,
    skills: null,
    permissionMode: "standard" as const,
    mode: "agent" as const,
    // Command Code appends a newline after every system part except the last, matching the CLI's cache layout.
    params: {
      model: request.model.id,
      messages,
      tools:
        definitions.length > 0
          ? definitions.map((tool) => ({
              name: tool.name,
              description: tool.description,
              input_schema: tool.inputSchema,
            }))
          : undefined,
      system: request.system.length
        ? request.system.map((part, index) => ({
            type: "text" as const,
            text: index < lastSystem ? `${part.text}\n` : part.text,
            ...(part.cache ? { cache_control: { type: "ephemeral" as const } } : {}),
          }))
        : undefined,
      // The endpoint rejects anything above 200000 even though the catalog advertises larger output limits.
      max_tokens: request.maxTokens === undefined ? undefined : Math.min(request.maxTokens, MAX_OUTPUT_TOKENS),
      stream: true as const,
      temperature: request.temperature,
      reasoning_effort: options.reasoningEffort,
    },
  }
})

const finishReason = (raw: string | undefined): FinishReasonDetails => {
  const value = (raw ?? "").toLowerCase()
  if (value === "tool-calls" || value === "tool_calls" || value === "tool_use")
    return { normalized: "tool-calls", raw: value }
  if (value === "length" || value === "max_tokens") return { normalized: "length", raw: value }
  if (value === "refusal" || value === "content-filter" || value === "content_filter")
    return { normalized: "content-filter", raw: value }
  if (value === "stop" || value === "end_turn" || value === "") return { normalized: "stop", raw: value }
  return { normalized: "unknown", raw: value }
}

const mapUsage = (usage: typeof NativeUsage.Type) =>
  new Usage({
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    nonCachedInputTokens: usage.inputTokenDetails?.noCacheTokens,
    cacheReadInputTokens: usage.inputTokenDetails?.cacheReadTokens,
    reasoningTokens: usage.outputTokenDetails?.reasoningTokens,
    totalTokens: ProviderShared.totalTokens(usage.inputTokens, usage.outputTokens, usage.totalTokens),
    providerMetadata: { commandcode: usage },
  })

const step = Effect.fnUntraced(function* (state: State, event: Event) {
  const events: LLMEvent[] = []
  switch (event.type) {
    case "text-start":
      return [
        { ...state, lifecycle: Lifecycle.textStart(state.lifecycle, events, event.id ?? "text") },
        events,
      ] as const
    case "text-delta":
      return [
        {
          ...state,
          lifecycle: Lifecycle.textDelta(state.lifecycle, events, event.id ?? "text", event.text ?? event.delta ?? ""),
        },
        events,
      ] as const
    case "text-end":
      return [{ ...state, lifecycle: Lifecycle.textEnd(state.lifecycle, events, event.id ?? "text") }, events] as const
    case "reasoning-start":
      return [
        { ...state, lifecycle: Lifecycle.reasoningStart(state.lifecycle, events, event.id ?? "reasoning") },
        events,
      ] as const
    case "reasoning-delta":
      return [
        {
          ...state,
          lifecycle: Lifecycle.reasoningDelta(
            state.lifecycle,
            events,
            event.id ?? "reasoning",
            event.text ?? event.delta ?? "",
          ),
        },
        events,
      ] as const
    case "reasoning-end":
      return [
        { ...state, lifecycle: Lifecycle.reasoningEnd(state.lifecycle, events, event.id ?? "reasoning") },
        events,
      ] as const
    case "tool-input-start": {
      if (!event.id || !event.toolName || state.tools[event.id]) return [state, events] as const
      const lifecycle = Lifecycle.stepStart(state.lifecycle, events)
      events.push(LLMEvent.toolInputStart({ id: event.id, name: event.toolName }))
      return [
        { ...state, lifecycle, tools: ToolStream.start(state.tools, event.id, { id: event.id, name: event.toolName }) },
        events,
      ] as const
    }
    case "tool-input-delta": {
      if (!event.id) return [state, events] as const
      const result = ToolStream.appendExisting(
        ADAPTER,
        state.tools,
        event.id,
        event.delta ?? event.text ?? "",
        "Command Code tool input arrived without a start",
      )
      if (ToolStream.isError(result)) return yield* result
      return [{ ...state, tools: result.tools }, result.events] as const
    }
    case "tool-input-end": {
      if (!event.id) return [state, events] as const
      const result = yield* ToolStream.finish(ADAPTER, state.tools, event.id)
      return [{ ...state, tools: result.tools }, result.events ?? []] as const
    }
    case "tool-call": {
      const id = event.toolCallId ?? event.id
      if (!id) return [state, events] as const
      const result = yield* ToolStream.finish(
        ADAPTER,
        state.tools,
        id,
        event.input === undefined ? undefined : ProviderShared.encodeJson(event.input),
      )
      return [{ ...state, tools: result.tools }, result.events ?? []] as const
    }
    case "error": {
      const error = event.error
      const message =
        typeof error === "string"
          ? error
          : ProviderShared.isRecord(error) && typeof error.message === "string"
            ? error.message
            : "Command Code stream error"
      return yield* ProviderShared.eventError(ADAPTER, message)
    }
    case "abort":
      return yield* ProviderShared.eventError(ADAPTER, "Command Code aborted the stream")
    case "finish": {
      const pending = yield* ToolStream.finishAll(ADAPTER, state.tools)
      events.push(...pending.events)
      const usage = event.totalUsage ?? event.usage
      const lifecycle = Lifecycle.finish(state.lifecycle, events, {
        reason: finishReason(event.finishReason ?? event.rawFinishReason),
        usage: usage ? mapUsage(usage) : undefined,
      })
      return [{ tools: pending.tools, lifecycle, finished: true }, events] as const
    }
    default:
      return [state, events] as const
  }
})

export const protocol = Protocol.make({
  id: ADAPTER,
  body: { schema: Body, from: fromRequest },
  stream: {
    event: Protocol.jsonEvent(Event),
    initial: (): State => ({ lifecycle: Lifecycle.initial(), tools: ToolStream.empty(), finished: false }),
    step,
    terminal: (event) => event.type === "finish",
  },
})

export const route = Route.make({
  id: ADAPTER,
  provider: "commandcode",
  providerMetadataKey: "commandcode",
  protocol,
  endpoint: Endpoint.path(PATH, { baseURL: DEFAULT_BASE_URL }),
  framing: Framing.lines,
})
export const framing = Framing.lines
export * as CommandCode from "./commandcode.js"
