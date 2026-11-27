export * as KaliTmuxTool from "./kali-tmux.js"

import { execFile } from "node:child_process"
import { realpath } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import { ToolFailure } from "@opencode/ai/effect"
import { define } from "@opencode/plugin/effect/plugin"
import { Effect, Schema } from "effect"
import { Location } from "../../location.js"
import { Permission } from "../../permission.js"
import { artifactDirectory } from "../../plugin/farcyse-output.js"

const docker = promisify(execFile)
const name = "kali_tmux"
const input = Schema.Struct({
  command: Schema.String,
  timeout_sec: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 300 }))),
})

export const Plugin = define({
  id: "farcyse.tool.kali-tmux",
  effect: Effect.fn(function* (ctx) {
    const location = yield* Location.Service
    if (location.workspaceID !== undefined) return
    const permission = yield* Permission.Service
    yield* ctx.tool.transform((editor) =>
      editor.add({
        name,
        input,
        description:
          "Run a bash command in the persistent farcyse-kali tmux session. Artifacts are mounted at /workspace/artifacts and inbox files are read-only at /workspace/inbox; the container also has nmap, ffuf, sqlmap, binwalk, gdb, strace, ltrace, tshark, and pwntools. Timeout defaults to 30 seconds and interrupts the command with Ctrl+C when it expires.",
        options: { codemode: false },
        execute: (args, context) =>
          Effect.gen(function* () {
            yield* permission.assert({
              action: name,
              resources: [args.command],
              save: ["*"],
              ...Permission.invocation(context),
            })
            const content = yield* Effect.tryPromise({
              try: async (signal) => {
                const format =
                  '{{.Id}}\n{{range .Mounts}}{{if eq .Destination "/workspace/artifacts"}}{{.Source}}{{end}}{{end}}'
                const inspected = await docker(
                  "docker",
                  ["inspect", "--type", "container", "--format", format, "farcyse-kali"],
                  { signal, timeout: 5000 },
                )
                const [id, mount] = inspected.stdout.trimEnd().split(/\r?\n/)
                if (!id || !mount) throw new Error("Missing farcyse-kali artifact mount")
                const source =
                  process.platform === "win32"
                    ? mount.replace(/^\/(?:run\/desktop\/mnt\/host|host_mnt|mnt)\/([a-z])\//i, "$1:/")
                    : mount
                const artifacts = artifactDirectory(location)
                const project = await realpath(path.dirname(path.dirname(artifacts)))
                if (path.relative(project, await realpath(source)) !== path.join(".farcyse", "artifacts"))
                  throw new Error("farcyse-kali belongs to another project")
                const seconds = args.timeout_sec ?? 30
                const result = await docker(
                  "docker",
                  ["exec", id, "/usr/bin/python3", "/opt/farcyse/kali_tmux.py", args.command, String(seconds)],
                  {
                    signal,
                    timeout: (seconds + 20) * 1000,
                    maxBuffer: 10 * 1024 * 1024,
                  },
                )
                return result.stdout
              },
              catch: (error) =>
                new ToolFailure({ message: error instanceof Error ? error.message : "Kali command failed" }),
            })
            return { content }
          }).pipe(
            Effect.mapError((error) =>
              error instanceof ToolFailure ? error : new ToolFailure({ message: error.message }),
            ),
          ),
      }),
    )
  }),
})
