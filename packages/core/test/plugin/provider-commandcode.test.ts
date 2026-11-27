import { afterAll, describe, expect } from "bun:test"
import { Effect } from "effect"
import { rm } from "node:fs/promises"
import path from "node:path"
import { Credential } from "@opencode/core/credential"
import { Integration } from "@opencode/core/integration"
import { Plugin } from "@opencode/core/plugin"
import { PluginHost } from "@opencode/core/plugin/host"
import { CommandCodePlugin } from "@opencode/core/plugin/provider/commandcode"
import { Global } from "@opencode/util/global"
import { tmpdir } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"
import { makePluginTestLayer } from "./fixture"

const temp = await tmpdir()
afterAll(() => temp[Symbol.asyncDispose]())
const home = path.join(temp.path, "home")
const level = (name: string) => path.join(temp.path, name)
const it = testEffect(
  makePluginTestLayer(undefined, undefined, [
    Global.node.replace(
      Global.layerWith({
        home,
        config: level("config"),
        data: level("data"),
        cache: level("cache"),
        state: level("state"),
        tmp: level("tmp"),
        bin: level("bin"),
        log: level("log"),
        repos: level("repos"),
      }),
    ),
  ]),
)

const integrationID = Integration.ID.make("commandcode")
const methodID = Integration.MethodID.make("commandcode-cli")
const authFile = path.join(home, ".commandcode", "auth.json")

const addPlugin = Effect.fn(function* () {
  const plugin = yield* Plugin.Service
  const host = yield* PluginHost.make(plugin, "test")
  yield* CommandCodePlugin.effect(host)
})

const writeAuth = (value: unknown) =>
  Effect.promise(async () => {
    await rm(authFile, { force: true })
    await Bun.write(authFile, JSON.stringify(value))
  })

describe("CommandCodePlugin", () => {
  it.effect("imports the CLI login as a key credential", () =>
    Effect.gen(function* () {
      yield* writeAuth({
        apiKey: "  cmd-secret  ",
        userId: "user-1",
        userName: "Someone",
        keyName: "laptop",
        authenticatedAt: "2026-01-01T00:00:00.000Z",
      })

      yield* addPlugin()
      const integrations = yield* Integration.Service
      expect(
        (yield* integrations.get(integrationID))?.methods.find((method) => method.type === "external"),
      ).toMatchObject({ id: methodID, label: "Import from CommandCode CLI (~/.commandcode/auth.json)" })

      yield* integrations.connection.external({ integrationID, methodID })
      expect((yield* (yield* Credential.Service).list(integrationID)).map((credential) => credential.value)).toEqual([
        Credential.Key.make({
          type: "key",
          key: "cmd-secret",
          metadata: { userId: "user-1", userName: "Someone", keyName: "laptop" },
        }),
      ])
    }),
  )

  it.effect("names the missing file and the command that creates it", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => rm(authFile, { force: true }))
      yield* addPlugin()
      const error = yield* (yield* Integration.Service).connection
        .external({ integrationID, methodID })
        .pipe(Effect.flip)
      expect(error).toBeInstanceOf(Integration.AuthorizationError)
      expect(error.message).toContain("commandcode login")
      expect((yield* (yield* Credential.Service).list(integrationID)).length).toBe(0)
    }),
  )

  it.effect("refuses an auth file without a key", () =>
    Effect.gen(function* () {
      yield* writeAuth({ userId: "user-1" })
      yield* addPlugin()
      const error = yield* (yield* Integration.Service).connection
        .external({ integrationID, methodID })
        .pipe(Effect.flip)
      expect(error.message).toContain("No apiKey found")
    }),
  )
})
