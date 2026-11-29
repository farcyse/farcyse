import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { copyFile, cp, mkdir, readFile, stat } from "node:fs/promises"
import path from "node:path"
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"
import type { FarCyse } from "@opencode/schema/farcyse"
import { Flock } from "@opencode/util/flock"
import { isRecord } from "@opencode/util/record"
import { detectLightpanda, lightpandaMcpServer } from "./lightpanda.js"
import { writeAtomic } from "./workspace.js"

const stagedServer = "playwright_setup"
const lightpandaServer = "lightpanda"
const tokenEnv = "PLAYWRIGHT_MCP_EXTENSION_TOKEN"

export class SetupError extends Error {
  override name = "SetupError"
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

export async function loadSetupState(directory: string): Promise<FarCyse.SetupState> {
  const project = await readSetupProject(directory)
  const platform = isRecord(project.config.platform) ? project.config.platform : {}
  const [skill] = customSkills(project.config)
  const server = lightpandaEntry(project.config)
  const form: FarCyse.SetupState["form"] = {
    url: typeof platform.base_url === "string" ? platform.base_url : "",
    flagFormat: typeof project.config.flag_format === "string" ? project.config.flag_format : "",
    skill: typeof skill?.source === "string" ? skill.source : "",
    lightpanda: lightpandaRuntime(server),
  }
  return { exists: project.exists, form }
}

export function setupUrlValid(value: string) {
  const url = URL.parse(value)
  return (
    !!url && (url.protocol === "http:" || url.protocol === "https:") && !!url.hostname && !url.username && !url.password
  )
}

export async function saveSetup(directory: string, secrets: string, form: FarCyse.SetupForm) {
  const url = form.url.trim()
  const flagFormat = form.flagFormat.trim()
  const token = form.token?.trim() ?? ""
  const skill = form.skill.trim()
  if (url && !setupUrlValid(url)) throw new SetupError("Masukkan URL lomba HTTP atau HTTPS tanpa kredensial.")
  const runtime = form.lightpanda
  const detected = runtime === "native" || runtime === "wsl" ? await detectLightpanda() : undefined
  const command = detected?.runtime === runtime && detected.path ? [detected.path] : undefined
  const lightpanda = runtime === "skip" ? undefined : lightpandaMcpServer(runtime, command)

  await Flock.withLock(path.join(directory, "farcyse.json"), async () => {
    const project = await readSetupProject(directory)
    const config = project.config
    let text = project.text
    const edit = (keys: string[], value: unknown) => {
      text = applyEdits(
        text,
        modify(text, keys, value, {
          formattingOptions: { insertSpaces: true, tabSize: 2 },
        }),
      )
    }

    if (url || isRecord(config.platform)) {
      if (config.platform !== undefined && !isRecord(config.platform))
        throw new SetupError("Blok platform di farcyse.json harus berupa objek.")
      if (url && config.platform?.type === undefined) edit(["platform", "type"], "browser-assisted")
      edit(["platform", "base_url"], url || undefined)
    }
    edit(["flag_format"], flagFormat || undefined)
    if (lightpanda) edit(["mcp", "servers", lightpandaServer], lightpanda)
    if (!lightpanda && lightpandaEntry(config)) edit(["mcp", "servers", lightpandaServer], undefined)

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
    if (skill) edit(["custom_skills"], [await customSkill(directory, skill)])
    if (text !== project.text || !project.exists) await writeAtomic(project.file, text)
  })
}

export function customSkills(config: Record<string, unknown>) {
  return Array.isArray(config.custom_skills) ? config.custom_skills.filter(isRecord) : []
}

export function lightpandaEntry(config: Record<string, unknown>) {
  const mcp = isRecord(config.mcp) ? config.mcp : undefined
  const servers = isRecord(mcp?.servers) ? mcp.servers : undefined
  const server = servers?.[lightpandaServer]
  return isRecord(server) && server.type === "local" ? server : undefined
}

function lightpandaRuntime(server: Record<string, unknown> | undefined): FarCyse.SetupForm["lightpanda"] {
  if (!server) return "skip"
  const command = strings(server.command)
  if (command[0] === "docker") return "docker"
  if (command[0] === "wsl.exe" || command[0] === "wsl") return "wsl"
  return "native"
}

async function customSkill(directory: string, input: string) {
  const source = await resolveSkill(directory, input)
  if (!source) return { name: "catatan-pribadi", source: input, instructions: input }
  const name = await installSkill(directory, source)
  return { name, source: input, path: `.farcyse/skills/${name}/SKILL.md` }
}

async function resolveSkill(directory: string, input: string) {
  const value = input.replace(/^"(.*)"$/u, "$1")
  const resolved = path.resolve(directory, value)
  const info = await stat(resolved).catch(() => undefined)
  if (!info) return
  if (info.isFile() && path.extname(resolved).toLowerCase() === ".md") return { kind: "file" as const, path: resolved }
  if (info.isDirectory() && existsSync(path.join(resolved, "SKILL.md")))
    return { kind: "directory" as const, path: resolved }
}

async function installSkill(directory: string, source: { kind: "file" | "directory"; path: string }) {
  const root = path.join(directory, ".farcyse", "skills")
  const inside = path.relative(root, source.path)
  if (source.kind === "directory" && inside && !inside.startsWith("..") && !path.isAbsolute(inside))
    return inside.split(path.sep)[0]!
  const base = slug(
    source.kind === "directory" ? path.basename(source.path) : path.basename(source.path, path.extname(source.path)),
  )
  const name = await freeSkillName(root, base)
  if (source.kind === "directory") {
    await cp(source.path, path.join(root, name), { recursive: true })
    return name
  }
  await mkdir(path.join(root, name), { recursive: true })
  await copyFile(source.path, path.join(root, name, "SKILL.md"))
  return name
}

async function freeSkillName(root: string, base: string) {
  const name = base || "custom-skill"
  const taken = (candidate: string) => existsSync(path.join(root, candidate))
  if (!taken(name)) return name
  const prefixed = `${name}-custom`
  if (!taken(prefixed)) return prefixed
  for (let index = 2; ; index++) {
    const candidate = `${prefixed}-${index}`
    if (!taken(candidate)) return candidate
  }
}

function slug(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 60)
}
