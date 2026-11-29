import type { FarCyseDoctorResult, FarCyseLightpandaStatus, FarCyseLightpandaInstall } from "@opencode/client/promise"
import { For, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import type { RequestFailure } from "./request-machine"

export const runtimeLabels = {
  wsl: "farcyse.lightpanda.runtime.wsl",
  docker: "farcyse.lightpanda.runtime.docker",
  native: "farcyse.lightpanda.runtime.native",
} as const

const detectionLabels = {
  already_installed: "farcyse.lightpanda.installed",
  can_install_via_wsl: "farcyse.lightpanda.availableWsl",
  can_install_via_docker: "farcyse.lightpanda.availableDocker",
  needs_runtime_setup: "farcyse.lightpanda.needsRuntime",
} as const

export function LightpandaStatus(props: { value: FarCyseLightpandaStatus | FarCyseLightpandaInstall }) {
  const language = useLanguage()
  return (
    <div class="grid gap-1 text-13-regular" role="status">
      <p>{language.t("state" in props.value ? detectionLabels[props.value.state] : "farcyse.lightpanda.installed")}</p>
      <Show when={props.value.runtime}>
        {(runtime) => (
          <p>{language.t("farcyse.lightpanda.runtimeValue", { runtime: language.t(runtimeLabels[runtime()]) })}</p>
        )}
      </Show>
      <Show when={props.value.path}>
        {(path) => (
          <bdi dir="ltr" class="break-all text-v2-text-text-muted">
            {path()}
          </bdi>
        )}
      </Show>
    </div>
  )
}

export function DoctorResult(props: { result: FarCyseDoctorResult }) {
  const language = useLanguage()
  return (
    <div class="grid gap-3 text-13-regular">
      <ul class="grid gap-1" aria-label={language.t("farcyse.doctor.summary")}>
        <For each={props.result.summary}>
          {(item) => (
            <li class="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3">
              <span>{item.label}</span>
              <strong class={item.status === "OK" ? "" : "text-v2-text-text-muted"}>
                {language.t(
                  item.status === "OK"
                    ? "farcyse.doctor.ok"
                    : item.status === "WARN"
                      ? "farcyse.doctor.warn"
                      : "farcyse.doctor.fail",
                )}
              </strong>
              <span class="col-span-2 break-words text-v2-text-text-muted">{item.detail}</span>
            </li>
          )}
        </For>
      </ul>
      <details>
        <summary class="cursor-pointer">{language.t("farcyse.doctor.details")}</summary>
        <ul class="mt-2 grid gap-2">
          <For each={props.result.checks}>
            {(item) => (
              <li class="grid gap-0.5">
                <span class="break-words">
                  {language.t(item.ok ? "farcyse.doctor.checkPassed" : "farcyse.doctor.checkFailed", {
                    name: item.name,
                  })}
                </span>
                <Show when={item.detail}>
                  <bdi class="break-all text-v2-text-text-muted">{item.detail}</bdi>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </details>
    </div>
  )
}

export function RequestError(props: { error?: RequestFailure; folder?: boolean; id?: string }) {
  const language = useLanguage()
  const describe = (error: RequestFailure) => {
    if (error.kind === "timeout") return language.t("farcyse.request.timeout")
    if (error.kind === "unavailable") return language.t("farcyse.request.unavailable")
    if (error.kind === "conflict")
      return language.t(props.folder ? "farcyse.folder.conflict" : "farcyse.request.conflict")
    if (error.kind === "validation") {
      if (!props.folder) return error.message
      return language.t(error.field === "parentDir" ? "farcyse.folder.parentInvalid" : "farcyse.folder.invalid")
    }
    return language.t("farcyse.request.failed")
  }
  return (
    <Show when={props.error}>
      {(error) => (
        <p id={props.id} class="text-13-regular text-text-danger-base" role="alert">
          {describe(error())}
        </p>
      )}
    </Show>
  )
}
