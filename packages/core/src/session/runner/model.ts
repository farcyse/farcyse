export * as SessionRunnerModel from "./model.js"

import { makeLocationNode } from "@opencode/util/effect/app-node"
import { LanguageModel } from "@opencode/ai/effect"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Context, Effect, Layer, Schema } from "effect"
import type { SessionRequestKind } from "@opencode/plugin/effect/session"
import { Agent } from "../../agent.js"
import { ModelResolver } from "../../model-resolver.js"
import { PluginHooks } from "../../plugin/hooks.js"
import { SessionSchema } from "../schema.js"

export class ModelNotSelectedError extends Schema.TaggedError<ModelNotSelectedError>()(
  "SessionRunnerModel.ModelNotSelectedError",
  { sessionID: SessionSchema.ID },
) {
  override get message() {
    return `No model is available for session ${this.sessionID}`
  }
}

export class ModelUnavailableError extends Schema.TaggedError<ModelUnavailableError>()(
  "SessionRunnerModel.ModelUnavailableError",
  { providerID: Provider.ID, modelID: Model.ID },
) {
  override get message() {
    if (this.providerID === "azure-cognitive-services")
      return `Model unavailable: ${this.providerID}/${this.modelID}. This provider has been deprecated; use azure/${this.modelID} instead.`
    if (this.providerID === "google-vertex-anthropic")
      return `Model unavailable: ${this.providerID}/${this.modelID}. This provider has been deprecated; use google-vertex/${this.modelID} instead.`
    return `Model unavailable: ${this.providerID}/${this.modelID}`
  }
}
export type Error = ModelNotSelectedError | ModelUnavailableError | ModelResolver.Error
export type Resolved = ModelResolver.Resolved

export interface Interface {
  readonly select: (
    session: SessionSchema.Info,
    available: () => Effect.Effect<ReadonlyArray<Model.Info>>,
  ) => Effect.Effect<
    { readonly info: Model.Info; readonly variant: Model.VariantID | undefined },
    ModelNotSelectedError | ModelUnavailableError
  >
  /** Availability is sampled lazily for each explicitly selected model resolution. */
  readonly resolve: (
    session: SessionSchema.Info,
    available: () => Effect.Effect<ReadonlyArray<Model.Info>>,
    request: { readonly kind: SessionRequestKind; readonly agent: Agent.ID },
  ) => Effect.Effect<Resolved, Error>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionRunnerModel") {}

/** Builds a Resolved whose catalog identity mirrors the route model. Test or embedding seam. */
export const resolved = (
  model: LanguageModel,
  options: {
    readonly capabilities: Model.Capabilities
    readonly variant?: Model.VariantID
    readonly cost: Model.Info["cost"]
    readonly limit: Model.Info["limit"]
    readonly compaction?: Provider.Compaction
    readonly transport?: Provider.Transport
  },
): Resolved => ({
  model,
  ref: Model.Ref.make({
    id: Model.ID.make(model.id),
    providerID: Provider.ID.make(model.provider),
    ...(options.variant === undefined ? {} : { variant: options.variant }),
  }),
  capabilities: options.capabilities,
  cost: options.cost,
  limit: options.limit,
  compaction: options.compaction,
  transport: options.transport,
})

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const resolver = yield* ModelResolver.Service
    const agents = yield* Agent.Service
    const hooks = yield* PluginHooks.Service

    const find = (available: () => Effect.Effect<ReadonlyArray<Model.Info>>, ref: Model.Ref) =>
      available().pipe(
        Effect.map((models) => models.find((model) => model.providerID === ref.providerID && model.id === ref.id)),
      )

    const fallbackRefs = (session: SessionSchema.Info, selected: Agent.Selection) => {
      const refs: Model.Ref[] = []
      const push = (ref: Model.Ref | undefined) => {
        if (!ref) return
        if (refs.some((item) => item.providerID === ref.providerID && item.id === ref.id && item.variant === ref.variant))
          return
        refs.push(ref)
      }
      for (const ref of selected.info?.model_fallbacks ?? []) push(ref)
      if (!session.model && selected.info?.model) push(selected.info.model)
      return refs
    }

