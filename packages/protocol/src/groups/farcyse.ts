import { FarCyse } from "@opencode/schema/farcyse"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { ConflictError, ForbiddenError, InvalidRequestError, UnknownError } from "../errors.js"

export const FARCYSE_API_PATH = "/api/experimental/farcyse"

const workspace = Schema.Struct({
  directory: Schema.String.annotate({ description: "Absolute directory on the server host." }),
})
const workspaceErrors = [InvalidRequestError, ForbiddenError, UnknownError] as const

const experimental = (method: string, summary: string, description: string) =>
  OpenApi.annotations({
    identifier: `experimental.farcyse.${method}`,
    summary,
    description: `${description} Experimental: may change without compatibility guarantees.`,
  })

export const FarCyseGroup = HttpApiGroup.make("server.farcyse")
  .add(
    HttpApiEndpoint.post("farcyse.workspace.mkdir", `${FARCYSE_API_PATH}/workspace/mkdir`, {
      payload: Schema.Struct({
        parentDir: Schema.String.annotate({
          description: "Absolute path of an existing directory on the server host.",
        }),
        name: Schema.String.annotate({ description: "A single folder name, without path separators." }),
      }),
      success: workspace,
      error: [...workspaceErrors, ConflictError],
    }).annotateMerge(
      experimental("workspace.mkdir", "Create folder", "Create a child folder inside an existing directory."),
    ),
  )
  .add(
    HttpApiEndpoint.get("farcyse.setup.get", `${FARCYSE_API_PATH}/setup`, {
      query: workspace,
      success: FarCyse.SetupState,
      error: workspaceErrors,
    }).annotateMerge(
      experimental("setup.get", "Read workspace setup", "Read the current setup fields without returning secrets."),
    ),
  )
  .add(
    HttpApiEndpoint.post("farcyse.init", `${FARCYSE_API_PATH}/init`, {
      payload: workspace,
      success: FarCyse.InitResult,
      error: workspaceErrors,
    }).annotateMerge(
      experimental(
        "init",
        "Initialize workspace",
        "Create the basic FarCyse workspace files and folders, preserving existing files.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.post("farcyse.setup.save", `${FARCYSE_API_PATH}/setup`, {
      payload: Schema.Struct({ ...workspace.fields, form: FarCyse.SetupForm }),
      success: FarCyse.SetupState,
      error: workspaceErrors,
    }).annotateMerge(
      experimental(
        "setup.save",
        "Save workspace setup",
        "Save the workspace configuration and store any supplied Playwright token in the server's secret store.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.get("farcyse.lightpanda.detect", `${FARCYSE_API_PATH}/lightpanda`, {
      success: FarCyse.LightpandaStatus,
      error: UnknownError,
    }).annotateMerge(
      experimental(
        "lightpanda.detect",
        "Detect Lightpanda",
        "Report browser installation status and available runtimes on the server host.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.post("farcyse.lightpanda.install", `${FARCYSE_API_PATH}/lightpanda/install`, {
      payload: Schema.Struct({ runtime: FarCyse.LightpandaRuntime }),
      success: FarCyse.LightpandaInstall,
      error: workspaceErrors,
    }).annotateMerge(
      experimental(
        "lightpanda.install",
        "Install Lightpanda",
        "Install Lightpanda on the server host using the explicitly selected runtime.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.post("farcyse.doctor", `${FARCYSE_API_PATH}/doctor`, {
      payload: workspace,
      success: FarCyse.DoctorResult,
      error: workspaceErrors,
    }).annotateMerge(
      experimental(
        "doctor",
        "Run workspace diagnostics",
        "Check the host and workspace configuration and return checks and their summary.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.get("farcyse.update", `${FARCYSE_API_PATH}/update`, {
      success: FarCyse.NpmUpdate,
    }).annotateMerge(
      experimental(
        "update",
        "Check for FarCyse updates",
        "Compare the installed server version with the latest @farcyse/cli version on npm.",
      ),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({ title: "farcyse", description: "FarCyse workspace setup and host diagnostics." }),
  )
