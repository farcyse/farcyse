import { Effect, Option, Schema } from "effect"
import path from "node:path"
import { define } from "@opencode/plugin/effect/plugin"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { Credential } from "../../credential.js"
import { Integration } from "../../integration.js"
import { Model } from "../../model.js"
import { Provider } from "../../provider.js"

const integrationID = Integration.ID.make("commandcode")
const methodID = Integration.MethodID.make("commandcode-cli")
const providerID = Provider.ID.make("commandcode")
const PACKAGE = "@opencode/ai/providers/commandcode"

// The Command Code CLI keeps its login in `~/.commandcode/auth.json`; the shape is its `storeCommandAuthCredentials`.
const Auth = Schema.Struct({
  apiKey: Schema.String,
  userId: Schema.optional(Schema.String),
  userName: Schema.optional(Schema.String),
  keyName: Schema.optional(Schema.String),
  authenticatedAt: Schema.optional(Schema.String),
})

// Plans that Command Code serves through the CLI route. models.dev names them through the official provider API
// (`/provider/v1`), which Go plans reject, so the catalog is rewritten onto the CLI protocol instead.
const MODELS = [
  "deepseek/deepseek-v4-pro",
  "deepseek/deepseek-v4-flash",
  "moonshotai/Kimi-K3.1-Pro",
  "moonshotai/Kimi-K2.7-Code",
  "moonshotai/Kimi-K2.7-Code-Highspeed",
  "moonshotai/Kimi-K2.6",
  "moonshotai/Kimi-K2.5",
  "zai-org/GLM-5.2",
  "zai-org/GLM-5.2-Fast",
  "zai-org/GLM-5.1",
  "zai-org/GLM-5",
  "MiniMaxAI/MiniMax-M3",
  "MiniMaxAI/MiniMax-M2.7",
  "MiniMaxAI/MiniMax-M2.5",
  "xiaomi/mimo-v2.5-pro",
  "xiaomi/mimo-v2.5",
  "Qwen/Qwen3.6-Max-Preview",
  "Qwen/Qwen3.6-Plus",
  "Qwen/Qwen3.7-Max",
  "Qwen/Qwen3.7-Plus",
  "stepfun/Step-3.7-Flash",
  "stepfun/Step-3.5-Flash",
  "nvidia/nemotron-3-ultra-550b-a55b",
  "google/gemini-4-carbon",
  "claude-fable-5-2",
]

export const CommandCodePlugin = define({
  id: "opencode.provider.commandcode",
  effect: Effect.fn(function* (ctx) {
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    // Like 9router and the CLI itself: the home file first, then the Windows roaming profile.
    const files = [path.join(global.home, ".commandcode", "auth.json")]
    if (process.platform === "win32") {
      files.push(
        path.join(process.env.APPDATA ?? path.join(global.home, "AppData", "Roaming"), "commandcode", "auth.json"),
      )
    }
    const credential = Effect.gen(function* () {
      const content = yield* Effect.forEach(files, (file) =>
        fs.readFileStringSafe(file).pipe(Effect.orElseSucceed(() => undefined)),
      ).pipe(Effect.map((contents) => contents.find((content) => content !== undefined)))
      if (content === undefined)
        return yield* Effect.fail(
          new Error(
            `Command Code auth file not found. Checked:\n${files.join("\n")}\n\nRun 'commandcode login' in your terminal first.`,
          ),
        )
      const auth = Schema.decodeUnknownOption(Schema.fromJsonString(Auth))(content)
      if (Option.isNone(auth) || auth.value.apiKey.trim() === "")
        return yield* Effect.fail(
          new Error("No apiKey found in ~/.commandcode/auth.json. Please run 'commandcode login'."),
        )
      const metadata = Object.fromEntries(
        Object.entries({
          userId: auth.value.userId,
          userName: auth.value.userName,
          keyName: auth.value.keyName,
        }).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== ""),
      )
      return Credential.Key.make({
        type: "key",
        key: auth.value.apiKey.trim(),
        ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
      })
    })

    yield* ctx.integration.transform((editor) => {
      editor.method.update({
        integrationID,
        method: {
          id: methodID,
          type: "external",
          // The TUI lists methods by label alone, so the row also names the file 9router's card points at.
          label: "Import from CommandCode CLI (~/.commandcode/auth.json)",
        },
        credential,
      })
      editor.method.update({
        integrationID,
        method: { type: "env", names: ["CMD_API_KEY", "COMMAND_CODE_API_KEY"] },
      })
    })

    yield* ctx.provider.transform((evt) => {
      const item = evt.get("commandcode")
      if (!item) return
      evt.update("commandcode", (provider) => {
        provider.package = PACKAGE
        // models.dev derives this from the official API; the CLI route carries its own base URL.
        if (provider.settings) delete provider.settings.baseURL
      })
      for (const id of item.models.keys()) {
        evt.models.update("commandcode", id, (model) => {
          model.package = undefined
          // `reasoningField` and `maxTokensField` describe the official API's wire format.
          model.compatibility = undefined
          if (model.settings) delete model.settings.baseURL
        })
      }
      const known = new Set(item.models.keys())
      const extra = MODELS.filter((id) => !known.has(id)).map((id) => Model.Info.default(providerID, Model.ID.make(id)))
      if (extra.length > 0) evt.models.set("commandcode", [...item.models.values(), ...extra])
    })
  }),
})
