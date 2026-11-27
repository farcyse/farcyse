import type { ProviderPackage } from "../provider-package.js"
import { CommandCode } from "../protocols/commandcode.js"
import type { ProviderAuthOption } from "../route/auth-options.js"
import { ProviderID, type ModelID, type RequestOptions } from "../schema/index.js"
import { bearerRouteDefaults, toConfig } from "./settings.js"

export const id = ProviderID.make("commandcode")

// The CLI-impersonation headers `/alpha/generate` requires; the version is the CLI build 9router targets.
const CLI_HEADERS = {
  "User-Agent": "cli",
  "x-command-code-version": "1.88.5",
  "x-cli-environment": "production",
  "x-cli-surface": "cli",
  "x-taste-learning": "false",
}

export type Config = Omit<RequestOptions, "providerOptions"> &
  ProviderAuthOption<"optional"> & {
    readonly baseURL?: string
    readonly providerOptions?: CommandCode.ProviderOptionsInput
  }

export type Settings = ProviderPackage.Settings &
  CommandCode.ProviderOptionsInput & {
    readonly apiKey?: string | false
    readonly baseURL?: string
  }

export const route = CommandCode.route
export const routes = [route]

export const configure = (input: Config = {}) => {
  const defaults = bearerRouteDefaults(input, ["CMD_API_KEY", "COMMAND_CODE_API_KEY"], CommandCode.DEFAULT_BASE_URL)
  const configured = route.with({ ...defaults, headers: { ...CLI_HEADERS, ...defaults.headers } })
  return {
    id,
    model: (modelID: string | ModelID) => configured.model<CommandCode.ProviderOptionsInput>({ id: modelID }),
    configure,
  }
}

export const provider = configure()
export const model: ProviderPackage.Model<Settings, CommandCode.ProviderOptionsInput> = (modelID, settings) =>
  configure(toConfig(settings)).model(modelID)
export * as CommandCode from "./commandcode.js"
