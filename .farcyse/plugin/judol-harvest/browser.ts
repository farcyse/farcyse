/**
 * Pembacaan halaman lewat Lightpanda, browser khusus agent.
 *
 * Kenapa browser: sebagian situs judol merender isinya dengan JavaScript, sehingga GET biasa hanya melihat
 * cangkang kosong. Lightpanda menjalankan halaman itu dan mengembalikan DOM setelah render, jadi teks yang
 * tadinya tak terlihat menjadi terbaca.
 *
 * Kenapa satu proses untuk banyak URL: menyalakan browser per halaman mahal. Satu panggilan `lightpanda fetch`
 * menerima beberapa URL sekaligus (butuh `--json`), sehingga biaya start hanya dibayar sekali per kelompok.
 *
 * Lightpanda tidak punya binary Windows. Di Windows modul ini memanggil binary Linux di dalam WSL. Kalau
 * Lightpanda tidak tersedia, `browserAvailable()` mengembalikan false dan pemanggil jatuh ke GET biasa — bukan
 * gagal diam-diam, karena hasil kedua jalur tidak setara dan pengguna harus tahu mana yang dipakai.
 */
import { execFile } from "node:child_process"
import { promisify } from "node:util"

const exec = promisify(execFile)

export type BrowseResult = {
  readonly status: number
  readonly finalUrl: string
  readonly body: string
  /** Lightpanda melaporkan tantangan anti-bot; halaman tidak bisa dinilai isinya. */
  readonly challenge: boolean
}

export type BrowseOptions = {
  /** Batas waktu per kelompok URL, milidetik. */
  readonly timeoutMs?: number
  /** Batas byte per halaman supaya satu halaman raksasa tidak menghabiskan memori. */
  readonly maxBytes?: number
}

/** Jumlah URL per proses. Dibagi supaya satu halaman lambat tidak menahan seluruh antrean. */
const groupSize = 6

/**
 * Pembungkus untuk menjalankan perintah di mesin tempat Lightpanda tinggal: `[]` di Linux/macOS, atau WSL di
 * Windows karena Lightpanda tidak menyediakan build Windows. `FARCYSE_LIGHTPANDA` menimpa seluruh pembungkus,
 * misalnya `wsl -d Debian --` atau `docker run -i --rm lightpanda/browser`.
 */
export function browserCommand(): string[] {
  const override = process.env.FARCYSE_LIGHTPANDA
  if (override !== undefined && override.trim().length > 0) return override.trim().split(/\s+/u)
  if (process.platform === "win32") return ["wsl", "-d", process.env.FARCYSE_WSL_DISTRO ?? "Ubuntu", "--"]
  return []
}

/** Jalankan skrip shell di mesin yang sama dengan binary, lalu kembalikan stdout-nya. */
async function runShell(script: string) {
  const wrapper = browserCommand()
  // Tanpa pembungkus, `bash -lc` dipanggil langsung; dengan pembungkus (WSL), skrip harus lewat pembungkus itu.
  const argv = wrapper.length === 0 ? ["bash", "-lc", script] : [...wrapper, "bash", "-lc", script]
  const result = await exec(argv[0] as string, argv.slice(1), {
    timeout: 30_000,
    env: { ...process.env, LIGHTPANDA_DISABLE_TELEMETRY: "true" },
  }).catch(() => undefined)
  return result?.stdout.trim() ?? ""
}

/**
 * Path binary Lightpanda, dicari sekali per proses.
 *
 * `PATH` saja tidak cukup: FarCyse memasang binary-nya di `~/.farcyse/bin`, yang tidak masuk `PATH` pada shell
 * non-interaktif — di WSL maupun di VPS Linux. Jadi ketiga lokasi diperiksa berurutan. Mencari path lalu
 * memanggilnya secara absolut lebih andal daripada meneruskan argumen `fetch` lewat `bash -lc`, yang terbukti
 * merusak argumennya saat dipanggil dari Windows.
 */
let binary: Promise<string | undefined> | undefined

export function browserBinary() {
  binary ??= resolveBinary()
  return binary
}

