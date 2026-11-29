export * as FarCyse from "./farcyse.js"

import { Schema } from "effect"
import { optional } from "./schema.js"

export const LightpandaRuntime = Schema.Literals(["wsl", "docker", "native"])
export type LightpandaRuntime = typeof LightpandaRuntime.Type

export interface LightpandaInstall extends Schema.Schema.Type<typeof LightpandaInstall> {}
export const LightpandaInstall = Schema.Struct({
  runtime: LightpandaRuntime,
  path: optional(Schema.String),
}).annotate({ identifier: "FarCyse.LightpandaInstall" })

export interface LightpandaStatus extends Schema.Schema.Type<typeof LightpandaStatus> {}
export const LightpandaStatus = Schema.Struct({
  installed: Schema.Boolean,
  runtime: optional(LightpandaRuntime),
  path: optional(Schema.String),
  wsl: Schema.Boolean,
  docker: Schema.Boolean,
  state: Schema.Literals(["already_installed", "can_install_via_wsl", "can_install_via_docker", "needs_runtime_setup"]),
}).annotate({ identifier: "FarCyse.LightpandaStatus" })

const setupFields = {
  url: Schema.String,
  flagFormat: Schema.String,
  skill: Schema.String,
  lightpanda: Schema.Union([Schema.Literal("skip"), LightpandaRuntime]),
}

export interface SetupForm extends Schema.Schema.Type<typeof SetupForm> {}
export const SetupForm = Schema.Struct({
  ...setupFields,
  token: optional(Schema.String),
}).annotate({ identifier: "FarCyse.SetupForm" })

export interface SetupState extends Schema.Schema.Type<typeof SetupState> {}
export const SetupState = Schema.Struct({
  exists: Schema.Boolean,
  form: Schema.Struct(setupFields),
}).annotate({ identifier: "FarCyse.SetupState" })

export interface InitResult extends Schema.Schema.Type<typeof InitResult> {}
export const InitResult = Schema.Struct({
  written: Schema.Array(Schema.String),
  skipped: Schema.Array(Schema.String),
}).annotate({ identifier: "FarCyse.InitResult" })

export interface DoctorCheck extends Schema.Schema.Type<typeof DoctorCheck> {}
export const DoctorCheck = Schema.Struct({
  name: Schema.String,
  ok: Schema.Boolean,
  detail: optional(Schema.String),
  category: Schema.String,
}).annotate({ identifier: "FarCyse.DoctorCheck" })

export interface DoctorSummary extends Schema.Schema.Type<typeof DoctorSummary> {}
export const DoctorSummary = Schema.Struct({
  label: Schema.String,
  status: Schema.Literals(["OK", "WARN", "FAIL"]),
  detail: Schema.String,
}).annotate({ identifier: "FarCyse.DoctorSummary" })

export interface DoctorResult extends Schema.Schema.Type<typeof DoctorResult> {}
export const DoctorResult = Schema.Struct({
  checks: Schema.Array(DoctorCheck),
  summary: Schema.Array(DoctorSummary),
}).annotate({ identifier: "FarCyse.DoctorResult" })

export interface NpmUpdate extends Schema.Schema.Type<typeof NpmUpdate> {}
export const NpmUpdate = Schema.Struct({
  type: Schema.Literal("npm"),
  installedVersion: Schema.String,
  latestVersion: optional(Schema.String),
  updateAvailable: Schema.Boolean,
}).annotate({ identifier: "FarCyse.NpmUpdate" })
