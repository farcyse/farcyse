import { existsSync } from "node:fs"
import { chmod, mkdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

export type LightpandaRuntime = "wsl" | "docker" | "native"

export type LightpandaDetection = {
  installed: boolean
  runtime?: LightpandaRuntime
  command?: string[]
  path?: string
  wsl: boolean
  docker: boolean
  state:
    | "already_installed"
    | "can_install_via_wsl"
    | "can_install_via_docker"
    | "needs_runtime_setup"
}

type CommandResult = { code: number; stdout: string; stderr: string }
type RunCommand = (command: string, args: readonly string[]) => Promise<CommandResult>

const telemetry = "LIGHTPANDA_DISABLE_TELEMETRY"

export function lightpandaMcpServer(runtime: LightpandaRuntime, command?: string[]) {
  const base =
    runtime === "docker"
      ? [
          "docker",
          "run",
          "-i",
          "--rm",
          "-e",
          `${telemetry}=true`,
          "lightpanda/browser",
          "mcp",
        ]
      : runtime === "wsl"
        ? ["wsl.exe", "--", command?.[0] ?? "lightpanda", "mcp"]
        : [command?.[0] ?? "lightpanda", "mcp"]
  return {
    type: "local" as const,
    command: [...base, "--tools", "goto,tree,markdown,click,fill,evaluate"],
    disabled: false,
    protocol: "legacy" as const,
    environment: { [telemetry]: "true" },
  }
}

export async function detectLightpanda(run: RunCommand = capture): Promise<LightpandaDetection> {
  if (process.platform === "win32") return detectWindows(run)
  return detectUnix(run)
}

async function detectUnix(run: RunCommand): Promise<LightpandaDetection> {
  const native = await findNative(run)
  if (native) {
    return { installed: true, runtime: "native", command: [native], path: native, wsl: false, docker: false, state: "already_installed" }
  }
  const docker = await hasDocker(run)
  if (docker && (await hasDockerImage(run))) {
    return { installed: true, runtime: "docker", command: ["docker"], wsl: false, docker: true, state: "already_installed" }
  }
  return {
    installed: false,
    wsl: false,
    docker,
    state: docker ? "can_install_via_docker" : "needs_runtime_setup",
  }
}

async function detectWindows(run: RunCommand): Promise<LightpandaDetection> {
  const [wsl, docker] = await Promise.all([hasWsl(run), hasDocker(run)])

  if (wsl) {
    const found = await wslWhich(run, "lightpanda")
    if (found) {
      return {
        installed: true,
        runtime: "wsl",
        command: ["wsl.exe", "--", found],
        path: found,
        wsl: true,
        docker,
        state: "already_installed",
      }
    }
    const home = await wslHome(run)
    const bin = home ? path.posix.join(home, ".farcyse", "bin", "lightpanda") : undefined
    if (bin && (await wslExists(run, bin))) {
      return {
        installed: true,
        runtime: "wsl",
        command: ["wsl.exe", "--", bin],
        path: bin,
        wsl: true,
        docker,
        state: "already_installed",
      }
    }
  }

  if (docker && (await hasDockerImage(run))) {
    return { installed: true, runtime: "docker", command: ["docker"], wsl, docker: true, state: "already_installed" }
  }

  return {
    installed: false,
    wsl,
    docker,
    state: wsl ? "can_install_via_wsl" : docker ? "can_install_via_docker" : "needs_runtime_setup",
  }
}

export async function installLightpanda(runtime: "wsl" | "docker" | "native", run: RunCommand = capture) {
  if (runtime === "docker") {
    const result = await run("docker", ["pull", "lightpanda/browser"])
    if (result.code !== 0) throw new Error(result.stderr || result.stdout || "docker pull lightpanda/browser gagal")
    return { runtime, command: ["docker"] as string[] }
  }

  if (runtime === "wsl") {
    const home = await wslHome(run)
    if (!home) throw new Error("Tidak dapat menentukan HOME di WSL")
    const dir = path.posix.join(home, ".farcyse", "bin")
    const bin = path.posix.join(dir, "lightpanda")
    const script = [
      `mkdir -p ${shQuote(dir)}`,
      `curl -fsSL -o ${shQuote(bin)} ${shQuote(lightpandaUrl("linux"))}`,
      `chmod +x ${shQuote(bin)}`,
    ].join(" && ")
    const result = await run("wsl.exe", ["--", "bash", "-lc", script])
    if (result.code !== 0) throw new Error(result.stderr || result.stdout || "Instalasi Lightpanda di WSL gagal")
    return { runtime, command: ["wsl.exe", "--", bin] as string[], path: bin }
  }

  const dir = path.join(os.homedir(), ".farcyse", "bin")
  const bin = path.join(dir, process.platform === "win32" ? "lightpanda.exe" : "lightpanda")
  await mkdir(dir, { recursive: true })
  const url = lightpandaUrl(process.platform === "darwin" ? "darwin" : "linux")
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Gagal mengunduh Lightpanda: ${response.status}`)
  await Bun.write(bin, response)
  if (process.platform !== "win32") await chmod(bin, 0o755)
  return { runtime, command: [bin] as string[], path: bin }
}

function lightpandaUrl(platform: "linux" | "darwin") {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64"
  const ext = platform === "darwin" ? "macos" : "linux"
  return `https://github.com/lightpanda-io/browser/releases/latest/download/lightpanda-${arch}-${ext}`
}

async function findNative(run: RunCommand) {
  const fromPath = Bun.which("lightpanda")
  if (fromPath) return fromPath
  const home = path.join(os.homedir(), ".farcyse", "bin", process.platform === "win32" ? "lightpanda.exe" : "lightpanda")
  if (existsSync(home)) return home
  const result = await run("lightpanda", ["--version"])
  if (result.code === 0) return "lightpanda"
  return
}

async function hasDocker(run: RunCommand) {
  const result = await run("docker", ["info"])
  return result.code === 0
}

async function hasDockerImage(run: RunCommand) {
  const result = await run("docker", ["image", "inspect", "lightpanda/browser"])
  return result.code === 0
}

async function hasWsl(run: RunCommand) {
  const result = await run("wsl.exe", ["--status"])
  if (result.code === 0) return true
  const list = await run("wsl.exe", ["--list", "--quiet"])
  return list.code === 0 && list.stdout.trim().length > 0
}

async function wslWhich(run: RunCommand, name: string) {
  const result = await run("wsl.exe", ["--", "sh", "-lc", `command -v ${shQuote(name)}`])
  if (result.code !== 0) return
  const line = result.stdout.split(/\r?\n/).map((x) => x.trim()).find(Boolean)
  return line
}

async function wslHome(run: RunCommand) {
  const result = await run("wsl.exe", ["--", "sh", "-lc", "printf %s \"$HOME\""])
  if (result.code !== 0) return
  const value = result.stdout.trim()
  return value || undefined
}

async function wslExists(run: RunCommand, file: string) {
  const result = await run("wsl.exe", ["--", "test", "-x", file])
  return result.code === 0
}

function shQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function decodeOutput(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer)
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