async function resolveBinary() {
  // Path eksplisit melewati pencarian, untuk pemasangan yang tidak lazim.
  const explicit = process.env.FARCYSE_LIGHTPANDA_BIN?.trim()
  if (explicit !== undefined && explicit.length > 0) return explicit

  const found = await runShell(
    [
      "command -v lightpanda 2>/dev/null",
      'for candidate in "$HOME/.farcyse/bin/lightpanda" "$HOME/.local/bin/lightpanda"; do',
      '  if [ -x "$candidate" ]; then echo "$candidate"; break; fi',
      "done",
    ].join("\n"),
  )
  const path = found
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .at(-1)
  if (path === undefined) return undefined
  // Pastikan benar-benar bisa dijalankan: path yang tidak ada akan gagal di sini, bukan di tengah scan.
  const check = await runShell(`'${path.replace(/'/g, `'\\''`)}' version`)
  return check.length > 0 ? path : undefined
}

/** Apakah Lightpanda bisa dipanggil. Diperiksa sekali per proses supaya scan tidak menunggu berulang. */
export function browserAvailable() {
  return browserBinary().then((path) => path !== undefined)
}

type Payload = {
  readonly url?: string
  readonly http_status?: number
  readonly content?: string
  readonly error?: string
  readonly bot_challenge?: unknown
}

/**
 * Baca sekelompok URL dalam satu proses Lightpanda. Hasil dipetakan kembali ke URL asal lewat `url` yang
 * dikembalikan Lightpanda; URL yang tidak muncul dianggap gagal, bukan dianggap kosong.
 */
export async function browse(targets: readonly string[], options: BrowseOptions = {}) {
  const results = new Map<string, BrowseResult | { error: string }>()
  const wrapper = browserCommand()
  const binary = await browserBinary()
  if (binary === undefined) {
    for (const target of targets) results.set(target, { error: "Lightpanda tidak tersedia" })
    return results
  }

  for (let index = 0; index < targets.length; index += groupSize) {
    const slice = targets.slice(index, index + groupSize)
    const argv = [
      ...wrapper,
      binary,
      "fetch",
      "--dump",
      "html",
      "--dump-max-bytes",
      String(options.maxBytes ?? 200_000),
      "--json",
      "--log-level",
      "error",
      // Default Lightpanda adalah `load`, yang terlalu awal: pada pengukuran, halaman yang sama bisa
      // menghasilkan 231 karakter teks dengan `load` dan 7.397 karakter dengan `networkalmostidle`. Situs
      // judol yang merender isinya lewat skrip baru selesai setelah jaringan tenang, jadi tunggu di titik itu.
      "--wait-until",
      "networkalmostidle",
      "--http-timeout",
      String(options.timeoutMs ?? 20_000),
      ...slice,
    ]
    const output = await exec(argv[0] as string, argv.slice(1), {
      timeout: (options.timeoutMs ?? 20_000) * slice.length + 30_000,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, LIGHTPANDA_DISABLE_TELEMETRY: "true" },
    }).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))))
    if (output instanceof Error) {
      // Lightpanda menghentikan seluruh proses kalau satu URL gagal di tingkat protokol, padahal URL lain di
      // kelompok yang sama mungkin berhasil. Kelompok dipecah sampai satu URL per proses supaya satu domain
      // bermasalah tidak membatalkan hasil domain lain.
      if (slice.length === 1) {
        results.set(slice[0] as string, { error: output.message.slice(0, 120) })
        continue
      }
      const halves = [slice.slice(0, Math.ceil(slice.length / 2)), slice.slice(Math.ceil(slice.length / 2))]
      for (const half of halves) {
        if (half.length === 0) continue
        const nested = await browse(half, options)
        for (const [target, result] of nested) results.set(target, result)
      }
      continue
    }
    const payloads = parsePayloads(output.stdout)
    for (const [position, payload] of payloads.entries()) {
      const target = matchTarget(slice, payload.url, position, payloads.length)
      if (target === undefined) continue
      results.set(target, toResult(payload))
    }
    // URL yang tidak dilaporkan Lightpanda tetap harus punya jawaban, kalau tidak pemanggil menggantung.
    for (const target of slice)
      if (!results.has(target)) results.set(target, { error: "tidak ada hasil dari Lightpanda" })
  }
  return results
}

/**
 * Lightpanda menormalkan URL sebelum melaporkannya: `https://th168.top` kembali sebagai
 * `https://www.th168.top/`, dan domain yang di-parkir diarahkan ke `/lander`. Situs judol juga sering
 * me-redirect ke domain lain, jadi hostname hasil tidak selalu sama dengan hostname yang diminta.
 *
 * Karena itu urutannya: hostname sama, lalu URL persis, lalu posisi. Lightpanda melaporkan hasil dalam urutan
 * URL yang diminta, sehingga posisi tetap benar untuk redirect lintas domain. Kalau jumlah hasil tidak sama
 * dengan jumlah URL, posisi tidak bisa dipercaya dan URL yang tidak cocok dilaporkan gagal, bukan ditebak.
 */
function matchTarget(slice: readonly string[], reported: string | undefined, position: number, total: number) {
  if (reported !== undefined && reported.length > 0) {
    const host = hostnameOf(reported)
    const sameHost = slice.filter((item) => hostnameOf(item) === host)
    if (sameHost.length === 1) return sameHost[0]
    const exact = slice.find((item) => item === reported || item === `${reported}/`)
    if (exact !== undefined) return exact
  }
  // Jumlah hasil sama dengan jumlah URL: posisi bisa dipercaya.
  if (total === slice.length) return slice[position]
  return undefined
}

function hostnameOf(value: string) {
  if (!URL.canParse(value)) return value
  return new URL(value).hostname.toLowerCase().replace(/^www\./u, "")
}

/**
 * Lightpanda mengembalikan objek tunggal untuk satu URL dan `{ results: [...] }` untuk banyak URL. Keduanya
 * diterima supaya pemanggil tidak perlu tahu berapa URL yang dikirim.
 */
function parsePayloads(stdout: string): Payload[] {
  const text = stdout.trim()
  if (text.length === 0) return []
  const parsed: unknown = JSON.parse(text)
  if (typeof parsed !== "object" || parsed === null) return []
  if ("results" in parsed && Array.isArray((parsed as { results: unknown }).results))
    return (parsed as { results: Payload[] }).results
  return [parsed as Payload]
}

function toResult(payload: Payload): BrowseResult | { error: string } {
  const status = payload.http_status ?? 0
  // Lightpanda memakai 0 untuk kegagalan jaringan, dan menyertakan alasannya di `error`.
  if (status === 0) return { error: payload.error ?? "gagal terhubung" }
  return {
    status,
    finalUrl: payload.url ?? "",
    body: payload.content ?? "",
    challenge: payload.bot_challenge !== null && payload.bot_challenge !== undefined,
  }
}
