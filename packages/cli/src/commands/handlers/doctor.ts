import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { isRecord } from "@opencode/util/record"
import type { DoctorSummary } from "@opencode/tui"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"
import { detectLightpanda } from "../../services/lightpanda"
import { readSetupProject, setupPlaywright, setupUrlValid } from "../../services/setup"

const tools = [
  "7z",
  "binwalk",
  "file",
  "strings",
  "objdump",
  "readelf",
  "tshark",
  "exiftool",
  "fls",
  "icat",
  "blkls",
  "mmls",
  "fsstat",
  "vol3",
  "gdb",
  "jq",
  "python3",
  "tesseract",
  "sleuthkit",
  "docker",
] as const
const libraries = {
  pwntools: "pwnlib",
  capstone: "capstone",
  pyelftools: "elftools",
  unicorn: "unicorn",
  Crypto: "Crypto",
  z3: "z3",
  pyewf: "pyewf",
}
const wslPackages = [
  "file",
  "strings",
  "objdump",
  "readelf",
  "binwalk",
  "exiftool",
  "sleuthkit",
  "fls",
  "icat",
  "blkls",
  "mmls",
  "fsstat",
  "ewf-tools",
  "libewf-tools",
  "python3-pyewf",
  "tesseract-ocr",
  "gdb",
  "docker.io",
] as const
const distro = "Ubuntu"

type Check = { name: string; ok: boolean; detail?: string; category: string }
type CommandResult = { code: number; stdout: string; stderr: string }
type RunCommand = (args: readonly string[]) => Promise<CommandResult>

export default Runtime.handler(
  Commands.commands.doctor,
  Effect.fn("cli.doctor")(function* () {
    yield* Effect.tryPromise(() => runDoctor(process.cwd(), (text) => process.stdout.write(text)))
  }),
)

const paint = (code: number, text: string) =>
  process.stdout.isTTY && process.env.NO_COLOR === undefined ? `\x1b[${code}m${text}\x1b[0m` : text

const mark = (ok: boolean) => (ok ? paint(32, "✓") : paint(31, "✗"))

function decodeOutput(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer)
  // wsl.exe lists distro names in UTF-16LE even when the child commands emit UTF-8.
  return new TextDecoder(bytes.includes(0) ? "utf-16le" : "utf-8").decode(bytes).trim()
}

async function capture(command: string, args: readonly string[]): Promise<CommandResult> {
  let proc
  try {
    proc = Bun.spawn([command, ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" })
  } catch {
    return { code: 1, stdout: "", stderr: "could not start process" }
  }
  const [code, out, err] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).arrayBuffer(),
  ])
  return { code, stdout: decodeOutput(out), stderr: decodeOutput(err) }
}

export async function runDoctor(directory: string, write: (text: string) => void = () => {}) {
  const checks: Check[] = []
  const append = (check: Check) => {
    checks.push(check)
    write(`  ${mark(check.ok)} ${check.name}${check.detail ? `  ${check.detail}` : ""}\n`)
  }
  const binary = (name: string, category = "tools", executable = name) => {
    const found = Bun.which(executable)
    append({ name, ok: found !== null, detail: found ?? undefined, category })
    return found
  }

  write("FarCyse doctor\n\nTools:\n")
  for (const tool of tools) binary(tool)
  const wsl = binary("wsl", "wsl", process.platform === "win32" ? "wsl.exe" : "wsl")
  const kaliTmux = Boolean(binary("kali_tmux"))
  const wslResult = wsl ? await doctorWslChecks((args) => capture(wsl, args)) : undefined
  const python = Bun.which("python3") ?? Bun.which("python")
  const pythonChecks =
    wslResult?.python ??
    (await doctorPythonChecks((args) => capture(args[0], args.slice(1)), python, process.env.VIRTUAL_ENV))
  write(wslResult?.python ? `\nPython libraries (WSL ${distro}):\n` : "\nPython libraries:\n")
  pythonChecks.forEach(append)

  if (wslResult) {
    write(`\nWSL (${distro}):\n`)
    wslResult.tools.forEach(append)
  }

  write("\nWindows OCR:\n")
  const ocr = await windowsOcrAvailable()
  append({ name: "windows-ocr", ...ocr, category: "ocr" })

  write("\nLightpanda:\n")
  const lightpanda = await detectLightpanda()
  append({
    name: "lightpanda",
    ok: lightpanda.installed,
    detail: lightpanda.installed
      ? `${lightpanda.runtime}${lightpanda.path ? ` · ${lightpanda.path}` : ""}`
      : lightpanda.state,
    category: "lightpanda",
  })

  write("\nWorkspace configuration:\n")
  for (const check of await doctorConfigChecks(directory)) append(check)
  const docker = Bun.which("docker")
  write(
    `\nSummary:\n  ${mark(kaliTmux)} kali_tmux${kaliTmux ? "" : "  (not found)"}\n  ${mark(Boolean(docker))} docker${docker ? "" : "  (not found)"}\n`,
  )
  await writeReport(directory, checks)
  write("\nReport: .farcyse/doctor-report.json\n")
  return checks
}

