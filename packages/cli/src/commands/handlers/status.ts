import { Effect } from "effect"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"
import { collect, format } from "../../services/status"

export default Runtime.handler(
  Commands.commands.status,
  Effect.fn("cli.status")(function* () {
    yield* Effect.promise(run)
  }),
)

async function run() {
  process.stdout.write(format(await collect(process.cwd())))
}
