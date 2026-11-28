import { BoxRenderable, InputRenderable, decodePasteBytes } from "@opentui/core"
import { useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js"
import { createStore } from "solid-js/store"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { Spinner } from "./spinner"
import {
  setupStart,
  setupTransition,
  type DoctorSummary,
  type KickoffOptions,
  type SetupForm,
  type SetupStep,
  type SetupWizard,
} from "./setup"

const modes = [
  { value: "extension", label: "Extension + Token" },
  { value: "cdp", label: "CDP Endpoint" },
  { value: "skip", label: "Lewati" },
] as const

const kickoffOptions = [
  { key: "localReadiness", label: "Rangkum hasil Doctor" },
  { key: "publicRules", label: "Tinjau aturan publik secara manual" },
] as const

type Field = "url" | "mode" | "token" | "cdp" | "flagFormat"

const titles = {
  load: "Setup FarCyse",
  init: "1/4  Workspace",
  config: "2/4  Lomba dan Playwright",
  doctor: "3/4  Doctor",
  report: "3/4  Hasil Doctor",
  kickoff: "4/4  Kickoff manual",
  closed: "",
}

const actions = {
  load: { confirm: "Coba lagi", skip: "Masuk Chat" },
  init: { confirm: "Inisialisasi", skip: "Masuk Chat" },
  config: { confirm: "Simpan & Lanjut", skip: "Lewati ke Doctor" },
  doctor: { confirm: "Jalankan Doctor", skip: "Lewati ke Kickoff" },
  report: { confirm: "Lanjut ke Kickoff", skip: "Masuk Chat" },
  kickoff: { confirm: "Siapkan Draf", skip: "Masuk Chat" },
  closed: { confirm: "", skip: "" },
}

export function DialogSetup(props: { directory: string; service: SetupWizard; onKickoff: (draft: string) => void }) {
  const dialog = useDialog()
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const theme = useTheme().surface("dialog")
  const [step, setStep] = createSignal<SetupStep | "load">("load")
  const [busy, setBusy] = createSignal("")
  const [error, setError] = createSignal("")
  const [report, setReport] = createSignal<DoctorSummary[]>([])
  const [field, setField] = createSignal<Field>("url")
  const [selected, setSelected] = createSignal(0)
  const [form, setForm] = createStore<SetupForm>({ url: "", mode: "skip", token: "", cdp: "", flagFormat: "" })
  const [kickoff, setKickoff] = createStore<KickoffOptions>({ localReadiness: true, publicRules: true })
  let closed = false
  const [tokenInput, setTokenInput] = createSignal<BoxRenderable>()

  onCleanup(() => {
    closed = true
  })

  function advance(action: "next" | "skip") {
    const current = step()
    setError("")
    const next = current === "load" ? "closed" : setupTransition(current, action)
    if (next === "closed") return dialog.clear()
    if (current === "config") setForm("token", "")
    setStep(next)
  }

  function run<T>(label: string, task: () => Promise<T>, done: (result: T) => void, failure: string) {
    setError("")
    setBusy(label)
    void task()
      .then((result) => {
        if (!closed) done(result)
      })
      .catch((cause: unknown) => {
        if (!closed) setError(cause instanceof Error && cause.name === "SetupError" ? cause.message : failure)
      })
      .finally(() => {
        if (!closed) setBusy("")
      })
  }

  function load() {
    run(
      "Membaca workspace…",
      () => props.service.load(props.directory),
      (result) => {
        setForm(result.form)
        if (result.kickoff) setKickoff(result.kickoff)
        setStep(setupStart(result.exists))
      },
      "Workspace tidak dapat dibaca.",
    )
  }

  onMount(() => {
    dialog.setCentered(true)
    load()
  })

  function confirm() {
    if (busy()) return
    switch (step()) {
      case "load":
        return load()
      case "init":
        return run(
          "Menginisialisasi workspace…",
          () => props.service.initialize(props.directory),
          () => advance("next"),
          "Workspace gagal diinisialisasi.",
        )
      case "config":
        return run(
          "Menyimpan konfigurasi…",
          () => props.service.save(props.directory, { ...form }),
          () => advance("next"),
          "Konfigurasi gagal disimpan.",
        )
      case "doctor":
        return run(
          "Menjalankan Doctor…",
          () => props.service.doctor(props.directory),
          (summary) => {
            setReport(summary)
            advance("next")
          },
          "Doctor gagal menyimpan laporan.",
        )
      case "report":
        return advance("next")
      case "kickoff":
        if (!kickoff.localReadiness && !kickoff.publicRules) {
          setError("Pilih setidaknya satu langkah kickoff.")
          return
        }
        return run(
          "Menyiapkan draf…",
          () => props.service.kickoff(props.directory, { ...kickoff }),
          (draft) => {
            advance("next")
            props.onKickoff(draft)
          },
          "Draf kickoff gagal disiapkan.",
        )
    }
  }

  function skip() {
    if (busy()) return
    if (renderer.getSelection()) return renderer.clearSelection()
    advance("skip")
  }

  function move(delta: number) {
    if (step() === "kickoff") return setSelected((i) => (i + delta + kickoffOptions.length) % kickoffOptions.length)
    if (step() !== "config") return
    const fields: Field[] = ["url", "mode"]
    if (form.mode === "extension") fields.push("token")
    if (form.mode === "cdp") fields.push("cdp")
    fields.push("flagFormat")
    setField(fields[(fields.indexOf(field()) + delta + fields.length) % fields.length])
  }

  function changeMode(delta: number) {
    const current = modes.findIndex((mode) => mode.value === form.mode)
    setForm("mode", modes[(current + delta + modes.length) % modes.length].value)
    setError("")
  }

  function toggle(index: number) {
    const option = kickoffOptions[index]
    setSelected(index)
    setKickoff(option.key, !kickoff[option.key])
    setError("")
  }

  const configMode = () => step() === "config" && field() === "mode"
  const checklist = () => step() === "kickoff"
  Keymap.createLayer(() => ({
    mode: "modal",
    priority: 2,
    commands: [
      { bind: "return", title: "Lanjutkan setup", group: "Dialog", run: confirm },
      { bind: "escape", title: "Lewati langkah setup", group: "Dialog", run: skip },
      {
        bind: "ctrl+c",
        title: "Keluar dari setup",
        group: "Dialog",
        run: () => {
          if (!busy()) dialog.clear()
        },
      },
      ...(!busy() && (step() === "config" || checklist())
        ? [
            { bind: "down", title: "Baris berikutnya", group: "Dialog", run: () => move(1) },
            { bind: "up", title: "Baris sebelumnya", group: "Dialog", run: () => move(-1) },
            { bind: "tab", title: "Baris berikutnya", group: "Dialog", run: () => move(1) },
            { bind: "shift+tab", title: "Baris sebelumnya", group: "Dialog", run: () => move(-1) },
          ]
        : []),
      ...(!busy() && configMode()
        ? [
            { bind: "left", title: "Mode sebelumnya", group: "Dialog", run: () => changeMode(-1) },
            { bind: "right", title: "Mode berikutnya", group: "Dialog", run: () => changeMode(1) },
            { bind: "space", title: "Ganti mode", group: "Dialog", run: () => changeMode(1) },
          ]
        : []),
      ...(!busy() && checklist()
        ? [{ bind: "space", title: "Ubah pilihan", group: "Dialog", run: () => toggle(selected()) }]
        : []),
    ],
  }))

  const active = (key: Field) => !busy() && field() === key
  const marked = (name: string, focused: boolean) => `${focused ? "›" : " "} ${name}`
  const fieldColor = (focused: boolean) => (focused ? theme.text.formfield.focused : theme.text.formfield.base)

  function fieldInput(key: "url" | "cdp" | "flagFormat", label: string, placeholder: string) {
    return (
      <SetupInput
        label={marked(label, active(key))}
        active={active(key)}
        value={form[key]}
        placeholder={placeholder}
        onFocus={() => {
          if (!busy()) setField(key)
        }}
        onInput={(value) => {
          setForm(key, value)
          setError("")
        }}
      />
    )
  }

  createEffect(() => {
    const input = tokenInput()
    if (!input || input.isDestroyed) return
    if (step() === "config" && active("token")) input.focus()
    else input.blur()
  })

  const appendToken = (value: string) => {
    setForm("token", (token) => (token + value.replace(/[^\x21-\x7e]/gu, "")).slice(0, 4096))
    setError("")
  }

  return (
    <DialogLayout
      header={<DialogHeader title={titles[step()]} onClose={skip} />}
      footer={{
        actions: {
          secondary: busy() ? [] : [{ title: actions[step()].skip, key: "Esc", onTrigger: skip }],
          primary: busy() ? [] : [{ title: actions[step()].confirm, key: "Enter", onTrigger: confirm }],
        },
      }}
    >
      <box gap={1}>
        <Switch>
          <Match when={step() === "init"}>
            <text fg={theme.text.base} wrapMode="word">
              Folder ini belum diinisialisasi untuk CTF. Siapkan workspace FarCyse sekarang?
            </text>
          </Match>
          <Match when={step() === "config"}>
            <box gap={1}>
              {fieldInput("url", "URL Web Lomba", "https://contoh.org/")}
              <box
                onMouseUp={() => {
                  if (busy()) return
                  setField("mode")
                  changeMode(1)
                }}
              >
                <text fg={fieldColor(active("mode"))}>{marked("Mode Playwright MCP", active("mode"))}</text>
                <text marginLeft={2} fg={fieldColor(active("mode"))}>
                  {modes.find((mode) => mode.value === form.mode)?.label} · ←/→
                </text>
              </box>
              <Show when={form.mode === "extension"}>
                <box
                  ref={setTokenInput}
                  focusable
                  onMouseUp={() => {
                    if (!busy()) setField("token")
                  }}
                  onKeyDown={(event) => {
                    if (!active("token")) return
                    if (event.name === "backspace") {
                      setForm("token", (token) => token.slice(0, -1))
                    } else if (!event.ctrl && !event.super && !event.meta && /^[\x21-\x7e]$/u.test(event.sequence)) {
                      appendToken(event.sequence)
                    }
                  }}
                  onPaste={(event) => {
                    if (!active("token")) return
                    event.preventDefault()
                    appendToken(decodePasteBytes(event.bytes).trim())
                  }}
                >
                  <text fg={fieldColor(active("token"))}>{marked("Extension Token", active("token"))}</text>
                  <text marginLeft={2} wrapMode="none" fg={form.token ? fieldColor(active("token")) : theme.text.muted}>
                    {form.token ? "•".repeat(Math.min(24, form.token.length)) : "Opsional · ketik atau tempel"}
                  </text>
                </box>
              </Show>
              <Show when={form.mode === "cdp"}>{fieldInput("cdp", "CDP URL", "http://127.0.0.1:9222")}</Show>
              {fieldInput("flagFormat", "Format Flag", "CTF{...}")}
            </box>
          </Match>
          <Match when={step() === "doctor"}>
            <text fg={theme.text.base} wrapMode="word">
              Jalankan preflight check (WSL, Python venv, tools CTF, Playwright MCP)?
            </text>
          </Match>
          <Match when={step() === "report"}>
            <box>
              <For each={report()}>
                {(check) => (
                  <text fg={theme.text.base} wrapMode="word">
                    <span
                      style={{
                        fg:
                          check.status === "OK"
                            ? theme.text.feedback.success.base
                            : check.status === "WARN"
                              ? theme.text.feedback.warning.base
                              : theme.text.feedback.error.base,
                      }}
                    >
                      {check.status}
                    </span>
                    {"  "}
                    {check.label} · {check.detail}
                  </text>
                )}
              </For>
            </box>
            <text fg={theme.text.muted} wrapMode="word">
              .farcyse/doctor-report.json
            </text>
          </Match>
          <Match when={checklist()}>
            <box>
              <For each={kickoffOptions}>
                {(option, index) => (
                  <text
                    fg={fieldColor(index() === selected())}
                    wrapMode="word"
                    onMouseUp={() => {
                      if (!busy()) toggle(index())
                    }}
                  >
                    {marked(`${kickoff[option.key] ? "[x]" : "[ ]"} ${option.label}`, index() === selected())}
                  </text>
                )}
              </For>
            </box>
            <text fg={theme.text.muted} wrapMode="word">
              Spasi untuk memilih. Tinjau draf di chat sebelum mengirim.
            </text>
          </Match>
        </Switch>
        <Show when={busy()}>
          <Spinner color={theme.text.muted}>{busy()}</Spinner>
        </Show>
        <Show when={error()}>
          <text fg={theme.text.feedback.error.base} wrapMode="word">
            {error()}
          </text>
        </Show>
        <Show when={step() === "config" && !busy() && dimensions().height >= 23}>
          <text fg={theme.text.muted} wrapMode="word">
            Tab / ↑↓ untuk pindah. Semua field opsional.
          </text>
        </Show>
      </box>
    </DialogLayout>
  )
}

function SetupInput(props: {
  label: string
  active: boolean
  value: string
  placeholder: string
  onFocus: () => void
  onInput: (value: string) => void
}) {
  const theme = useTheme().surface("dialog")
  const [input, setInput] = createSignal<InputRenderable>()
  createEffect(() => {
    const editor = input()
    if (props.active) editor?.focus()
    else editor?.blur()
  })
  return (
    <box>
      <text fg={props.active ? theme.text.formfield.focused : theme.text.formfield.base}>{props.label}</text>
      <input
        ref={setInput}
        marginLeft={2}
        value={props.value}
        placeholder={props.placeholder}
        placeholderColor={theme.text.muted}
        textColor={theme.text.formfield.base}
        focusedTextColor={theme.text.formfield.focused}
        cursorColor={theme.text.formfield.focused}
        onMouseUp={props.onFocus}
        onInput={props.onInput}
      />
    </box>
  )
}
