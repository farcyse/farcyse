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
  return playwrightEntries(config)[0]
}

function playwrightEntries(config: Record<string, unknown>) {
  if (!isRecord(config.mcp)) return []
  const native = isRecord(config.mcp.servers) ? Object.entries(config.mcp.servers) : []
  const entries = [
    ...native.map(([name, server]) => ({ name, server, legacy: false })),
    ...Object.entries(config.mcp)
      .filter(([name]) => !native.some(([key]) => key === name))
      .map(([name, server]) => ({ name, server, legacy: true })),
  ].flatMap(({ name, server, legacy }) => {
    if (!isRecord(server) || (server.type !== "local" && server.type !== "remote")) return []
    const command = strings(server.command)
    if (
      name !== "playwright" &&
      !name.startsWith("playwright_") &&
      !command.some((arg) => arg === "@playwright/mcp" || arg.startsWith("@playwright/mcp@"))
    )
      return []
    return [
      {
        name,
        type: server.type,
        command,
        keys: legacy ? ["mcp", name] : ["mcp", "servers", name],
        disabled: legacy ? server.enabled === false : server.disabled === true,
      },
    ]
  })
  return [
    ...entries.filter((entry) => entry.name !== stagedServer),
    ...entries.filter((entry) => entry.name === stagedServer),
  ]
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

export async function loadSetup(directory: string) {
  const project = await readSetupProject(directory)
  const platform = isRecord(project.config.platform) ? project.config.platform : {}
  const form: SetupForm = {
    url: typeof platform.base_url === "string" ? platform.base_url : "",
    token: "",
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

export function setupUrlValid(value: string) {
  const url = URL.parse(value)
  return (
    !!url && (url.protocol === "http:" || url.protocol === "https:") && !!url.hostname && !url.username && !url.password
  )
}

export async function saveSetup(directory: string, secrets: string, form: SetupForm) {
  const url = form.url.trim()
  const flagFormat = form.flagFormat.trim()
  const token = form.token.trim()
  if (url && !setupUrlValid(url)) throw new SetupError("Masukkan URL lomba HTTP atau HTTPS tanpa kredensial.")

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

    if (token) {
      const entries = playwrightEntries(config)
      const extension = entries.find(
        (entry) =>
          entry.type === "local" && entry.command.some((arg) => arg === "--extension" || arg === "--extension=true"),
      )
      if (!extension && entries.length)
        throw new SetupError("Token memerlukan konfigurasi Playwright dalam mode Extension.")
      if (extension && !extension.disabled)
        throw new SetupError("Playwright MCP sedang aktif. Wizard hanya menyimpan token pada entri nonaktif.")

      if (config.mcp !== undefined && !isRecord(config.mcp))
        throw new SetupError("Blok mcp di farcyse.json harus berupa objek.")
      const servers = config.mcp?.servers
      const keys = extension?.keys ?? ["mcp", "servers", stagedServer]
      if (!extension) {
        if (servers !== undefined && !isRecord(servers))
          throw new SetupError("Blok mcp.servers di farcyse.json harus berupa objek.")
        if (servers?.[stagedServer] !== undefined || config.mcp?.[stagedServer] !== undefined)
          throw new SetupError("Entri playwright_setup harus berupa server MCP lokal.")
        edit(keys, {
          type: "local",
          command: ["npx", "-y", "@playwright/mcp@0.0.86", "--extension"],
          disabled: true,
          protocol: "legacy",
        })
      }
      const key = createHash("sha256").update(project.file).digest("hex")
      const secret = path.join(secrets, key)
      if (secret.includes("}")) throw new SetupError("Lokasi penyimpanan Extension Token tidak didukung.")
      edit([...keys, "environment", tokenEnv], `{file:${secret}}`)
      await mkdir(secrets, { recursive: true, mode: 0o700 })
      await writeAtomic(secret, token + "\n")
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
          "- Ringkas kesiapan lokal dan tools yang belum tersedia dari .farcyse/doctor-report.json. Jika laporan belum ada, minta saya menjalankan Doctor.",
        ]
      : []),
    ...(options.publicRules
      ? [
          typeof url === "string" && setupUrlValid(url)
            ? `- Rangkum aturan dan jadwal publik dari halaman resmi lomba di ${JSON.stringify(url)}.`
            : "- Tanyakan URL lomba atau halaman aturan resminya. Rangkum aturan dan jadwal publik yang tersedia.",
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
