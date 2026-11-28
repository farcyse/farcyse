import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"
import { Flock } from "@opencode/util/flock"
import { isRecord } from "@opencode/util/record"
import type { KickoffOptions, SetupForm } from "@opencode/tui"

const stagedServer = "playwright_setup"
const tokenEnv = "PLAYWRIGHT_MCP_EXTENSION_TOKEN"
const cdpDefault = "http://127.0.0.1:9222"

class SetupError extends Error {
  override name = "SetupError"
}

export function shouldStartSetup(
  directory: string,
  options: { stdinTTY?: boolean; stdoutTTY?: boolean; noWizard: boolean },
) {
  return (
    !!options.stdinTTY &&
    !!options.stdoutTTY &&
    !options.noWizard &&
    !existsSync(path.join(directory, "farcyse.json")) &&
    !existsSync(path.join(directory, ".farcyse"))
  )
}

export async function readSetupProject(directory: string) {
  const file = path.join(directory, "farcyse.json")
  const raw = await readFile(file, "utf8").catch((error: unknown) => {
    if (isRecord(error) && error.code === "ENOENT") return undefined
    throw new SetupError("farcyse.json tidak dapat dibaca.")
  })
  if (raw === undefined) return { file, text: "{}\n", config: {}, exists: false }
  const errors: ParseError[] = []
  const text = raw.replace(/^\uFEFF/u, "")
  const config: unknown = parse(text, errors, { allowTrailingComma: true })
  if (errors.length || !isRecord(config)) throw new SetupError("Perbaiki format farcyse.json sebelum melanjutkan.")
  return { file, text, config, exists: true }
}