    const resolveWithFallbacks = Effect.fn("SessionRunnerModel.resolveWithFallbacks")(function* (
      session: SessionSchema.Info,
      available: () => Effect.Effect<ReadonlyArray<Model.Info>>,
      request: { readonly kind: SessionRequestKind; readonly agent: Agent.ID },
      primary: { readonly info: Model.Info; readonly variant: Model.VariantID | undefined },
    ) {
      const selectedAgent = yield* agents.select(request.agent)
      const refs = fallbackRefs(session, selectedAgent)
      const tried = new Set<string>()
      const key = (ref: Model.Ref) => `${ref.providerID}/${ref.id}/${ref.variant ?? ""}`

      const attempt = (info: Model.Info, variant: Model.VariantID | undefined, source: "primary" | "fallback") =>
        Effect.gen(function* () {
          const ref = Model.Ref.make({
            providerID: info.providerID,
            id: info.id,
            ...(variant === undefined ? {} : { variant }),
          })
          tried.add(key(ref))
          const hooked = (yield* hooks.trigger("session", "experimental.model.resolve", {
            sessionID: session.id,
            agent: request.agent,
            kind: request.kind,
            model: ref,
          })).model

          if (hooked.providerID === ref.providerID && hooked.id === ref.id && hooked.variant === ref.variant) {
            return yield* resolver.resolveModel(info, variant)
          }

          const resolved =
            hooked.providerID === ref.providerID ? yield* resolver.resolve(hooked) : undefined
          if (resolved) return resolved
          return yield* new ModelUnavailableError({ providerID: hooked.providerID, modelID: hooked.id })
        }).pipe(
          Effect.tapError((error) =>
            source === "fallback"
              ? Effect.void
              : Effect.logWarning("model resolve failed, trying fallbacks", {
                  sessionID: session.id,
                  model: `${info.providerID}/${info.id}`,
                  error: error instanceof Error ? error.message : String(error),
                }),
          ),
        )

      const primaryResult = yield* attempt(primary.info, primary.variant, "primary").pipe(Effect.result)
      if (primaryResult._tag === "Success") return primaryResult.success
      const primaryError = primaryResult.failure
      const canFallback =
        primaryError instanceof ModelUnavailableError ||
        isModelNotInPlan(primaryError) ||
        primaryError._tag === "SessionRunnerModel.VariantUnavailableError" ||
        primaryError._tag === "SessionRunnerModel.ModelConfigurationError" ||
        primaryError._tag === "SessionRunnerModel.ModelInitializationError" ||
        primaryError._tag === "SessionRunnerModel.UnsupportedPackageError" ||
        primaryError._tag === "SessionRunnerModel.UnresolvedProviderVariablesError" ||
        primaryError._tag === "SessionRunnerModel.UnsupportedCompactionError"
      if (!canFallback || refs.length === 0) return yield* primaryError

      for (const ref of refs) {
        const candidate = yield* find(available, ref)
        if (!candidate) {
          yield* Effect.logWarning("model fallback unavailable", {
            sessionID: session.id,
            from: `${primary.info.providerID}/${primary.info.id}`,
            to: `${ref.providerID}/${ref.id}`,
            reason: "not found in available models",
          })
          continue
        }
        const candidateRef = Model.Ref.make({
          providerID: candidate.providerID,
          id: candidate.id,
          ...(ref.variant === undefined ? {} : { variant: ref.variant }),
        })
        if (tried.has(key(candidateRef))) continue
        const result = yield* attempt(candidate, ref.variant, "fallback").pipe(Effect.result)
        if (result._tag === "Success") {
          yield* Effect.logInfo("model fallback selected", {
            sessionID: session.id,
            from: `${primary.info.providerID}/${primary.info.id}`,
            to: `${candidate.providerID}/${candidate.id}`,
            reason: primaryError instanceof Error ? primaryError.message : String(primaryError),
          })
          return result.success
        }
        yield* Effect.logWarning("model fallback failed", {
          sessionID: session.id,
          from: `${primary.info.providerID}/${primary.info.id}`,
          to: `${candidate.providerID}/${candidate.id}`,
          error: result.failure instanceof Error ? result.failure.message : String(result.failure),
        })
      }

      return yield* primaryError
    })

    const select = Effect.fn("SessionRunnerModel.select")(function* (
      session: SessionSchema.Info,
      available: () => Effect.Effect<ReadonlyArray<Model.Info>>,
    ) {
      if (session.model) {
        const info = yield* find(available, session.model)
        if (info) return { info, variant: session.model.variant }
        const selectedAgent = yield* agents.select(session.agent)
        for (const ref of fallbackRefs(session, selectedAgent)) {
          const candidate = yield* find(available, ref)
          if (!candidate) continue
          yield* Effect.logWarning("session model unavailable, using fallback", {
            sessionID: session.id,
            from: `${session.model.providerID}/${session.model.id}`,
            to: `${candidate.providerID}/${candidate.id}`,
          })
          return { info: candidate, variant: ref.variant }
        }
        return yield* new ModelUnavailableError({ providerID: session.model.providerID, modelID: session.model.id })
      }
      const selectedAgent = yield* agents.select(session.agent)
      const agentModel = selectedAgent.info?.model
      const preferred = agentModel && (yield* find(available, agentModel))
      if (preferred) return { info: preferred, variant: agentModel.variant }
      if (agentModel) {
        for (const ref of selectedAgent.info?.model_fallbacks ?? []) {
          const candidate = yield* find(available, ref)
          if (!candidate) continue
          yield* Effect.logWarning("agent model unavailable, using fallback", {
            sessionID: session.id,
            agent: String(session.agent),
            from: `${agentModel.providerID}/${agentModel.id}`,
            to: `${candidate.providerID}/${candidate.id}`,
          })
          return { info: candidate, variant: ref.variant }
        }
      }
      const info = yield* resolver.fallback()
      if (info) return { info, variant: undefined }
      return yield* new ModelNotSelectedError({ sessionID: session.id })
    })

    return Service.of({
      select,
      resolve: Effect.fn("SessionRunnerModel.resolve")(function* (session, available, request) {
        const selected = yield* select(session, available)
        return yield* resolveWithFallbacks(session, available, request, selected)
      }),
    })
  }),
)

function isModelNotInPlan(error: unknown) {
  const msg = error instanceof Error ? error.message : String(error)
  return msg.includes("MODEL_NOT_IN_PLAN") || msg.toLowerCase().includes("not in plan")
}

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [ModelResolver.node, Agent.node, PluginHooks.node],
})
