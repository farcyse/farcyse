import path from "node:path"
import { randomUUID } from "node:crypto"
import { Global } from "@opencode/util/global"
import { Clock, Duration, Effect, FileSystem, Option, Schema } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import semver from "semver"
import { privatePackageName } from "./private-package"

const registryURL = `https://registry.npmjs.org/${privatePackageName}/latest`
const cacheTTL = Duration.toMillis("4 hours")
const decodeRelease = HttpClientResponse.schemaBodyJson(Schema.Struct({ version: Schema.String }))
const decodeCache = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String, checkedAt: Schema.Number })),
)

export type NpmUpdateCheck = {
  readonly type: "npm"
  readonly installedVersion: string
  readonly latestVersion: string | undefined
  readonly updateAvailable: boolean
}

export const makeNpmUpdateCheck = Effect.fnUntraced(function* (installedVersion: string) {
  const fs = yield* FileSystem.FileSystem
  const global = yield* Global.Service
  const http = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
  const cacheFile = path.join(global.cache, "npm-update.json")
  const installed = semver.valid(installedVersion)

  const latestVersion = yield* Effect.gen(function* () {
    const cached = yield* fs.readFileString(cacheFile).pipe(
      Effect.map((text) => Option.getOrUndefined(decodeCache(text))),
      Effect.orElseSucceed(() => undefined),
    )
    const now = yield* Clock.currentTimeMillis
    if (cached && now >= cached.checkedAt && now - cached.checkedAt < cacheTTL && semver.valid(cached.version))
      return cached.version

    const release = yield* http.get(registryURL).pipe(
      Effect.flatMap(decodeRelease),
      Effect.timeout("3 seconds"),
      Effect.orElseSucceed(() => undefined),
    )
    if (!release || !semver.valid(release.version)) return

    const temporary = `${cacheFile}.${randomUUID()}.tmp`
    const checkedAt = yield* Clock.currentTimeMillis
    yield* fs
      .writeFileString(temporary, JSON.stringify({ version: release.version, checkedAt }))
      .pipe(
        Effect.andThen(fs.rename(temporary, cacheFile)),
        Effect.ensuring(fs.remove(temporary).pipe(Effect.ignore)),
        Effect.ignore,
      )
    return release.version
  }).pipe(Effect.cachedWithTTL("10 minutes"))

  return latestVersion.pipe(
    Effect.map(
      (latestVersion): NpmUpdateCheck => ({
        type: "npm",
        installedVersion,
        latestVersion,
        updateAvailable: installed !== null && latestVersion !== undefined && semver.gt(latestVersion, installed),
      }),
    ),
  )
})
