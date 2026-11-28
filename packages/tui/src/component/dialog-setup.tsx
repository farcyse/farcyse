import { BoxRenderable, InputRenderable, decodePasteBytes } from "@opentui/core"
import { useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js"
import { createStore } from "solid-js/store"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import { DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { Spinner } from "./spinner"
import {
  kickoffDefaults,
  setupBack,
  setupStart,
  setupTransition,
  type DoctorSummary,
  type KickoffOptions,
  type LightpandaDetection,
  type SetupForm,
  type SetupStep,
  type SetupWizard,
} from "./setup"

const kickoffOptions = [
  { key: "localReadiness", label: "Prep Internal" },
  { key: "publicRules", label: "Web Recon" },
  { key: "autoWatch", label: "Auto-Watch (Start & Gelombang Baru)" },
  { key: "autoSync", label: "Auto-Sync & Triage" },
  { key: "autoSubmit", label: "Auto-Submit" },
  { key: "autoWriteup", label: "Auto-Writeup" },
] as const

const fields = ["url", "token", "flagFormat", "skill"] as const
type Field = (typeof fields)[number]

const titles = {
  load: "Setup FarCyse",
  init: "1/5  Workspace",
  lightpanda: "2/5  Lightpanda MCP",
  config: "3/5  Lomba dan Playwright",
  doctor: "4/5  Doctor",
  report: "4/5  Hasil Doctor",
  kickoff: "5/5  Mode Kickoff Agen",
  closed: "",
}

const actions = {
  load: { confirm: "Coba lagi", skip: "Masuk Chat" },
  init: { confirm: "Inisialisasi", skip: "Masuk Chat" },
  lightpanda: { confirm: "Lanjut", skip: "Lewati" },
  config: { confirm: "Simpan & Lanjut", skip: "Lewati" },
  doctor: { confirm: "Jalankan Doctor", skip: "Lewati" },
  report: { confirm: "Lanjut ke Kickoff", skip: "Masuk Chat" },
  kickoff: { confirm: "Siapkan Draf", skip: "Masuk Chat" },
  closed: { confirm: "", skip: "" },
}

export function DialogSetup(props: { directory: string; service: SetupWizard; onKickoff: (draft: string) => void }) {
  const dialog = useDialog()
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const theme = useTheme().surface("dialog")
  const [start, setStart] = createSignal<ReturnType<typeof setupStart>>("config")
  const [step, setStep] = createSignal<SetupStep | "load">("load")
  const [initialized, setInitialized] = createSignal(false)
  const [busy, setBusy] = createSignal("")
  const [error, setError] = createSignal("")
  const [report, setReport] = createSignal<DoctorSummary[]>()
  const [field, setField] = createSignal<Field>("url")
  const [selected, setSelected] = createSignal(0)
  const [form, setForm] = createStore<SetupForm>({
    url: "",
    token: "",
    flagFormat: "",
    skill: "",
    lightpanda: "skip",
  })
  const [kickoff, setKickoff] = createStore<KickoffOptions>({
    ...kickoffDefaults,
  })
  const [lightpanda, setLightpanda] = createSignal<LightpandaDetection>()
  const [lightpandaChoice, setLightpandaChoice] = createSignal(0)
  let closed = false
  const [tokenInput, setTokenInput] = createSignal<BoxRenderable>()
  const [tokenCursor, setTokenCursor] = createSignal(0)

  onCleanup(() => {
    closed = true
  })

  function advance(action: "next" | "skip") {
    const current = step()
    setError("")
    const next = current === "load" ? "closed" : setupTransition(current, action)
    if (next === "closed") return dialog.clear()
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

  function lightpandaOptions() {
    const detected = lightpanda()
    if (!detected) return []
    if (detected.installed) return [{ key: "keep" as const, label: "Gunakan Lightpanda terdeteksi" }]
    if (detected.wsl && detected.docker)
      return [
        { key: "wsl" as const, label: "Pasang via WSL (default)" },
        { key: "docker" as const, label: "Pasang via Docker" },
        { key: "skip" as const, label: "Lewati" },
      ]
    if (detected.wsl)
      return [
        { key: "wsl" as const, label: "Pasang via WSL" },
        { key: "skip" as const, label: "Lewati" },
      ]
    if (detected.docker)
      return [
        { key: "docker" as const, label: "Pasang via Docker" },
        { key: "skip" as const, label: "Lewati" },
      ]
    return [
      { key: "wsl" as const, label: "Saya akan pakai WSL" },
      { key: "docker" as const, label: "Saya akan pakai Docker" },
      { key: "skip" as const, label: "Lewati" },
    ]
  }

  function lightpandaStatus() {
    const detected = lightpanda()
    if (!detected) return "Mendeteksi Lightpanda…"
    if (detected.installed)
      return `Lightpanda terdeteksi (${detected.runtime}${detected.path ? ` · ${detected.path}` : ""}). MCP akan didaftarkan otomatis.`
    if (detected.wsl || detected.docker)
      return `Lightpanda belum terdeteksi. Runtime tersedia: ${[detected.wsl ? "WSL" : "", detected.docker ? "Docker" : ""].filter(Boolean).join(" dan ")}.`
    return "Lightpanda belum terdeteksi dan WSL/Docker belum tersedia. Pilih runtime yang ingin disiapkan, atau lewati."
  }

  function applyLightpanda(result: LightpandaDetection) {
    setLightpanda(result)
    setLightpandaChoice(0)
    setForm("lightpanda", result.installed ? (result.runtime ?? "skip") : "skip")
  }

  function detectLightpandaStep() {
    const service = props.service.lightpanda
    if (!service) {
      setStep("config")
      return
    }
    run(
      "Mendeteksi Lightpanda…",
      () => service.detect(),
      (result) => {
        applyLightpanda(result)
        setStep("lightpanda")
      },
      "Deteksi Lightpanda gagal.",
    )
  }

  function load() {
    run(
      "Membaca workspace…",
      () => props.service.load(props.directory),
      (result) => {
        const first = setupStart(result.exists)
        setStart(first)
        setForm(result.form)
        setTokenCursor(result.form.token.length)
        if (result.kickoff) setKickoff(result.kickoff)
        setLightpanda(undefined)
        setLightpandaChoice(0)
        if (first === "config") return detectLightpandaStep()
        setStep(first)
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
        if (initialized()) return detectLightpandaStep()
        return run(
          "Menginisialisasi workspace…",
          () => props.service.initialize(props.directory),
          () => {
            setInitialized(true)
            detectLightpandaStep()
          },
          "Workspace gagal diinisialisasi.",
        )
      case "lightpanda": {
        const detected = lightpanda()
        const options = lightpandaOptions()
        const choice = options[lightpandaChoice()]?.key
        if (!detected || !choice) return
        if (detected.installed || choice === "skip") {
          if (choice === "skip") setForm("lightpanda", "skip")
          return advance("next")
        }
        if (detected.state === "needs_runtime_setup") {
          setForm("lightpanda", "skip")
          return advance("next")
        }
        if (choice !== "wsl" && choice !== "docker") return
        const runtime = choice
        const service = props.service.lightpanda
        if (!service) return advance("next")
        return run(
          "Memasang Lightpanda…",
          () => service.install(runtime),
          (result) => {
            setForm("lightpanda", result.runtime)
            advance("next")
          },
          "Instalasi Lightpanda gagal.",
        )
      }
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
        if (!kickoffOptions.some((option) => kickoff[option.key])) {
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

  const backStep = () => {
    const current = step()
    if (current === "load" || busy()) return
    return setupBack(current, start(), report() !== undefined)
  }

  function back() {
    const next = backStep()
    if (!next) return
    setError("")
    setStep(next)
  }

  function move(delta: number) {
    if (step() === "kickoff") return setSelected((i) => (i + delta + kickoffOptions.length) % kickoffOptions.length)
    if (step() === "lightpanda") {
      const count = lightpandaOptions().length
      if (count) setLightpandaChoice((i) => (i + delta + count) % count)
      return
    }
    if (step() !== "config") return
    setField(fields[(fields.indexOf(field()) + delta + fields.length) % fields.length])
  }

  function toggle(index: number) {
    const option = kickoffOptions[index]
    setSelected(index)
    setKickoff(option.key, !kickoff[option.key])
    setError("")
  }

  const checklist = () => step() === "kickoff"
  const lightpandaStep = () => step() === "lightpanda"
  const backAction = { title: "Kembali", key: "Ctrl+B", onTrigger: back }
  Keymap.createLayer(() => ({
    mode: "modal",
    priority: 2,
    commands: [
      {
        bind: "return",
        title: "Lanjutkan setup",
        group: "Dialog",
        run: confirm,
      },
      {
        bind: "escape",
        title: "Lewati langkah setup",
        group: "Dialog",
        run: skip,
      },
      ...(backStep()
        ? [
            {
              bind: "ctrl+b",
              title: backAction.title,
              group: "Dialog",
              run: back,
            },
          ]
        : []),
      {
        bind: "ctrl+c",
        title: "Keluar dari setup",
        group: "Dialog",
        run: () => {
          if (!busy()) dialog.clear()
        },
      },
      ...(!busy() && (step() === "config" || checklist() || lightpandaStep())
        ? [
            {
              bind: "down",
              title: "Baris berikutnya",
              group: "Dialog",
              run: () => move(1),
            },
            {
              bind: "up",
              title: "Baris sebelumnya",
              group: "Dialog",
              run: () => move(-1),
            },
            {
              bind: "tab",
              title: "Baris berikutnya",
              group: "Dialog",
              run: () => move(1),
            },
            {
              bind: "shift+tab",
              title: "Baris sebelumnya",
              group: "Dialog",
              run: () => move(-1),
            },
          ]
        : []),
      ...(!busy() && checklist()
        ? [
            {
              bind: "space",
              title: "Ubah pilihan",
              group: "Dialog",
              run: () => toggle(selected()),
            },
          ]
        : []),
    ],
  }))

  const active = (key: Field) => !busy() && field() === key
  const marked = (name: string, focused: boolean) => `${focused ? "›" : " "} ${name}`
  const fieldColor = (focused: boolean) => (focused ? theme.text.formfield.focused : theme.text.formfield.base)

  function fieldInput(key: Exclude<Field, "token">, label: string, placeholder: string) {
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

  function editToken(from: number, to: number, value = "") {
    const available = 4096 - form.token.length + to - from
    const text = value.replace(/[^\x21-\x7e]/gu, "").slice(0, available)
    setForm("token", (token) => token.slice(0, from) + text + token.slice(to))
    setTokenCursor(from + text.length)
    setError("")
  }

  const maskedToken = () => {
    if (!form.token) return "Opsional · kosongkan untuk lewati"
    if (!active("token")) return "•".repeat(Math.min(24, form.token.length))
    const cursor = tokenCursor()
    const start = Math.max(0, cursor - 18)
    const end = Math.min(form.token.length, start + 24)
    return "•".repeat(cursor - start) + "│" + "•".repeat(end - cursor)
  }

  return (
    <DialogLayout
      header={<DialogHeader title={titles[step()]} onClose={skip} />}
      footer={{
        actions: {
          secondary: busy()
            ? []
            : [...(backStep() ? [backAction] : []), { title: actions[step()].skip, key: "Esc", onTrigger: skip }],
          primary: busy()
            ? []
            : [
                {
                  title: step() === "init" && initialized() ? "Lanjut" : actions[step()].confirm,
                  key: "Enter",
                  onTrigger: confirm,
                },
              ],
        },
      }}
    >
      <box gap={1}>
        <Switch>
          <Match when={step() === "init"}>
            <text fg={theme.text.base} wrapMode="word">
              {initialized()
                ? "Workspace FarCyse sudah siap."
                : "Folder ini belum diinisialisasi untuk CTF. Siapkan workspace FarCyse sekarang?"}
            </text>
          </Match>
          <Match when={lightpandaStep()}>
            <box gap={1}>
              <text fg={theme.text.base} wrapMode="word">
                {lightpandaStatus()}
              </text>
              <Show when={lightpanda()?.state === "needs_runtime_setup"}>
                <text fg={theme.text.muted} wrapMode="word">
                  Jika memilih WSL: jalankan wsl --install, reboot jika diminta, lalu buka ulang setup. Jika memilih
                  Docker: install Docker Desktop/Engine lalu pastikan docker info berhasil.
                </text>
              </Show>
              <box>
                <For each={lightpandaOptions()}>
                  {(option, index) => (
                    <text
                      fg={fieldColor(index() === lightpandaChoice())}
                      wrapMode="word"
                      onMouseUp={() => {
                        if (!busy()) setLightpandaChoice(index())
                      }}
                    >
                      {marked(option.label, index() === lightpandaChoice())}
                    </text>
                  )}
                </For>
              </box>
              <text fg={theme.text.muted} wrapMode="word">
                Lightpanda MCP memakai LIGHTPANDA_DISABLE_TELEMETRY=true dan tools goto,tree,markdown,click,fill,evaluate.
              </text>
            </box>
          </Match>
          <Match when={step() === "config"}>
            <box gap={1}>
              {fieldInput("url", "URL Web Lomba", "https://contoh.org/")}
              <box
                ref={setTokenInput}
                focusable
                onMouseUp={() => {
                  if (!busy()) setField("token")
                }}
                onKeyDown={(event) => {
                  if (!active("token") || event.ctrl || event.super || event.meta) return
                  const cursor = tokenCursor()
                  if (event.name === "left") return setTokenCursor(Math.max(0, cursor - 1))
                  if (event.name === "right") return setTokenCursor(Math.min(form.token.length, cursor + 1))
                  if (event.name === "backspace" && cursor > 0) return editToken(cursor - 1, cursor)
                  if (/^[\x21-\x7e]$/u.test(event.sequence)) editToken(cursor, cursor, event.sequence)
                }}
                onPaste={(event) => {
                  if (!active("token")) return
                  event.preventDefault()
                  editToken(tokenCursor(), tokenCursor(), decodePasteBytes(event.bytes).trim())
                }}
              >
                <text fg={fieldColor(active("token"))}>{marked("Playwright Extension Token", active("token"))}</text>
                <text marginLeft={2} wrapMode="word" fg={form.token ? fieldColor(active("token")) : theme.text.muted}>
                  {maskedToken()}
                </text>
              </box>
              {fieldInput("flagFormat", "Format Flag", "CTF{...}")}
              {fieldInput("skill", "Skill Pribadi", "Path folder/file SKILL.md atau catatan singkat (opsional)")}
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
        <Show when={lightpandaStep() && !busy()}>
          <text fg={theme.text.muted} wrapMode="word">
            Tab / ↑↓ untuk memilih. Enter untuk lanjut.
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
