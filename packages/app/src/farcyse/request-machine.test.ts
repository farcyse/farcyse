import { describe, expect, test } from "bun:test"
import { requestView, transitionRequest, type RequestState } from "./request-machine"
import { transitionSetupStep } from "./setup-machine"

describe("FarCyse requests", () => {
  test("claims a request once and ignores stale results after a timeout, retry, reset or disposal", () => {
    const idle: RequestState<string> = { status: "idle", attempt: 0 }
    const first = transitionRequest(idle, { type: "start" })
    expect(transitionRequest(first, { type: "start" })).toBe(first)
    const timedOut = transitionRequest(first, { type: "failed", attempt: 1, error: { kind: "timeout" } })
    expect(requestView(timedOut).error).toEqual({ kind: "timeout" })

    const retry = transitionRequest(timedOut, { type: "start" })
    expect(transitionRequest(retry, { type: "done", attempt: 1, result: "previous target" })).toBe(retry)
    const reset = transitionRequest(retry, { type: "reset" })
    expect(transitionRequest(reset, { type: "done", attempt: 2, result: "previous target" })).toBe(reset)
    const running = transitionRequest(reset, { type: "start" })
    const loaded = transitionRequest(running, { type: "done", attempt: 3, result: "current target" })
    expect(requestView(loaded)).toEqual({ pending: false, result: "current target", error: undefined })
    const disposed = transitionRequest(loaded, { type: "dispose" })
    expect(transitionRequest(disposed, { type: "start" })).toBe(disposed)
  })

  test("keeps the four setup steps in order and clamps navigation at the ends", () => {
    expect(transitionSetupStep("init", "back")).toBe("init")
    expect(transitionSetupStep("init", "next")).toBe("lightpanda")
    expect(transitionSetupStep("lightpanda", "next")).toBe("config")
    expect(transitionSetupStep("config", "next")).toBe("doctor")
    expect(transitionSetupStep("doctor", "next")).toBe("doctor")
    expect(transitionSetupStep("doctor", "back")).toBe("config")
  })
})
