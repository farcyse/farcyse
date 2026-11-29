import type {
  FarCyseDoctorResult,
  FarCyseInitResult,
  FarCyseLightpandaInstall,
  FarCyseLightpandaStatus,
  FarCyseSetupState,
} from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@opencode/ui/dialog"
import { Select } from "@opencode/ui/select"
import { TextInput } from "@opencode/ui/text-input"
import { createMemo, createSignal, createUniqueId, For, Match, onMount, Show, Switch } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/runtime/i18n/language"
import { createFarCyseRequest, type FarCyseApi } from "./request"
import { setupSteps, transitionSetupStep, type SetupStep } from "./setup-machine"
import { DoctorResult, LightpandaStatus, RequestError, runtimeLabels } from "./status"

type Runtime = FarCyseLightpandaInstall["runtime"]
type Form = FarCyseSetupState["form"]
type Playwright = "keep" | "extension"

const stepLabels = {
  init: "farcyse.setup.init",
  lightpanda: "farcyse.setup.lightpanda",
  config: "farcyse.setup.config",
  doctor: "farcyse.setup.doctor",
} as const

export function FarCyseSetupDialog(props: { api: FarCyseApi; directory: string; onStart: () => void }) {
  const language = useLanguage()
  const dialog = useDialog()
  const fields = createUniqueId()
  let stepHeading: HTMLHeadingElement | undefined
  const [step, setStep] = createSignal<SetupStep>("init")
  const [form, setForm] = createStore<Form & { token: string; playwright: Playwright; installRuntime?: Runtime }>({
    url: "",
    flagFormat: "",
    skill: "",
    token: "",
    lightpanda: "skip",
    playwright: "keep",
  })
  const setup = createFarCyseRequest<FarCyseSetupState>()
  const init = createFarCyseRequest<FarCyseInitResult>()
  const detect = createFarCyseRequest<FarCyseLightpandaStatus>()
  const install = createFarCyseRequest<FarCyseLightpandaInstall>()
  const save = createFarCyseRequest<FarCyseSetupState>()
  const doctor = createFarCyseRequest<FarCyseDoctorResult>()

  const initialized = () => setup.view().result?.exists || !!init.view().result
  const installed = () => install.view().result?.runtime ?? detect.view().result?.runtime
  const lightpanda = () => install.view().result ?? detect.view().result
  const runtimes = createMemo(() => {
    const status = detect.view().result
    const choices: Runtime[] = []
    if (status?.wsl) choices.push("wsl")
    if (status?.docker) choices.push("docker")
    return choices
  })
  const installRuntime = () => runtimes().find((runtime) => runtime === form.installRuntime) ?? runtimes()[0]
  const configRuntimes = createMemo(() =>
    Array.from(new Set<Form["lightpanda"]>(["skip", form.lightpanda, installed() ?? "skip"])),
  )
  const busy = () =>
    setup.view().pending ||
    init.view().pending ||
    detect.view().pending ||
    install.view().pending ||
    save.view().pending ||
    doctor.view().pending

  const loadSetup = () =>
    void setup
      .run((signal) => props.api.setup.get({ directory: props.directory }, { signal }))
      .then((value) => {
        if (value) setForm(value.form)
      })
  const detectLightpanda = () =>
    void detect
      .run((signal) => props.api.lightpanda.detect({ signal }), 120_000)
      .then((value) => {
        if (value?.runtime && form.lightpanda === "skip") setForm("lightpanda", value.runtime)
      })
  const runDoctor = () =>
    void doctor.run((signal) => props.api.doctor({ directory: props.directory }, { signal }), 180_000)

  onMount(loadSetup)

  function advance(event: "next" | "back") {
    const next = transitionSetupStep(step(), event)
    setStep(next)
    queueMicrotask(() => {
      if (!dialog.closing) stepHeading?.focus({ preventScroll: true })
    })
    if (next === "lightpanda" && !lightpanda() && !detect.view().error) detectLightpanda()
  }

  function installLightpanda() {
    const runtime = installRuntime()
    if (!runtime) return
    void install
      .run((signal) => props.api.lightpanda.install({ runtime }, { signal }), 610_000)
      .then((value) => {
        if (value) setForm("lightpanda", value.runtime)
      })
  }

  function saveConfig(event: SubmitEvent) {
    event.preventDefault()
    void save
      .run(
        (signal) =>
          props.api.setup.save(
            {
              directory: props.directory,
              form: {
                url: form.url,
                flagFormat: form.flagFormat,
                skill: form.skill,
                lightpanda: form.lightpanda,
                token: form.playwright === "extension" ? form.token : undefined,
              },
            },
            { signal },
          ),
        180_000,
      )
      .then((value) => {
        if (!value || dialog.closing) return
        setForm({ ...value.form, token: "", playwright: "keep" })
        advance("next")
      })
  }

  return (
    <Dialog size="large" preventBackdropDismiss={busy()}>
      <DialogHeader hideClose={busy()}>
        <DialogTitle>{language.t("farcyse.setup.title")}</DialogTitle>
      </DialogHeader>
      <DialogBody class="grid gap-4">
        <div class="grid gap-1">
          <p class="text-12-regular text-v2-text-text-muted">
            {language.t("farcyse.setup.progress", { step: setupSteps.indexOf(step()) + 1, total: setupSteps.length })}
          </p>
          <h3 ref={stepHeading} tabIndex={-1} class="text-14-medium">
            {language.t(stepLabels[step()])}
          </h3>
          <bdi dir="ltr" class="break-all text-12-regular text-v2-text-text-muted">
            {props.directory}
          </bdi>
        </div>
        <Switch>
          <Match when={step() === "init"}>
            <Show when={setup.view().result}>
              <p>{language.t(initialized() ? "farcyse.setup.initialized" : "farcyse.setup.uninitialized")}</p>
            </Show>
            <Show when={init.view().result} keyed>
              {(result) => (
                <div class="grid gap-2">
                  <Show when={result.written.length}>
                    <div>
                      <h4 class="text-13-medium">{language.t("farcyse.setup.written")}</h4>
                      <ul>
                        <For each={result.written}>{(name) => <li class="break-all">{name}</li>}</For>
                      </ul>
                    </div>
                  </Show>
                  <Show when={result.skipped.length}>
                    <div>
                      <h4 class="text-13-medium">{language.t("farcyse.setup.skipped")}</h4>
                      <ul>
                        <For each={result.skipped}>{(name) => <li class="break-all">{name}</li>}</For>
                      </ul>
                    </div>
                  </Show>
                </div>
              )}
            </Show>
            <RequestError error={init.view().error ?? setup.view().error} />
          </Match>
          <Match when={step() === "lightpanda"}>
            <Show when={lightpanda()} keyed>
              {(value) => <LightpandaStatus value={value} />}
            </Show>
            <Show when={!installed() && runtimes().length > 0}>
              <div class="grid gap-2">
                <p>{language.t("farcyse.lightpanda.installDescription")}</p>
                <div class="flex flex-wrap items-center gap-2">
                  <Select
                    aria-label={language.t("farcyse.lightpanda.runtime")}
                    disabled={busy()}
                    options={runtimes()}
                    current={installRuntime()}
                    label={(value) => language.t(runtimeLabels[value])}
                    onSelect={(value) => setForm("installRuntime", value ?? undefined)}
                  />
                  <Button variant="neutral" disabled={busy()} onClick={installLightpanda}>
                    {language.t("farcyse.lightpanda.install")}
                  </Button>
                </div>
              </div>
            </Show>
            <RequestError error={install.view().error ?? detect.view().error} />
            <Show when={detect.view().error}>
              <div>
                <Button variant="neutral" disabled={busy()} onClick={detectLightpanda}>
                  {language.t("common.retry")}
                </Button>
              </div>
            </Show>
          </Match>
          <Match when={step() === "config"}>
            <form id={fields + "-config"} class="grid gap-3" onSubmit={saveConfig}>
              <div class="grid gap-1">
                <label for={fields + "-portal"}>{language.t("farcyse.setup.portal")}</label>
                <TextInput
                  id={fields + "-portal"}
                  appearance="large"
                  type="url"
                  value={form.url}
                  disabled={busy()}
                  onInput={(event) => setForm("url", event.currentTarget.value)}
                />
              </div>
              <div class="grid gap-1">
                <span id={fields + "-playwright"}>{language.t("farcyse.setup.playwright")}</span>
                <Select<Playwright>
                  aria-labelledby={fields + "-playwright"}
                  options={["keep", "extension"]}
                  current={form.playwright}
                  label={(mode) =>
                    language.t(mode === "keep" ? "farcyse.setup.playwright.keep" : "farcyse.setup.playwright.extension")
                  }
                  disabled={busy()}
                  onSelect={(mode) => {
                    if (mode) setForm("playwright", mode)
                  }}
                />
              </div>
              <Show when={form.playwright === "extension"}>
                <div class="grid gap-1">
                  <label for={fields + "-token"}>{language.t("farcyse.setup.token")}</label>
                  <TextInput
                    id={fields + "-token"}
                    appearance="large"
                    type="password"
                    autocomplete="new-password"
                    required
                    value={form.token}
                    disabled={busy()}
                    onInput={(event) => setForm("token", event.currentTarget.value)}
                  />
                </div>
              </Show>
              <div class="grid gap-1">
                <span id={fields + "-lightpanda"}>{language.t("farcyse.setup.lightpanda")}</span>
                <Select
                  aria-labelledby={fields + "-lightpanda"}
                  options={configRuntimes()}
                  current={form.lightpanda}
                  label={(value) => language.t(value === "skip" ? "farcyse.lightpanda.disable" : runtimeLabels[value])}
                  disabled={busy()}
                  onSelect={(value) => {
                    if (value) setForm("lightpanda", value)
                  }}
                />
              </div>
              <div class="grid gap-1">
                <label for={fields + "-skill"}>{language.t("farcyse.setup.skill")}</label>
                <TextInput
                  id={fields + "-skill"}
                  appearance="large"
                  aria-describedby={fields + "-skill-help"}
                  value={form.skill}
                  disabled={busy()}
                  onInput={(event) => setForm("skill", event.currentTarget.value)}
                />
                <p id={fields + "-skill-help"} class="text-12-regular text-v2-text-text-muted">
                  {language.t("farcyse.setup.skillDescription")}
                </p>
              </div>
            </form>
            <RequestError error={save.view().error} />
          </Match>
          <Match when={step() === "doctor"}>
            <div>
              <Button variant="neutral" disabled={busy()} onClick={runDoctor}>
                {language.t(doctor.view().result ? "farcyse.doctor.rerun" : "farcyse.doctor.run")}
              </Button>
            </div>
            <RequestError error={doctor.view().error} />
            <Show when={doctor.view().result} keyed>
              {(result) => <DoctorResult result={result} />}
            </Show>
          </Match>
        </Switch>
        <Show when={busy()}>
          <p role="status" class="text-v2-text-text-muted">
            {language.t(install.view().pending ? "farcyse.lightpanda.installing" : "common.loading")}
          </p>
        </Show>
      </DialogBody>
      <DialogFooter>
        <Button
          variant="neutral"
          disabled={busy()}
          onClick={() => (step() === "init" ? dialog.close() : advance("back"))}
        >
          {language.t(step() === "init" ? "common.cancel" : "farcyse.setup.back")}
        </Button>
        <Switch>
          <Match when={step() === "init"}>
            <Show
              when={initialized()}
              fallback={
                <Button
                  variant="contrast"
                  disabled={busy() || (!setup.view().result && !setup.view().error)}
                  onClick={() => {
                    if (!setup.view().result) return loadSetup()
                    void init.run((signal) => props.api.init({ directory: props.directory }, { signal }))
                  }}
                >
                  {language.t(setup.view().error ? "common.retry" : "farcyse.setup.initialize")}
                </Button>
              }
            >
              <Button variant="contrast" disabled={busy()} onClick={() => advance("next")}>
                {language.t("common.continue")}
              </Button>
            </Show>
          </Match>
          <Match when={step() === "lightpanda"}>
            <Button variant="contrast" disabled={busy()} onClick={() => advance("next")}>
              {language.t(installed() ? "common.continue" : "farcyse.lightpanda.skip")}
            </Button>
          </Match>
          <Match when={step() === "config"}>
            <Button
              variant="contrast"
              type="submit"
              form={fields + "-config"}
              disabled={busy() || (form.playwright === "extension" && !form.token.trim())}
            >
              {language.t("farcyse.setup.save")}
            </Button>
          </Match>
          <Match when={step() === "doctor"}>
            <Button
              variant="contrast"
              disabled={busy() || !doctor.view().result}
              onClick={() => {
                dialog.close()
                props.onStart()
              }}
            >
              {language.t("farcyse.setup.start")}
            </Button>
          </Match>
        </Switch>
      </DialogFooter>
    </Dialog>
  )
}
