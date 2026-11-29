import { existsSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import {
  customSkills,
  lightpandaEntry,
  loadSetupState,
  readSetupProject,
  SetupError,
  setupUrlValid,
} from "@opencode/core/farcyse/setup"
import { writeAtomic } from "@opencode/core/farcyse/workspace"
import { isRecord } from "@opencode/util/record"
import type { KickoffOptions } from "@opencode/tui"

export { saveSetup } from "@opencode/core/farcyse/setup"
export { detectLightpanda, installLightpanda } from "./lightpanda"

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

export async function loadSetup(directory: string) {
  const setup = await loadSetupState(directory)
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
  return { exists: setup.exists, form: { ...setup.form, token: "" }, kickoff }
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

function skillInstruction(config: Record<string, unknown>) {
  const [skill] = customSkills(config)
  if (!skill) return
  if (typeof skill.path === "string") return `- Baca dan terapkan Skill Pribadi di ${skill.path} sebelum mulai.`
  if (typeof skill.instructions === "string") return `- Terapkan Skill Pribadi (catatan): ${skill.instructions}`
}
