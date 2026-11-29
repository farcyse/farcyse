import { Effect } from "effect"
import { initializeProject } from "@opencode/core/farcyse/workspace"
import { projectTemplates } from "../../project-templates"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"

export function initialize(directory: string, force: boolean, profile: "team" | "workspace" = "team") {
  return initializeProject(directory, force, profile === "team" ? projectTemplates() : undefined)
}

export default Runtime.handler(
  Commands.commands.init,
  Effect.fn("cli.init")(function* ({ force }) {
    const result = yield* Effect.tryPromise(() => initialize(process.cwd(), force))
    console.log(`Initialized FarCyse project. Wrote ${result.written.length} template file(s).`)
    if (result.skipped.length) console.log(`Kept existing files: ${result.skipped.join(", ")}`)
  }),
)