export async function doctorWslChecks(run: RunCommand): Promise<{ tools: Check[]; python?: Check[] }> {
  const distros = await run(["--list", "--quiet"])
  const distroList = distros.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const hasDistro = distros.code === 0 && distroList.some((name) => name.toLowerCase() === distro.toLowerCase())
  const check = {
    name: `wsl-distro:${distro}`,
    ok: hasDistro,
    detail: distroList.join(", ") || distros.stderr || "unavailable",
    category: "wsl",
  }
  if (!hasDistro) return { tools: [check] }

  const linux = (args: readonly string[]) => run(["-d", distro, "--", ...args])
  const names = [...new Set([...tools.filter((tool) => tool !== "docker"), ...wslPackages])]
  const [executables, home] = await Promise.all([linux(["which", ...names]), linux(["printenv", "HOME"])])
  const available = new Set(
    executables.stdout
      .split(/\r?\n/)
      .filter((line) => line.startsWith("/"))
      .map((line) => path.posix.basename(line)),
  )
  const missing = names.filter((name) => !available.has(name))
  if (missing.length) {
    // dpkg can exit nonzero for the missing packages while still reporting installed packages on stdout.
    const packages = await linux(["dpkg", "--status", ...missing])
    for (const stanza of packages.stdout.split(/\r?\n\r?\n/)) {
      const name = /^Package: (\S+)$/m.exec(stanza)?.[1]
      if (name && /^Status: install ok installed$/m.test(stanza)) available.add(name)
    }
  }
  const venv =
    home.code === 0 && path.posix.isAbsolute(home.stdout) ? path.posix.join(home.stdout, "ctf-venv") : undefined
  const python = await doctorPythonChecks(linux, venv ? path.posix.join(venv, "bin", "python") : null, venv)
  return {
    tools: [check, ...names.map((name) => ({ name: `wsl:${name}`, ok: available.has(name), category: "wsl" }))],
    python,
  }
}

async function doctorPythonChecks(run: RunCommand, python: string | null, venv?: string): Promise<Check[]> {
  const version = python ? await run([python, "--version"]) : undefined
  const usable = version?.code === 0
  const discovered =
    usable && python
      ? await run([
          python,
          "-I",
          "-c",
          "from importlib.util import find_spec; import sys; print(*[name for name in sys.argv[1:] if find_spec(name)])",
          ...Object.values(libraries),
        ])
      : undefined
  const modules = new Set(discovered?.code === 0 ? discovered.stdout.split(/\s+/) : [])
  return [
    { name: "python-venv", ok: usable && !!venv, detail: venv || "VIRTUAL_ENV not set", category: "python" },
    {
      name: "python",
      ok: usable,
      detail: usable ? ((version.stdout || version.stderr || python) ?? undefined) : (python ?? "Python not found"),
      category: "python",
    },
    ...Object.entries(libraries).map(([name, module]) => ({
      name,
      ok: modules.has(module),
      detail: python ?? "Python not found",
      category: "python",
    })),
  ]
}

