/**
 * Pemeriksaan read-only ke berkas yang terbuka di server publik.
 *
 * Handbook Bagian 8 butir 6 secara eksplisit menganjurkan mencari akses yang terbuka: `.git`, `.env`, log,
 * sourcemap, directory listing, backup `.sql` — dan melampirkan apa yang ditemukan. Ini bagian yang paling
 * banyak memberi poin (DEEP_GIT/ENV/LOG/SQL 3 poin, DEEP_DATA 4 poin) dan bisa diverifikasi ulang panitia.
 *
 * Batas yang dipegang modul ini, dan tidak dilanggar apa pun:
 * - Hanya GET/HEAD ke URL yang bisa dibuka siapa saja tanpa kredensial.
 * - Tidak mengirim payload serangan, tidak menebak kata sandi, tidak mencoba login, tidak menulis apa pun.
 * - `DEEP_WRITE` sengaja TIDAK diotomatiskan: mengubah situs pihak ketiga di luar kewenangan plugin, dan
 *   handbook mewajibkannya dikembalikan. Item itu hanya bisa diklaim manual dengan bukti before-after.
 *
 * Setiap hasil menyimpan status HTTP dan kutipan pendek. Kutipan penting: panitia menguji apakah klaim
 * tekstual benar-benar ada di respons mentah, bukan hanya di PDF (Bagian 6.3 butir 3).
 */

export type DeepProbe = {
  readonly code: string
  readonly path: string
  readonly url: string
  readonly status: number
  readonly contentType?: string
  readonly bytes: number
  /** Kutipan pendek dari isi, dipakai sebagai dasar klaim dan bukti reproduksi. */
  readonly excerpt: string
  /** Apakah isi benar-benar terbaca, bukan sekadar status 200 dengan halaman error. */
  readonly readable: boolean
  readonly note?: string
}

export type DeepReport = {
  readonly probes: readonly DeepProbe[]
  /** Kode item yang benar-benar didukung hasil. */
  readonly codes: readonly string[]
}

/**
 * Path yang diperiksa, dipilih dari daftar handbook. Sengaja pendek: setiap permintaan adalah GET ke situs
 * pihak ketiga, dan lomba melarang pemindaian massal. Ini 20 permintaan, bukan wordlist.
 */
const targets: readonly { readonly code: string; readonly path: string; readonly marker: RegExp }[] = [
  { code: "DEEP_GIT", path: "/.git/HEAD", marker: /^(?:ref:\s*refs\/|[0-9a-f]{40})/imu },
  { code: "DEEP_GIT", path: "/.git/config", marker: /\[core\]|repositoryformatversion/iu },
  { code: "DEEP_ENV", path: "/.env", marker: /^[A-Z][A-Z0-9_]{2,}=/mu },
  { code: "DEEP_LOG", path: "/storage/logs/laravel.log", marker: /production\.(?:ERROR|INFO)|local\.(?:ERROR|INFO)/iu },
  { code: "DEEP_LOG", path: "/telescope", marker: /telescope|laravel/iu },
  { code: "DEEP_LOG", path: "/horizon", marker: /horizon/iu },
  { code: "DEEP_SQL", path: "/backup.sql", marker: /CREATE TABLE|INSERT INTO/iu },
  { code: "DEEP_SQL", path: "/database.sql", marker: /CREATE TABLE|INSERT INTO/iu },
  { code: "DEEP_SOURCEMAP", path: "/js/app.js.map", marker: /"mappings"|"sources"/u },
  { code: "DEEP_SOURCEMAP", path: "/build/manifest.json", marker: /\{/u },
  { code: "DEEP_DIRLIST", path: "/uploads/", marker: /Index of \/|Directory listing/iu },
  { code: "DEEP_DIRLIST", path: "/storage/", marker: /Index of \/|Directory listing/iu },
  { code: "DEEP_PMA", path: "/phpmyadmin/", marker: /phpMyAdmin|Adminer/iu },
  { code: "DEEP_PMA", path: "/adminer.php", marker: /Adminer/iu },
  { code: "ADS_STORE", path: "/app.apk", marker: /./u },
  { code: "ADS_STORE", path: "/download/app.apk", marker: /./u },
  { code: "DEEP_DATA", path: "/.env.example", marker: /^[A-Z][A-Z0-9_]{2,}=/mu },
  { code: "DEEP_DATA", path: "/storage/logs/laravel-2026-12-05.log", marker: /ERROR|INFO/iu },
]

/** Batas isi yang dibaca. Cukup untuk membuktikan kebocoran tanpa mengunduh dump besar. */
const maxBytes = 64_000

export async function deepProbe(origin: string, options: { readonly timeoutMs?: number } = {}): Promise<DeepReport> {
  const base = origin.replace(/\/+$/u, "")
  const probes: DeepProbe[] = []
  for (const target of targets) {
    const url = `${base}${target.path}`
    const result = await fetchOne(url, target, options.timeoutMs ?? 12_000)
    if (result !== undefined) probes.push(result)
  }
  return { probes, codes: codesFor(probes) }
}

async function fetchOne(
  url: string,
  target: { readonly code: string; readonly path: string; readonly marker: RegExp },
  timeoutMs: number,
): Promise<DeepProbe | undefined> {
  const response = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "User-Agent": "Mozilla/5.0 (compatible; farcyse-judol-check/1.0)", Accept: "*/*" },
  }).catch(() => undefined)
  if (response === undefined) return undefined
  // 404 dan 403 adalah hasil yang sah: keduanya berarti path itu tidak terbuka, dan justru berguna sebagai
  // bukti bahwa klaim tidak dibuat. Yang tidak disimpan hanya kegagalan jaringan.
  const body = response.ok ? await readCapped(response, maxBytes) : ""
  const contentType = response.headers.get("content-type") ?? undefined
  const binary = contentType !== undefined && !/text|json|javascript|xml|plain/iu.test(contentType)
  const readable = response.ok && body.length > 0 && !binary && target.marker.test(body)
  return {
    code: target.code,
    path: target.path,
    url,
    status: response.status,
    ...(contentType === undefined ? {} : { contentType }),
    bytes: body.length,
    excerpt: readable ? excerptOf(body, target.marker) : "",
    readable,
    ...(readable
      ? {}
      : {
          note:
            response.ok && binary
              ? "respons biner, tidak dikutip"
              : response.ok
                ? "status 200 tetapi isi tidak cocok dengan pola yang diharapkan"
                : `status ${response.status}`,
        }),
  }
}

