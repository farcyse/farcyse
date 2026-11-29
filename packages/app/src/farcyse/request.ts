import { ClientError, isConflictError, isInvalidRequestError } from "@opencode/client/promise"
import { isRecord } from "@opencode/util/record"
import { createMemo, createSignal, onCleanup, untrack } from "solid-js"
import type { ServerApi } from "@/runtime/server/api"
import {
  requestView,
  transitionRequest,
  type RequestEvent,
  type RequestFailure,
  type RequestState,
} from "./request-machine"

export type FarCyseApi = ServerApi["experimental"]["farcyse"]

export function createFarCyseRequest<T>() {
  const [state, set] = createSignal<RequestState<T>>({ status: "idle", attempt: 0 })
  const view = createMemo(() => requestView(state()))
  let active: { controller: AbortController; timer: ReturnType<typeof setTimeout> } | undefined

  function dispatch(event: RequestEvent<T>) {
    const previous = untrack(state)
    const next = transitionRequest(previous, event)
    if (next !== previous) set(() => next)
    return { next, accepted: next !== previous }
  }

  function stop(event: "reset" | "dispose") {
    dispatch({ type: event })
    if (!active) return
    clearTimeout(active.timer)
    active.controller.abort()
    active = undefined
  }

  onCleanup(() => stop("dispose"))

  async function run(load: (signal: AbortSignal) => Promise<T>, timeoutMs = 30_000) {
    const { next, accepted } = dispatch({ type: "start" })
    if (!accepted || next.status !== "pending") return
    const attempt = next.attempt
    const controller = new AbortController()
    const timer = setTimeout(() => {
      dispatch({ type: "failed", attempt, error: { kind: "timeout" } })
      controller.abort()
    }, timeoutMs)
    active = { controller, timer }
    try {
      const result = await load(controller.signal)
      if (dispatch({ type: "done", attempt, result }).accepted) return result
    } catch (cause) {
      dispatch({ type: "failed", attempt, error: failure(cause) })
    } finally {
      clearTimeout(timer)
      if (active?.controller === controller) active = undefined
    }
  }

  return { view, run, reset: () => stop("reset") }
}

function failure(cause: unknown): RequestFailure {
  if (isConflictError(cause)) return { kind: "conflict" }
  if (isInvalidRequestError(cause)) return { kind: "validation", message: cause.message, field: cause.field }
  if (cause instanceof ClientError && isRecord(cause.cause) && cause.cause.status === 404)
    return { kind: "unavailable" }
  return { kind: "failed" }
}
