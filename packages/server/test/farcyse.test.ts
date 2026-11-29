import { expect } from "bun:test"
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { CodeModeApi } from "@opencode/core/codemode/api"
import { FARCYSE_API_PATH } from "@opencode/protocol/groups/farcyse"
import { FarCyse } from "@opencode/schema/farcyse"
import { Global } from "@opencode/util/global"
import { Context, Effect, Schema } from "effect"
import { tmpdirScoped } from "../../core/test/fixture/tmpdir"
import { it } from "../../core/test/lib/effect"
import { serveRoutes } from "./fixture/routes"

const start = Effect.fnUntraced(function* () {
  const { path: root } = yield* tmpdirScoped("farcyse-http-test-")
  const directory = path.join(root, "workspace")
  yield* Effect.promise(() => mkdir(directory))
  const config = path.join(root, "config")
  const cache = path.join(root, "cache")
  const data = path.join(root, "data")
  const state = path.join(root, "state")
  const registryRequests: string[] = []
  const server = yield* serveRoutes(
    {
      password: "secret",
      app: { version: "2.7.0" },
      database: { path: ":memory:" },
      config: { directory: config, project: false },
      fs: { filewatcher: false },
      models: { fetch: false },
      fetch: async (input) => {
        const url = input instanceof Request ? input.url : String(input)
        registryRequests.push(url)
        return url === "https://registry.npmjs.org/@farcyse/cli/latest"
          ? Response.json({ version: "2.8.0" })
          : Response.error()
      },
    },
    [
      Global.node.replace(
        Global.layerWith({
          home: root,
          config,
          cache,
          data,
          state,
          bin: path.join(cache, "bin"),
          log: path.join(data, "log"),
          repos: path.join(data, "repos"),
          tmp: path.join(root, "tmp"),
        }),
      ),
    ],
  )
  const url = (route: string) => `http://farcyse.local${FARCYSE_API_PATH}${route}`
  const request = (route: string, body?: object, authenticated = true) =>
    Effect.promise(() =>
      server.fetch(url(route), {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(authenticated ? { authorization: `Basic ${btoa("opencode:secret")}` } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    )
  return { config, directory, registryRequests, request, context: server.context, url }
})

it.live("creates one child and rejects invalid names, missing parents and duplicate paths", () =>
  Effect.gen(function* () {
    const { directory, request } = yield* start()
    const route = "/workspace/mkdir"
    const invalidNames = [
      "",
      ".",
      "..",
      "../outside",
      "nested/folder",
      "nested\\folder",
      "name:stream",
      "nul.txt",
      "nul .txt",
      "x.",
      "x ",
      "x\0y",
    ]
    for (const name of invalidNames) {
      const response = yield* request(route, { parentDir: directory, name })
      expect(response.status).toBe(400)
      expect(yield* Effect.promise(() => response.json())).toMatchObject({ field: "name" })
    }
    const file = path.join(directory, "file.txt")
    yield* Effect.promise(() => writeFile(file, "existing"))
    for (const parentDir of ["relative", `${directory}${path.sep}..`, path.join(directory, "absent"), file]) {
      const response = yield* request(route, { parentDir, name: "child" })
      expect(response.status).toBe(400)
      expect(yield* Effect.promise(() => response.json())).toMatchObject({ field: "parentDir" })
    }
    expect(yield* Effect.promise(() => readdir(directory))).toEqual(["file.txt"])

    const input = { parentDir: directory, name: "Proyek baru" }
    const created = yield* request(route, input)
    expect(created.status).toBe(200)
    const target = path.join(directory, input.name)
    expect(yield* Effect.promise(() => created.json())).toEqual({ directory: target })
    expect(yield* Effect.promise(() => readdir(target))).toEqual([])
    expect((yield* request(route, input)).status).toBe(409)
    expect((yield* request(route, { parentDir: directory, name: "file.txt" })).status).toBe(409)
  }),
)

it.live("initializes a workspace and saves setup without exposing the Playwright token", () =>
  Effect.gen(function* () {
    const { config, directory, request } = yield* start()
    const query = `/setup?${new URLSearchParams({ directory })}`
    const blank = { url: "", flagFormat: "", skill: "", lightpanda: "skip" }
    const before = yield* request(query)
    expect(before.status).toBe(200)
    expect(yield* Effect.promise(() => before.json())).toEqual({ exists: false, form: blank })

    const init = yield* request("/init", { directory })
    expect(init.status).toBe(200)
    expect(yield* Effect.promise(() => init.json())).toEqual({ written: ["farcyse.json"], skipped: [] })
    expect(yield* Effect.promise(() => readdir(path.join(directory, "scripts")))).toEqual([])

    const form = {
      url: "https://contest.example",
      flagFormat: "CTF{...}",
      skill: "Keep notes concise",
      lightpanda: "docker",
    }
    const token = "sample-extension-token"
    const saved = yield* request("/setup", { directory, form: { ...form, token } })
    expect(saved.status).toBe(200)
    expect(yield* Effect.promise(() => saved.json())).toEqual({ exists: true, form })
    const read = yield* request(query)
    expect(yield* Effect.promise(() => read.json())).toEqual({ exists: true, form })
    const file = path.join(directory, "farcyse.json")
    const savedConfig = yield* Effect.promise(() => readFile(file, "utf8"))
    expect(savedConfig).not.toContain(token)
    expect(JSON.parse(savedConfig)).toMatchObject({
      mcp: { servers: { playwright_setup: { disabled: true }, lightpanda: { type: "local" } } },
      platform: { base_url: form.url },
    })
    const secrets = path.join(config, "setup-secrets")
    const [secret] = yield* Effect.promise(() => readdir(secrets))
    expect(yield* Effect.promise(() => readFile(path.join(secrets, secret!), "utf8"))).toBe(token + "\n")

    const repeat = yield* request("/init", { directory })
    expect(yield* Effect.promise(() => repeat.json())).toEqual({ written: [], skipped: ["farcyse.json"] })
    expect(yield* Effect.promise(() => readFile(file, "utf8"))).toBe(savedConfig)
  }),
)

it.live("requires authentication, checks npm once, and excludes host routes from Code Mode", () =>
  Effect.gen(function* () {
    const { context, directory, registryRequests, request, url } = yield* start()
    const endpoints: [string, object?][] = [
      ["/workspace/mkdir", { parentDir: directory, name: "child" }],
      [`/setup?${new URLSearchParams({ directory })}`],
      ["/init", { directory }],
      ["/setup", { directory, form: { url: "", lightpanda: "skip", skill: "", flagFormat: "" } }],
      ["/lightpanda"],
      ["/lightpanda/install", { runtime: "docker" }],
      ["/doctor", { directory }],
      ["/update"],
    ]
    for (const [route, payload] of endpoints) expect((yield* request(route, payload, false)).status).toBe(401)
    expect(yield* Effect.promise(() => readdir(directory))).toEqual([])

    const internal = yield* Context.get(context, CodeModeApi.Service).fetch(new Request(url("/update")))
    expect(internal.status).toBe(403)
    expect(registryRequests).toEqual([])

    for (let call = 0; call < 2; call++) {
      const update = yield* request("/update")
      expect(update.status).toBe(200)
      expect(yield* Effect.promise(() => update.json())).toEqual({
        type: "npm",
        installedVersion: "2.7.0",
        latestVersion: "2.8.0",
        updateAvailable: true,
      })
    }
    expect(registryRequests).toEqual(["https://registry.npmjs.org/@farcyse/cli/latest"])

    const invalid = yield* request("/lightpanda/install", { runtime: process.platform === "win32" ? "native" : "wsl" })
    expect(invalid.status).toBe(400)
    expect(yield* Effect.promise(() => invalid.json())).toMatchObject({ field: "runtime" })
    expect((yield* request("/doctor", { directory: path.join(directory, "absent") })).status).toBe(400)
  }),
)

it.live(
  "returns structured browser and workspace diagnostics and saves the Doctor report",
  () =>
    Effect.gen(function* () {
      const { directory, request } = yield* start()
      const browser = yield* request("/lightpanda")
      expect(browser.status).toBe(200)
      const status = Schema.decodeUnknownSync(FarCyse.LightpandaStatus)(yield* Effect.promise(() => browser.json()))
      expect(status.installed).toBe(status.state === "already_installed")

      const doctor = yield* request("/doctor", { directory })
      expect(doctor.status).toBe(200)
      const result = Schema.decodeUnknownSync(FarCyse.DoctorResult)(yield* Effect.promise(() => doctor.json()))
      expect(result.checks.map((check) => check.name)).toContain("playwright-mcp-mode")
      expect(result.summary.map((item) => item.label)).toContain("Lightpanda")
      const report = yield* Effect.promise(() =>
        readFile(path.join(directory, ".farcyse", "doctor-report.json"), "utf8"),
      )
      expect(JSON.parse(report)).toMatchObject({ checks: result.checks, total: result.checks.length })
    }),
  60_000,
)