/**
 * Kutipan pendek di sekitar baris yang cocok. Nilai rahasia sengaja TIDAK disensor: handbook Bagian 12
 * meminta nama variabel dan isinya dilampirkan lengkap, karena panitia memverifikasi dari isi aslinya.
 */
function excerptOf(body: string, marker: RegExp) {
  const lines = body.split(/\r?\n/u)
  const index = lines.findIndex((line) => marker.test(line))
  const from = Math.max(0, index === -1 ? 0 : index - 1)
  return lines
    .slice(from, from + 6)
    .join("\n")
    .slice(0, 600)
}

function codesFor(probes: readonly DeepProbe[]) {
  return [...new Set(probes.filter((probe) => probe.readable).map((probe) => probe.code))].toSorted()
}

async function readCapped(response: Response, limit: number) {
  if (response.body === null) return ""
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value === undefined) continue
    chunks.push(Buffer.from(value))
    total += value.byteLength
    if (total >= limit) {
      await reader.cancel().catch(() => {})
      break
    }
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

/**
 * Temuan yang membuat klaim lebih kuat bila digabung: `.git` terbuka plus `.env` terbaca berarti kredensial
 * mungkin ada di dalam riwayat git. Fungsi ini hanya memberi saran ke model, tidak mengambil apa pun.
 */
export function escalate(probes: readonly DeepProbe[]) {
  const codes = new Set(probes.filter((probe) => probe.readable).map((probe) => probe.code))
  const hints: string[] = []
  if (codes.has("DEEP_GIT") && codes.has("DEEP_ENV"))
    hints.push("`.git` dan `.env` sama-sama terbuka: sebutkan keduanya, dan pertimbangkan DEEP_SOURCE (rekonstruksi + hash).")
  if (codes.has("DEEP_LOG"))
    hints.push("Log terbaca: kutip baris yang memuat nominal bet/payout sebagai dasar DEEP_DATA, bukan hanya DEEP_LOG.")
  if (codes.has("DEEP_DIRLIST") && codes.has("DEEP_SQL"))
    hints.push("Directory listing plus dump SQL adalah bukti terkuat untuk DEEP_DATA (4 poin).")
  if (codes.size === 0)
    hints.push("Tidak ada path terbuka. Jangan mengklaim item DEEP_*; kejar PAY_* dan KLASTER_* yang masih bisa diverifikasi.")
  return hints
}
