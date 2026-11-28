import { NodeFileSystem } from "@effect/platform-node"
import { Global } from "@opencode/util/global"
import { expect } from "bun:test"
import { Deferred, Effect, Fiber, FileSystem } from "effect"
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http"
import { TestClock } from "effect/testing"
import { testEffect } from "../../../core/test/lib/effect"
import { makeNpmUpdateCheck } from "./npm-update"

const it = testEffect(NodeFileSystem.layer)

const withRegistry = Effect.fnUntraced(function* (client: HttpClient.HttpClient) {
  const fs = yield* FileSystem.FileSystem
  const cache = yield* fs.makeTempDirectoryScoped()
  return (installedVersion: string) =>
    makeNpmUpdateCheck(installedVersion).pipe(
      Effect.provideService(Global.Service, Global.make({ cache })),
      Effect.provideService(HttpClient.HttpClient, client),
    )
})

it.effect(
  "only reports a newer npm release according to semver",
  Effect.gen(function* () {
    const requests: string[] = []
    const checker = yield* withRegistry(
      HttpClient.make((request) =>
        Effect.sync(() => {
          requests.push(request.url)
          return HttpClientResponse.fromWeb(request, Response.json({ version: "2.6.10" }))
        }),
      ),
    )
    const same = yield* checker("2.6.10")
    const olderInstalled = yield* checker("2.6.2")
    const newerInstalled = yield* checker("2.6.11")
    const prerelease = yield* checker("2.6.10-beta.2")
    const sameWithBuildMetadata = yield* checker("2.6.10+local")
    expect(yield* same).toEqual({
      type: "npm",
      installedVersion: "2.6.10",
      latestVersion: "2.6.10",
      updateAvailable: false,
    })
    expect((yield* olderInstalled).updateAvailable).toBe(true)
    expect((yield* newerInstalled).updateAvailable).toBe(false)
    expect((yield* prerelease).updateAvailable).toBe(true)
    expect((yield* sameWithBuildMetadata).updateAvailable).toBe(false)
    expect(requests).toEqual(["https://registry.npmjs.org/@farcyse/cli/latest"])
  }),
)

it.effect(
  "reuses the cached release across updater instances for four hours",
  Effect.gen(function* () {
    let requests = 0
    const checker = yield* withRegistry(
      HttpClient.make((request) =>
        Effect.sync(() => {
          requests++
          return HttpClientResponse.fromWeb(request, Response.json({ version: `2.6.${requests + 2}` }))
        }),
      ),
    )
    const first = yield* checker("2.6.2")
    expect((yield* first).latestVersion).toBe("2.6.3")

    yield* TestClock.adjust("3 hours")
    const second = yield* checker("2.6.2")
    expect((yield* second).latestVersion).toBe("2.6.3")
    expect(requests).toBe(1)

    yield* TestClock.adjust("1 hour")
    expect((yield* second).latestVersion).toBe("2.6.4")
    expect(requests).toBe(2)
  }),
)

it.effect(
  "fails silently offline and retries after the in-process cache expires",
  Effect.gen(function* () {
    let requests = 0
    const checker = yield* withRegistry(
      HttpClient.make((request) =>
        Effect.suspend(() => {
          requests++
          return requests === 1
            ? Effect.fail(
                new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({ request, cause: new Error("offline") }),
                }),
              )
            : Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ version: "2.6.3" })))
        }),
      ),
    )
    const check = yield* checker("2.6.2")
    expect(yield* check).toEqual({
      type: "npm",
      installedVersion: "2.6.2",
      latestVersion: undefined,
      updateAvailable: false,
    })
    expect((yield* check).latestVersion).toBeUndefined()
    expect(requests).toBe(1)
    yield* TestClock.adjust("10 minutes")
    expect((yield* check).updateAvailable).toBe(true)
    expect(requests).toBe(2)
  }),
)

it.effect(
  "fails silently when the npm request exceeds three seconds",
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>()
    const checker = yield* withRegistry(
      HttpClient.make(() => Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never))),
    )
    const check = yield* checker("2.6.2")
    const fiber = yield* Effect.forkChild(check, { startImmediately: true })
    yield* Deferred.await(started)
    yield* TestClock.adjust("2999 millis")
    expect(fiber.pollUnsafe()).toBeUndefined()
    yield* TestClock.adjust("1 millis")
    const result = yield* Fiber.join(fiber)
    expect(result.latestVersion).toBeUndefined()
    expect(result.updateAvailable).toBe(false)
  }),
)
