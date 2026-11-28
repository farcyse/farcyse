import { Effect } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { rebuildManifest } from "../../../services/manifest"

export default Runtime.handler(
  Commands.commands.manifest.commands.rebuild,
  Effect.fn("cli.manifest.rebuild")(function* () {
    const result = yield* Effect.promise(() => rebuildManifest(process.cwd()))
    process.stdout.write(
      `Rebuilt .farcyse/artifacts/manifest.json: ${result.records} record(s), ${result.files} file(s) scanned, ${result.skipped} skipped.\n`,
    )
    if (result.warnings.length) {
      for (const warning of result.warnings) process.stdout.write(`WARN: ${warning}\n`)
    }
  }),
)
