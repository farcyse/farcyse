import type { FarCyseDoctorResult, FarCyseLightpandaStatus } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { createEffect, createMemo, on, onMount, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import type { ServerApi } from "@/runtime/server/api"
import { createFarCyseRequest } from "./request"
import { DoctorResult, LightpandaStatus, RequestError } from "./status"

export function FarCyseHostStatus(props: { api: ServerApi; directory?: string; onSetup: (directory: string) => void }) {
  const language = useLanguage()
  const workspace = createFarCyseRequest<string>()
  const lightpanda = createFarCyseRequest<FarCyseLightpandaStatus>()
  const doctor = createFarCyseRequest<FarCyseDoctorResult>()
  const directory = createMemo(() => props.directory || workspace.view().result)
  const resolveWorkspace = () =>
    void workspace.run(async (signal) => (await props.api.location.get(undefined, { signal })).directory)
  const detect = () =>
    void lightpanda.run((signal) => props.api.experimental.farcyse.lightpanda.detect({ signal }), 120_000)
  const runDoctor = () => {
    const selected = directory()
    if (!selected) return
    void doctor.run((signal) => props.api.experimental.farcyse.doctor({ directory: selected }, { signal }), 180_000)
  }
  const unavailable = () => lightpanda.view().error?.kind === "unavailable"

  createEffect(
    on(
      () => props.directory,
      (selected) => {
        workspace.reset()
        if (!selected) resolveWorkspace()
      },
    ),
  )
  createEffect(on(directory, () => doctor.reset(), { defer: true }))
  onMount(detect)

  return (
    <section class="settings-section">
      <h3 class="settings-extension-heading text-13-medium">{language.t("farcyse.host.title")}</h3>
      <Show when={directory()}>
        {(selected) => (
          <bdi dir="ltr" class="break-all text-12-regular text-v2-text-text-muted">
            {selected()}
          </bdi>
        )}
      </Show>
      <Show when={lightpanda.view().pending}>
        <p role="status">{language.t("farcyse.lightpanda.checking")}</p>
      </Show>
      <RequestError error={lightpanda.view().error} />
      <Show when={lightpanda.view().result} keyed>
        {(status) => <LightpandaStatus value={status} />}
      </Show>
      <div class="flex flex-wrap gap-2">
        <Button
          variant="neutral"
          disabled={unavailable() || !directory()}
          onClick={() => {
            const selected = directory()
            if (selected) props.onSetup(selected)
          }}
        >
          {language.t("farcyse.setup.open")}
        </Button>
        <Button variant="neutral" disabled={unavailable() || !directory() || doctor.view().pending} onClick={runDoctor}>
          {language.t(doctor.view().result ? "farcyse.doctor.rerun" : "farcyse.doctor.run")}
        </Button>
        <Show when={lightpanda.view().error && !unavailable()}>
          <Button variant="ghost" onClick={detect}>
            {language.t("farcyse.lightpanda.checkAgain")}
          </Button>
        </Show>
        <Show when={workspace.view().error && !unavailable()}>
          <Button variant="ghost" onClick={resolveWorkspace}>
            {language.t("common.retry")}
          </Button>
        </Show>
      </div>
      <RequestError error={workspace.view().error} />
      <Show when={doctor.view().pending}>
        <p role="status">{language.t("farcyse.doctor.running")}</p>
      </Show>
      <RequestError error={doctor.view().error} />
      <Show when={doctor.view().result} keyed>
        {(result) => <DoctorResult result={result} />}
      </Show>
    </section>
  )
}
