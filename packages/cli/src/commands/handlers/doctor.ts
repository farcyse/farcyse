import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { isRecord } from "@opencode/util/record"
import type { DoctorSummary } from "@opencode/tui"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"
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
const libraries = ["pwntools", "capstone", "pyelftools", "unicorn", "Crypto", "z3"] as const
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

export default Runtime.handler(
  Commands.commands.doctor,
  Effect.fn("cli.doctor")(function* () {
    yield* Effect.tryPromise(() => runDoctor(process.cwd(), (text) => process.stdout.write(text)))
  }),
)

const paint = (code: number, text: string) =>
  process.stdout.isTTY && process.env.NO_COLOR === undefined ? `\x1b[${code}m${text}\x1b[0m` : text

const mark = (ok: boolean) => (ok ? paint(32, "✓") : paint(31, "✗"))

const exitCode = async (command: string, args: readonly string[]) => {
  try {
    return await Bun.spawn([command, ...args], { stdout: "ignore", stderr: "ignore", stdin: "ignore" }).exitCode
  } catch {
    return 1
  }
}

const capture = async (command: string, args: readonly string[]) => {
  let proc
  try {
    proc = Bun.spawn([command, ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" })
  } catch {
    return { code: 1, out: "could not start process" }
  }
  const [code, out, err] = await Promise.all([
    proc.exitCode,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  return { code, out: (out + err).trim() }
}

export async function runDoctor(directory: string, write: (text: string) => void = () => {}) {
  const checks: Check[] = []
  const binary = async (name: string, category = "tools") => {
    const found = Bun.which(name)
    checks.push({ name, ok: found !== null, detail: found ?? undefined, category })
    write(`  ${mark(found !== null)} ${name}${found ? `  ${found}` : ""}\n`)
    return found !== null
  }

  write("FarCyse doctor\n\nTools:\n")
  for (const tool of tools) await binary(tool)
  const wsl = await binary("wsl", "wsl")
  const kaliTmux = await binary("kali_tmux", "tools")

  const python3 = Bun.which("python3")
  const python = python3 ?? Bun.which("python")
  write("\nPython libraries:\n")
  if (python) {
    const version = await capture(python, ["--version"])
    const venv = process.env.VIRTUAL_ENV ?? ""
    checks.push({ name: "python-venv", ok: Boolean(venv), detail: venv || "VIRTUAL_ENV not set", category: "python" })
    write(`  ${mark(Boolean(venv))} python-venv${venv ? `  ${venv}` : "  VIRTUAL_ENV not set"}\n`)
    checks.push({ name: "python", ok: version.code === 0, detail: version.out || python, category: "python" })
  } else {
    checks.push({ name: "python-venv", ok: false, detail: "python not found", category: "python" })
    checks.push({ name: "python", ok: false, detail: "python3/python not found", category: "python" })
    write(`  ${mark(false)} python-venv  python not found\n`)
  }
  for (const name of libraries) {
    const module = name === "Crypto" ? "Crypto" : name
    const ok = python ? (await exitCode(python, ["-c", `import ${module}`])) === 0 : false
    const detail = python ? (python3 ? "python3" : "python") : "python3 not found"
    checks.push({ name, ok, detail, category: "python" })
    write(`  ${mark(ok)} ${name}  (${detail})\n`)
  }
  const pyewf = python ? (await exitCode(python, ["-c", "import pyewf"])) === 0 : false
  checks.push({ name: "pyewf", ok: pyewf, detail: python ? "python" : "python3 not found", category: "python" })
  write(`  ${mark(pyewf)} pyewf  (${python ? "python" : "python3 not found"})\n`)

  write("\nWindows OCR:\n")
  const ocr = await windowsOcrAvailable()
  checks.push({ name: "windows-ocr", ok: ocr.ok, detail: ocr.detail, category: "ocr" })
  write(`  ${mark(ocr.ok)} windows-ocr${ocr.detail ? `  ${ocr.detail}` : ""}\n`)

  write("\nWorkspace configuration:\n")
  for (const check of await doctorConfigChecks(directory)) {
    checks.push(check)
    write(`  ${mark(check.ok)} ${check.name}  ${check.detail}\n`)
  }

  if (wsl) {
    write(`\nWSL (${distro}):\n`)
    const wslPath = Bun.which("wsl")!
    const distros = await capture(wslPath, ["-l", "-q"])
    const distroList = distros.out
      .split(/\r?\n/)
      .map((line) => line.replace(/\0/g, "").trim())
      .filter(Boolean)
    const hasDistro = distros.code === 0 && distroList.some((item) => item.toLowerCase() === distro.toLowerCase())
    checks.push({
      name: `wsl-distro:${distro}`,
      ok: hasDistro,
      detail: distroList.join(", ") || distros.out || "unavailable",
      category: "wsl",
    })
    write(`  ${mark(hasDistro)} distro ${distro}${distroList.length ? `  (${distroList.join(", ")})` : ""}\n`)
    const wslTools = [...new Set([...tools.filter((t) => t !== "docker"), ...wslPackages])]
    for (const tool of wslTools) {
      const ok =
        (await exitCode(wslPath, [
          "-d",
          distro,
          "--",
          "sh",
          "-lc",
          `command -v ${tool} >/dev/null 2>&1 || dpkg -s ${tool} >/dev/null 2>&1`,
        ])) === 0
      checks.push({ name: `wsl:${tool}`, ok, category: "wsl" })
      write(`  ${mark(ok)} ${tool}  (wsl)\n`)
    }
    const wslPyewf =
      (await exitCode(wslPath, ["-d", distro, "--", "sh", "-lc", "python3 -c 'import pyewf' >/dev/null 2>&1"])) === 0
    checks.push({ name: "wsl:pyewf", ok: wslPyewf, category: "wsl" })
    write(`  ${mark(wslPyewf)} pyewf  (wsl)\n`)
  }

  write(`\nSummary:\n  ${mark(kaliTmux)} kali_tmux${kaliTmux ? "" : "  (not found)"}\n  ${mark(Boolean(Bun.which("docker")))} docker${Bun.which("docker") ? "" : "  (not found)"}\n`)
  await writeReport(directory, checks)
  write("\nReport: .farcyse/doctor-report.json\n")
  return checks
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
  return { ok: result.code === 0 && result.out.includes("ok"), detail: result.out || "unavailable" }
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
  const args = Array.isArray(browser?.command)
    ? browser.command.filter((arg): arg is string => typeof arg === "string")
    : []
  const mode = detectPlaywrightMcpMode(args)
  const platform = isRecord(config.platform) ? config.platform : undefined
  const url = platform?.base_url
  const urlValid = typeof url === "string" && setupUrlValid(url)
  return [
    {
      name: "playwright-mcp-mode",
      ok: mode.ok,
      detail: !project
        ? "farcyse.json tidak dapat dibaca"
        : !browser
          ? "Belum dikonfigurasi"
          : browser.disabled === true
            ? `${mode.mode} · belum diaktifkan`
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
      .filter((check) => check.category === "playwright" || check.category === "platform")
      .map((check): DoctorSummary => ({
        label: check.category === "playwright" ? "Playwright MCP" : "URL lomba",
        status: check.ok ? "OK" : "WARN",
        detail: check.detail ?? "",
      })),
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
