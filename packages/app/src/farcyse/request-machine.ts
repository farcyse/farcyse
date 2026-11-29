export type RequestFailure =
  | { kind: "timeout" | "conflict" | "unavailable" | "failed" }
  | { kind: "validation"; message: string; field?: string }

export type RequestState<T> =
  | { status: "idle" | "pending"; attempt: number }
  | { status: "ready"; attempt: number; result: T }
  | { status: "error"; attempt: number; error: RequestFailure }
  | { status: "disposed"; attempt: number }

export type RequestEvent<T> =
  | { type: "start" | "reset" | "dispose" }
  | { type: "done"; attempt: number; result: T }
  | { type: "failed"; attempt: number; error: RequestFailure }

export function transitionRequest<T>(state: RequestState<T>, event: RequestEvent<T>): RequestState<T> {
  if (state.status === "disposed") return state
  if (event.type === "dispose") return { status: "disposed", attempt: state.attempt }
  if (event.type === "reset") return { status: "idle", attempt: state.attempt }
  if (event.type === "start")
    return state.status === "pending" ? state : { status: "pending", attempt: state.attempt + 1 }
  if (!("attempt" in event) || state.status !== "pending" || state.attempt !== event.attempt) return state
  if (event.type === "done") return { status: "ready", attempt: event.attempt, result: event.result }
  return { status: "error", attempt: event.attempt, error: event.error }
}

export function requestView<T>(state: RequestState<T>) {
  return {
    pending: state.status === "pending",
    result: state.status === "ready" ? state.result : undefined,
    error: state.status === "error" ? state.error : undefined,
  }
}
