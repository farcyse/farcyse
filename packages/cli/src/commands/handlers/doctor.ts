import { Effect } from "effect"
import { runDoctor } from "@opencode/core/farcyse/doctor"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"

export {
  detectPlaywrightMcpMode,
  doctorConfigChecks,
  doctorWslChecks,
  runDoctor,
  summarizeDoctor,
} from "@opencode/core/farcyse/doctor"

export default Runtime.handler(
  Commands.commands.doctor,
  Effect.fn("cli.doctor")(function* () {
    yield* Effect.tryPromise(() => runDoctor(process.cwd(), (text) => process.stdout.write(text)))
  }),
)
