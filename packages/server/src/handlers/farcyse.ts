import { mkdir, realpath, stat } from "node:fs/promises"
import path from "node:path"
import { App } from "@opencode/core/app"
import { runDoctor, summarizeDoctor } from "@opencode/core/farcyse/doctor"
import { detectLightpanda, installLightpanda } from "@opencode/core/farcyse/lightpanda"
import { makeNpmUpdateCheck } from "@opencode/core/farcyse/npm-update"
import { loadSetupState, saveSetup, SetupError } from "@opencode/core/farcyse/setup"
import { initializeProject } from "@opencode/core/farcyse/workspace"
import { ConflictError, ForbiddenError, InvalidRequestError, UnknownError } from "@opencode/protocol/errors"
import { Global } from "@opencode/util/global"
import { isRecord } from "@opencode/util/record"
import { Effect, Semaphore } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"

export const FarCyseHandler = HttpApiBuilder.group(Api, "server.farcyse", (handlers) =>
  Effect.gen(function* () {
    const app = yield* App.Service
    const global = yield* Global.Service
    const checkUpdate = yield* makeNpmUpdateCheck(app.version)
    const installs = yield* Semaphore.make(1)

    return handlers
      .handle(
        "farcyse.workspace.mkdir",
        Effect.fn(function* (ctx) {
          const { name, parentDir } = ctx.payload
          const baseName = name.split(".", 1)[0].trimEnd()
          if (
            !name ||
            name !== name.trim() ||
            name.endsWith(".") ||
            Buffer.byteLength(name) > 255 ||
            /[\p{Cc}\p{Cs}<>:"/\\|?*]/u.test(name) ||
            /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])$/iu.test(baseName)
          )
            return yield* new InvalidRequestError({ field: "name", message: "Provide a single valid folder name." })

          const parent = yield* existingDirectory(parentDir, "parentDir")
          const directory = path.join(parent, name)
          yield* Effect.tryPromise({
            try: () => mkdir(directory),
            catch: (error) =>
              errorCode(error) === "EEXIST"
                ? new ConflictError({ resource: "folder", message: "A file or folder with that name already exists." })
                : workspaceError(error, "Could not create the folder."),
          })
          return { directory }
        }),
      )
      .handle(
        "farcyse.setup.get",
        Effect.fn(function* (ctx) {
          const directory = yield* existingDirectory(ctx.query.directory, "directory")
          return yield* workspaceOperation(() => loadSetupState(directory), "Could not read the workspace setup.")
        }),
      )
      .handle(
        "farcyse.init",
        Effect.fn(function* (ctx) {
          const directory = yield* existingDirectory(ctx.payload.directory, "directory")
          return yield* workspaceOperation(
            () => initializeProject(directory, false),
            "Could not initialize the workspace.",
          )
        }),
      )
      .handle(
        "farcyse.setup.save",
        Effect.fn(function* (ctx) {
          const directory = yield* existingDirectory(ctx.payload.directory, "directory")
          return yield* workspaceOperation(async () => {
            await saveSetup(directory, path.join(global.config, "setup-secrets"), ctx.payload.form)
            return loadSetupState(directory)
          }, "Could not save the workspace setup.")
        }),
      )
      .handle("farcyse.lightpanda.detect", () =>
        Effect.tryPromise({
          try: () => detectLightpanda(),
          catch: () => new UnknownError({ message: "Could not detect Lightpanda." }),
        }),
      )
      .handle(
        "farcyse.lightpanda.install",
        Effect.fn(function* (ctx) {
          const { runtime } = ctx.payload
          const supported =
            runtime === "docker" ||
            (runtime === "wsl"
              ? process.platform === "win32"
              : process.platform === "linux" || process.platform === "darwin")
          if (!supported)
            return yield* new InvalidRequestError({
              field: "runtime",
              message: "The selected runtime is not supported on this host.",
            })
          return yield* installs.withPermits(1)(
            workspaceOperation(
              () => installLightpanda(runtime),
              "Could not install Lightpanda for the selected runtime.",
            ),
          )
        }),
      )
      .handle(
        "farcyse.doctor",
        Effect.fn(function* (ctx) {
          const directory = yield* existingDirectory(ctx.payload.directory, "directory")
          const checks = yield* workspaceOperation(() => runDoctor(directory), "Could not run workspace diagnostics.")
          return { checks, summary: summarizeDoctor(checks) }
        }),
      )
      .handle("farcyse.update", () => checkUpdate)
  }),
)

const existingDirectory = Effect.fnUntraced(function* (directory: string, field: "directory" | "parentDir") {
  const windowsPath = process.platform === "win32" ? directory.replaceAll("/", "\\") : undefined
  if (
    !path.isAbsolute(directory) ||
    directory.split(/[\\/]/u).includes("..") ||
    (windowsPath && (path.parse(windowsPath).root === "\\" || /^\\\\[?.]\\/u.test(windowsPath)))
  )
    return yield* new InvalidRequestError({
      field,
      message: "Provide an absolute directory without traversal segments.",
    })

  const canonical = yield* Effect.tryPromise({
    try: async () => {
      const resolved = await realpath(directory)
      return (await stat(resolved)).isDirectory() ? resolved : undefined
    },
    catch: (error) => {
      const code = errorCode(error)
      if (code === "EACCES" || code === "EPERM") return new ForbiddenError({ message: "Cannot access the directory." })
      return new InvalidRequestError({ field, message: "Provide an existing directory on the server host." })
    },
  })
  if (!canonical)
    return yield* new InvalidRequestError({ field, message: "Provide an existing directory on the server host." })
  return canonical
})

function workspaceOperation<A>(run: () => Promise<A>, message: string) {
  return Effect.tryPromise({ try: run, catch: (error) => workspaceError(error, message) })
}

function workspaceError(error: unknown, message: string) {
  if (error instanceof SetupError) return new InvalidRequestError({ message: error.message })
  const code = errorCode(error)
  if (code === "EACCES" || code === "EPERM") return new ForbiddenError({ message })
  return new UnknownError({ message })
}

function errorCode(error: unknown) {
  return isRecord(error) ? error.code : undefined
}
