export * as ConfigPlatform from "./platform.js"

import { Schema } from "effect"
import { optional } from "../schema.js"

export const Type = Schema.Literals(["ctfd", "custom-spa-bearer", "browser-assisted"]).annotate({
  identifier: "Config.PlatformType",
})
export type Type = typeof Type.Type

export const AuthType = Schema.Literals(["bearer", "cookie", "browser"]).annotate({
  identifier: "Config.PlatformAuthType",
})
export type AuthType = typeof AuthType.Type

export class Info extends Schema.Class<Info>("Config.Platform")({
  type: Type,
  base_url: Schema.String.pipe(optional),
  api_base: Schema.String.pipe(optional),
  auth_type: AuthType.pipe(optional),
  challenge_list_path: Schema.String.pipe(optional),
  submit_path: Schema.String.pipe(optional),
}) {}