async function windowsOcrAvailable() {
  if (process.platform !== "win32") return { ok: false, detail: "non-Windows host" }
  const script = [
    "try {",
    "[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime] > $null",
    "$langs=[Windows.Globalization.Language]::new('en-US')",
    "$engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($langs)",
    "if ($engine -ne $null) { 'ok' } else { 'no-engine' }",
    "} catch { $_.Exception.Message }",
  ].join("; ")
  const result = await capture("powershell.exe", ["-NoProfile", "-Command", script])
  return { ok: result.code === 0 && result.stdout === "ok", detail: result.stdout || result.stderr || "unavailable" }
}

export function detectPlaywrightMcpMode(args: readonly string[]) {
  const hasFlag = (flag: string) => args.some((arg) => arg === flag || arg.startsWith(flag + "="))
  const ext = hasFlag("--extension")
  const cdp = hasFlag("--cdp-endpoint")
  const persistent = hasFlag("--user-data-dir") || args.includes("--isolated=false") || hasFlag("--persistent")
  const modes = [ext ? "extension" : null, cdp ? "cdp-endpoint" : null, persistent ? "persistent" : null].filter(
    (v): v is string => Boolean(v),
  )
  if (modes.length === 0)
    return { ok: false, mode: "unknown", detail: "no --extension, --cdp-endpoint, or persistent profile flag detected" }
  if (modes.length > 1) return { ok: false, mode: modes.join("+"), detail: `ambiguous (${modes.join(", ")})` }
  const mode = modes[0]
  if (mode === "cdp-endpoint") {
    return {
      ok: true,
      mode,
      detail:
        "--cdp-endpoint (WARNING: ensure endpoint points to an intentional logged-in browser session; blank/default profile can leak or miss auth)",
    }
  }
  return { ok: true, mode, detail: `--${mode === "extension" ? "extension" : "persistent"}` }
}

export async function doctorConfigChecks(directory: string): Promise<Check[]> {
  const project = await readSetupProject(directory).catch(() => undefined)
  const config = project?.config ?? {}
  const browser = setupPlaywright(config)
  const mode = detectPlaywrightMcpMode(browser?.command ?? [])
  const platform = isRecord(config.platform) ? config.platform : undefined
  const url = platform?.base_url
  const urlValid = typeof url === "string" && setupUrlValid(url)
  return [
    {
      name: "playwright-mcp-mode",
      ok: mode.ok && !browser?.disabled,
      detail: !project
        ? "farcyse.json tidak dapat dibaca"
        : !browser
          ? "Belum dikonfigurasi"
          : browser.type === "remote"
            ? "Server jarak jauh"
            : browser.disabled && mode.ok
              ? `${mode.mode} · nonaktif`
              : mode.detail,
      category: "playwright",
    },
    {
      name: "platform-url",
      ok: urlValid,
      detail: !project
        ? "farcyse.json tidak dapat dibaca"
        : urlValid
          ? "Format URL valid"
          : url === undefined || url === ""
            ? "URL belum diisi"
            : "Format URL tidak valid",
      category: "platform",
    },
  ]
}

export function summarizeDoctor(checks: readonly Check[]): DoctorSummary[] {
  return [
    ...[
      { label: "WSL", category: "wsl" },
      { label: "Python dan venv", category: "python" },
      { label: "Tools CTF", category: "tools" },
    ].map(({ label, category }): DoctorSummary => {
      const group = checks.filter((check) => check.category === category)
      const passed = group.filter((check) => check.ok).length
      return {
        label,
        status: group.some((check) => check.name === "python" && !check.ok)
          ? "FAIL"
          : passed === group.length
            ? "OK"
            : "WARN",
        detail: `${passed}/${group.length} lolos`,
      }
    }),
    ...checks
      .filter(
        (check) =>
          check.category === "playwright" || check.category === "platform" || check.category === "lightpanda",
      )
      .map(
        (check): DoctorSummary => ({
          label:
            check.category === "playwright"
              ? "Playwright MCP"
              : check.category === "platform"
                ? "URL lomba"
                : "Lightpanda",
          status: check.ok ? "OK" : "WARN",
          detail: check.detail ?? "",
        }),
      ),
  ]
}

async function writeReport(directory: string, checks: Check[]) {
  const report = {
    ts: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    checks,
    ok: checks.filter((c) => c.ok).length,
    total: checks.length,
  }
  const dir = path.join(directory, ".farcyse")
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, "doctor-report.json"), JSON.stringify(report, null, 2) + "\n")
}
