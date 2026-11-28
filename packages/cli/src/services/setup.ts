import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { copyFile, cp, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"
import { Flock } from "@opencode/util/flock"
import { isRecord } from "@opencode/util/record"
import type { KickoffOptions, SetupForm } from "@opencode/tui"
import { detectLightpanda, installLightpanda, lightpandaMcpServer } from "./lightpanda"

const stagedServer = "playwright_setup"
const lightpandaServer = "lightpanda"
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
  const [skill] = customSkills(project.config)
  const server = lightpandaEntry(project.config)
  const form: SetupForm = {
    url: typeof platform.base_url === "string" ? platform.base_url : "",
    token: "",
    flagFormat: typeof project.config.flag_format === "string" ? project.config.flag_format : "",
    skill: typeof skill?.source === "string" ? skill.source : "",
    lightpanda: lightpandaRuntime(server),
  }
  const saved: unknown = await Bun.file(path.join(directory, ".farcyse", "kickoff.json"))
    .json()
    .catch(() => undefined)
  const kickoff = isRecord(saved)
    ? {
        localReadiness: saved.localReadiness !== false,
        publicRules: saved.publicRules !== false,
        autoWatch: saved.autoWatch !== false,
        autoSync: saved.autoSync !== false,
        autoSubmit: saved.autoSubmit !== false,
        autoWriteup: saved.autoWriteup === true,
      }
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
  const skill = form.skill.trim()
  if (url && !setupUrlValid(url)) throw new SetupError("Masukkan URL lomba HTTP atau HTTPS tanpa kredensial.")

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
    const lightpanda = form.lightpanda === "skip" ? undefined : lightpandaMcpServer(form.lightpanda)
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

export async function saveKickoff(directory: string, options: KickoffOptions) {
  if (!Object.values(options).some(Boolean)) throw new SetupError("Pilih setidaknya satu langkah kickoff.")
  const { config } = await readSetupProject(directory)
  const url = isRecord(config.platform) ? config.platform.base_url : undefined
  const state = path.join(directory, ".farcyse")
  await mkdir(state, { recursive: true })
  await writeAtomic(path.join(state, "kickoff.json"), JSON.stringify(options, null, 2) + "\n")
  const skill = skillInstruction(config)
  const lightpanda = !!lightpandaEntry(config)
  return [
    "Kickoff FarCyse",
    ...(options.localReadiness
      ? [
          "- Ringkas kesiapan lokal dan tools yang belum tersedia dari .farcyse/doctor-report.json, cek gap tools, lalu siapkan helper script lokal. Jika laporan belum ada, minta saya menjalankan Doctor.",
        ]
      : []),
    ...(options.publicRules
      ? [
          typeof url === "string" && setupUrlValid(url)
            ? lightpanda
              ? `- Jika portal ${JSON.stringify(url)} butuh login/captcha dan Playwright Extension tersedia, pakai Playwright sebentar untuk bootstrap sesi: ekstrak Cookies (termasuk HttpOnly) dan localStorage/sessionStorage, suntikkan ke sesi Lightpanda MCP, lalu detach dari Chrome. Setelah itu buka lomba lewat Lightpanda MCP, baca aturan dan format platform, lalu cek apakah kontes sudah live.`
              : `- Buka ${JSON.stringify(url)} lewat Playwright MCP, baca aturan dan format platform, lalu cek apakah kontes sudah live.`
            : lightpanda
              ? "- Tanyakan URL lomba atau halaman aturan resminya. Jika butuh login/captcha dan Playwright Extension tersedia, bootstrap sesi lewat Playwright (Cookies termasuk HttpOnly + localStorage/sessionStorage), suntikkan ke Lightpanda MCP, lalu detach dari Chrome. Baca aturan, format platform, dan status live lewat Lightpanda MCP."
              : "- Tanyakan URL lomba atau halaman aturan resminya, buka lewat Playwright MCP, lalu baca aturan, format platform, dan status live.",
        ]
      : []),
    ...(options.autoWatch
      ? [
          lightpanda
            ? "- Auto-Watch dua fase via Lightpanda MCP. Fase 1 sebelum live: pantau ringan halaman atau endpoint lomba tiap 30 detik sampai soal pertama terbuka. Fase 2 setelah live / Wave Watch: perlambat interval ke tiap 3-5 menit, bandingkan daftar challenge dengan .farcyse/artifacts/sync-manifest.json, lalu jika ada soal atau gelombang baru otomatis jalankan /sync, unduh artefak baru, dan laporkan untuk triage. Jika setelah injeksi sesi Lightpanda terkena 403/Cloudflare Challenge, laporkan dan fallback otomatis ke Playwright MCP."
            : "- Auto-Watch dua fase. Fase 1 sebelum live: pantau ringan halaman atau endpoint lomba tiap 30 detik sampai soal pertama terbuka. Fase 2 setelah live: perlambat interval ke tiap 3-5 menit, bandingkan daftar challenge dengan .farcyse/artifacts/sync-manifest.json, lalu jika ada soal atau gelombang baru otomatis jalankan /sync, unduh artefak baru, dan laporkan untuk triage.",
        ]
      : []),
    ...(options.autoSync
      ? [
          lightpanda
            ? "- Jalankan /sync begitu lomba live, petakan soal quick-win untuk triage, dan gunakan Lightpanda MCP untuk Web Recon/eksplorasi soal Web; fallback ke Playwright MCP jika kena 403/Cloudflare Challenge."
            : "- Jalankan /sync begitu lomba live dan petakan soal quick-win untuk triage.",
        ]
      : []),
    options.autoSubmit
      ? "- Sub-agent submitter boleh langsung mengirim flag yang sudah terverifikasi."
      : "- Jangan submit otomatis: minta konfirmasi saya sebelum mengirim flag.",
    ...(options.autoWriteup ? ["- Setiap ada flag accepted, delegasikan /writeup."] : []),
    ...(skill ? [skill] : []),
  ].join("\n")
}

function customSkills(config: Record<string, unknown>) {
  return Array.isArray(config.custom_skills) ? config.custom_skills.filter(isRecord) : []
}

function lightpandaEntry(config: Record<string, unknown>) {
  const mcp = isRecord(config.mcp) ? config.mcp : undefined
  const servers = isRecord(mcp?.servers) ? mcp.servers : undefined
  const server = servers?.[lightpandaServer]
  return isRecord(server) && server.type === "local" ? server : undefined
}

function lightpandaRuntime(server: Record<string, unknown> | undefined): SetupForm["lightpanda"] {
  if (!server) return "skip"
  const command = strings(server.command)
  if (command[0] === "docker") return "docker"
  if (command[0] === "wsl.exe" || command[0] === "wsl") return "wsl"
  return "native"
}

export { detectLightpanda, installLightpanda }

function skillInstruction(config: Record<string, unknown>) {
  const [skill] = customSkills(config)
  if (!skill) return
  if (typeof skill.path === "string") return `- Baca dan terapkan Skill Pribadi di ${skill.path} sebelum mulai.`
  if (typeof skill.instructions === "string") return `- Terapkan Skill Pribadi (catatan): ${skill.instructions}`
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

async function writeAtomic(file: string, text: string) {
  const temporary = path.join(path.dirname(file), `.farcyse-setup-${randomUUID()}`)
  try {
    await writeFile(temporary, text, { flag: "wx", mode: 0o600 })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}