export function setupPlaywright(config: Record<string, unknown>) {
  if (!isRecord(config.mcp)) return undefined
  const servers = isRecord(config.mcp.servers) ? config.mcp.servers : {}
  const server = servers[stagedServer] ?? servers.playwright_fixture ?? config.mcp.playwright_fixture
  return isRecord(server) ? server : undefined
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

export async function loadSetup(directory: string) {
  const project = await readSetupProject(directory)
  const platform = isRecord(project.config.platform) ? project.config.platform : {}
  const command = strings(setupPlaywright(project.config)?.command)
  const cdp = command.indexOf("--cdp-endpoint")
  const inlineCdp = command.find((arg) => arg.startsWith("--cdp-endpoint="))
  const form: SetupForm = {
    url: typeof platform.base_url === "string" ? platform.base_url : "",
    mode: command.includes("--extension") ? "extension" : cdp >= 0 || inlineCdp ? "cdp" : "skip",
    token: "",
    cdp: (cdp >= 0 ? command[cdp + 1] : inlineCdp?.slice("--cdp-endpoint=".length)) || cdpDefault,
    flagFormat: typeof project.config.flag_format === "string" ? project.config.flag_format : "",
  }
  const saved: unknown = await Bun.file(path.join(directory, ".farcyse", "kickoff.json"))
    .json()
    .catch(() => undefined)
  const kickoff =
    isRecord(saved) && typeof saved.localReadiness === "boolean" && typeof saved.publicRules === "boolean"
      ? { localReadiness: saved.localReadiness, publicRules: saved.publicRules }
      : undefined
  return { exists: project.exists, form, kickoff }
}

export function setupUrlValid(value: string, protocols = ["http:", "https:"]) {
  const url = URL.parse(value)
  return !!url && protocols.includes(url.protocol) && !!url.hostname && !url.username && !url.password
}

export async function saveSetup(directory: string, secrets: string, form: SetupForm) {
  const url = form.url.trim()
  const cdp = form.cdp.trim() || cdpDefault
  const flagFormat = form.flagFormat.trim()
  const token = form.mode === "extension" ? form.token.trim() : ""
  if (url && !setupUrlValid(url)) throw new SetupError("Masukkan URL lomba HTTP atau HTTPS tanpa kredensial.")
  if (form.mode === "cdp" && !setupUrlValid(cdp, ["http:", "https:", "ws:", "wss:"]))
    throw new SetupError("Masukkan CDP URL HTTP(S) atau WS(S) tanpa kredensial.")

  await Flock.withLock(path.join(directory, "farcyse.json"), async () => {
    const project = await readSetupProject(directory)
    const config = project.config
    let text = project.text
    const edit = (keys: string[], value: unknown) => {
      text = applyEdits(text, modify(text, keys, value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }))
    }

    if (url || isRecord(config.platform)) {
      if (config.platform !== undefined && !isRecord(config.platform))
        throw new SetupError("Blok platform di farcyse.json harus berupa objek.")
      if (url && config.platform?.type === undefined) edit(["platform", "type"], "browser-assisted")
      edit(["platform", "base_url"], url || undefined)
    }
    edit(["flag_format"], flagFormat || undefined)

    if (form.mode !== "skip") {
      if (config.mcp !== undefined && !isRecord(config.mcp))
        throw new SetupError("Blok mcp di farcyse.json harus berupa objek.")
      const mcp = config.mcp ?? {}
      if (mcp.servers !== undefined && !isRecord(mcp.servers))
        throw new SetupError("Blok mcp.servers di farcyse.json harus berupa objek.")
      const previous = mcp.servers?.[stagedServer]
      if (previous !== undefined && (!isRecord(previous) || previous.type !== "local"))
        throw new SetupError("Entri playwright_setup harus berupa server MCP lokal.")
      const environment = isRecord(previous?.environment) ? { ...previous.environment } : {}
      const command = [
        "npx",
        "-y",
        "@playwright/mcp@0.0.86",
        ...(form.mode === "extension" ? ["--extension"] : ["--cdp-endpoint", cdp]),
      ]
      if (form.mode === "cdp") delete environment[tokenEnv]
      if (token) {
        const key = createHash("sha256").update(project.file).digest("hex")
        const secret = path.join(secrets, key)
        if (secret.includes("}")) throw new SetupError("Lokasi penyimpanan Extension Token tidak didukung.")
        environment[tokenEnv] = `{file:${secret}}`
        await mkdir(secrets, { recursive: true, mode: 0o700 })
        await writeAtomic(secret, token + "\n")
      }
      edit(["mcp", "servers", stagedServer], {
        disabled: true,
        protocol: "legacy",
        ...previous,
        type: "local",
        command,
        environment: Object.keys(environment).length ? environment : undefined,
      })
    }
    if (text !== project.text || !project.exists) await writeAtomic(project.file, text)
  })
}

export async function saveKickoff(directory: string, options: KickoffOptions) {
  if (!options.localReadiness && !options.publicRules) throw new SetupError("Pilih setidaknya satu langkah kickoff.")
  const { config } = await readSetupProject(directory)
  const url = isRecord(config.platform) ? config.platform.base_url : undefined
  const state = path.join(directory, ".farcyse")
  await mkdir(state, { recursive: true })
  await writeAtomic(path.join(state, "kickoff.json"), JSON.stringify(options, null, 2) + "\n")
  return [
    "Kickoff FarCyse",
    ...(options.localReadiness
      ? [
          "- Ringkas kesiapan lokal dari .farcyse/doctor-report.json. Jika laporan belum ada, minta saya menjalankan Doctor.",
        ]
      : []),
    ...(options.publicRules
      ? [
          typeof url === "string" && setupUrlValid(url)
            ? `- Bantu saya meninjau aturan publik lomba secara manual. URL yang tercatat: ${JSON.stringify(url)}. Minta saya memberikan teks aturan untuk diringkas.`
            : "- Tanyakan URL lomba dan minta saya memberikan teks aturan publik untuk diringkas.",
        ]
      : []),
  ].join("\n")
}

async function writeAtomic(file: string, text: string) {
  const temporary = path.join(path.dirname(file), `.farcyse-setup-${randomUUID()}`)
  try {
    await writeFile(temporary, text, { flag: "wx", mode: 0o600 })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}
