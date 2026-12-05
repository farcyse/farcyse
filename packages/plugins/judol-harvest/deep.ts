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
 *
 * Dua penjagaan yang menentukan apakah klaim jujur atau palsu:
 *
 * 1. Pola harus spesifik pada artefaknya. Versi pertama memakai pola longgar (`horizon`, `INFO`, `{`) dan
 *    mengklaim DEEP_LOG hanya karena halaman memuat kata "horizontal", serta DEEP_DATA hanya karena halaman
 *    memuat kata "informational". Klaim seperti itu tidak akan lolos audit dan berujung `[KOREKSI] -2`.
 * 2. Situs SPA sering menjawab HTTP 200 untuk SEMUA path dengan halaman yang sama. Tanpa deteksi catch-all,
 *    `/.env` dan `/phpmyadmin/` tampak "terbuka" padahal hanya halaman aplikasi yang dikirim ulang. Karena itu
 *    setiap respons di-hash: bila tiga path atau lebih memberi isi yang identik, itu halaman fallback dan
 *    tidak ada satu pun yang diklaim.
 */

import { createHash } from "node:crypto"

export type DeepProbe = {
  readonly code: string
  readonly path: string
  readonly url: string
  readonly status: number
  readonly contentType?: string
  readonly bytes: number
  /** Kutipan pendek dari isi, dipakai sebagai dasar klaim dan bukti reproduksi. */
  readonly excerpt: string
  /** Apakah isi benar-benar artefak yang diminta, bukan sekadar status 200 dengan halaman error. */
  readonly readable: boolean
  readonly note?: string
}

export type DeepReport = {
  readonly probes: readonly DeepProbe[]
  /** Kode item yang benar-benar didukung hasil. */
  readonly codes: readonly string[]
  /**
   * True bila situs menjawab HTTP 200 untuk path acak yang tidak mungkin ada. Itu tanda catch-all SPA: status
   * 200 di sana tidak membuktikan apa pun, tetapi hanya probe yang isinya persis sama dengan baseline yang
   * ditolak — situs bisa saja menjawab 200 untuk path acak sekaligus benar-benar membocorkan `/.env`.
   */
  readonly catchAll: boolean
}

/**
 * Bentuk isi yang diharapkan. Dipakai untuk menolak respons yang jenisnya tidak mungkin cocok: berkas `.env`
 * atau log Laravel bukan HTML, sourcemap dan manifest bukan HTML, dan APK bukan halaman web.
 */
type Shape = "text" | "env" | "log" | "json" | "html" | "binary"

/**
 * Path yang diperiksa, dipilih dari daftar handbook. Sengaja pendek: setiap permintaan adalah GET ke situs
 * pihak ketiga, dan lomba melarang pemindaian massal. Ini 18 permintaan, bukan wordlist.
 */
const targets: readonly { readonly code: string; readonly path: string; readonly shape: Shape; readonly marker: RegExp }[] = [
  { code: "DEEP_GIT", path: "/.git/HEAD", shape: "text", marker: /^(?:ref:\s*refs\/\S+|[0-9a-f]{40})\s*$/mu },
  { code: "DEEP_GIT", path: "/.git/config", shape: "text", marker: /^\s*\[core\]/mu },
  { code: "DEEP_ENV", path: "/.env", shape: "env", marker: /^[A-Z][A-Z0-9_]{2,}=/mu },
  { code: "DEEP_LOG", path: "/storage/logs/laravel.log", shape: "log", marker: /^\[\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}[^\]]*\]\s+\w+\.(?:ERROR|INFO|WARNING|DEBUG)/mu },
  { code: "DEEP_LOG", path: "/telescope", shape: "html", marker: /vendor\/telescope\/|window\.Telescope|<title>[^<]*Telescope/iu },
  { code: "DEEP_LOG", path: "/horizon", shape: "html", marker: /vendor\/horizon\/|window\.Horizon|<title>[^<]*Horizon/iu },
  { code: "DEEP_SQL", path: "/backup.sql", shape: "text", marker: /CREATE TABLE\s+[`"\w]|INSERT INTO\s+[`"\w]/iu },
  { code: "DEEP_SQL", path: "/database.sql", shape: "text", marker: /CREATE TABLE\s+[`"\w]|INSERT INTO\s+[`"\w]/iu },
  { code: "DEEP_SOURCEMAP", path: "/js/app.js.map", shape: "json", marker: /"mappings"\s*:/u },
  { code: "DEEP_SOURCEMAP", path: "/build/manifest.json", shape: "json", marker: /"file"\s*:/u },
  { code: "DEEP_DIRLIST", path: "/uploads/", shape: "html", marker: /Index of \/|Directory listing/iu },
  { code: "DEEP_DIRLIST", path: "/storage/", shape: "html", marker: /Index of \/|Directory listing/iu },
  { code: "DEEP_PMA", path: "/phpmyadmin/", shape: "html", marker: /phpMyAdmin|Adminer/iu },
  { code: "DEEP_PMA", path: "/adminer.php", shape: "html", marker: /Adminer/iu },
  { code: "ADS_STORE", path: "/app.apk", shape: "binary", marker: /^$/u },
  { code: "ADS_STORE", path: "/download/app.apk", shape: "binary", marker: /^$/u },
  { code: "DEEP_DATA", path: "/.env.example", shape: "env", marker: /^[A-Z][A-Z0-9_]{2,}=/mu },
  { code: "DEEP_DATA", path: "/storage/logs/laravel-2026-12-05.log", shape: "log", marker: /^\[\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}[^\]]*\]\s+\w+\.(?:ERROR|INFO|WARNING|DEBUG)/mu },
]

/** Batas isi yang dibaca. Cukup untuk membuktikan kebocoran tanpa mengunduh dump besar. */
const maxBytes = 64_000

/** Ukuran minimum berkas APK. Di bawah ini hampir pasti halaman error, bukan paket aplikasi. */
const minApkBytes = 10_000

/**
 * Jumlah path berbeda yang boleh berbagi isi identik sebelum isi itu dianggap halaman fallback. Dua path bisa
 * kebetulan sama (mis. dua nama berkas log yang sama-sama tidak ada tetapi dijawab 200 oleh satu handler),
 * tiga path berbeda dengan isi persis sama hampir selalu catch-all SPA.
 */
const fallbackThreshold = 3

type Fetched = {
  readonly target: (typeof targets)[number]
  readonly url: string
  readonly status: number
  readonly contentType?: string
  readonly bytes: number
  readonly text: string
  readonly hash: string
  readonly html: boolean
  readonly matched: boolean
}

export async function deepProbe(origin: string, options: { readonly timeoutMs?: number } = {}): Promise<DeepReport> {
  const base = origin.replace(/\/+$/u, "")
  const timeoutMs = options.timeoutMs ?? 12_000
  // Sidik isi respons untuk path acak yang tidak mungkin ada. Kalau situs menjawab 200 dengan isi tertentu di
  // sana, isi itu adalah halaman fallback: probe yang mengembalikan isi yang sama tidak membuktikan apa pun.
  //
  // Diperiksa per-isi, bukan sebagai veto menyeluruh. Situs nyata (daftarvoctoto.com) menjawab 200 untuk path
  // acak tetapi 403 untuk `/.git` dan `/.env`; memveto semua klaim hanya karena ada satu path acak yang dijawab
  // 200 akan membuang kebocoran sungguhan. Sebaliknya, probe yang isinya persis sama dengan baseline tetap
  // ditolak, karena itu halaman aplikasi yang dikirim ulang.
  const baseline = await baselineHash(`${base}/farcyse-cek-${Date.now().toString(36)}.txt`, timeoutMs)
  const fetched: Fetched[] = []
  // Berurutan, bukan paralel: 18 permintaan serentak ke situs pihak ketiga tidak perlu, dan urutan yang
  // stabil membuat keluaran mudah dibandingkan antar-pemeriksaan.
  for (const target of targets) {
    const result = await fetchOne(`${base}${target.path}`, target, timeoutMs)
    if (result !== undefined) fetched.push(result)
  }
  const fallback = fallbackHashes(fetched)
  return {
    probes: fetched.map((entry) => finalize(entry, fallback, baseline)),
    codes: codesFor(fetched, fallback, baseline),
    catchAll: baseline !== undefined,
  }
}

/**
 * Sidik isi respons untuk path yang pasti tidak ada. Hanya status 200 dengan isi tidak kosong yang dihitung:
 * banyak situs menjawab 404 yang benar, dan sebagian menjawab 200 kosong.
 */
async function baselineHash(url: string, timeoutMs: number) {
  const response = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "User-Agent": "Mozilla/5.0 (compatible; farcyse-judol-check/1.0)", Accept: "*/*" },
  }).catch(() => undefined)
  if (response === undefined || !response.ok) return undefined
  const body = await readCapped(response, maxBytes)
  if (body.length === 0) return undefined
  return createHash("sha1").update(body).digest("hex")
}

async function fetchOne(
  url: string,
  target: (typeof targets)[number],
  timeoutMs: number,
): Promise<Fetched | undefined> {
  const response = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "User-Agent": "Mozilla/5.0 (compatible; farcyse-judol-check/1.0)", Accept: "*/*" },
  }).catch(() => undefined)
  if (response === undefined) return undefined
  // 404 dan 403 adalah hasil yang sah: keduanya berarti path itu tidak terbuka, dan justru berguna sebagai
  // bukti bahwa klaim tidak dibuat. Yang tidak disimpan hanya kegagalan jaringan.
  const raw = response.ok ? await readCapped(response, maxBytes) : Buffer.alloc(0)
  const contentType = response.headers.get("content-type") ?? undefined
  const text = raw.toString("utf8")
  const head = raw.subarray(0, 2048).toString("utf8")
  const html = /<!doctype\s+html|<html[\s>]|<head[\s>]/iu.test(head)
  return {
    target,
    url,
    status: response.status,
    ...(contentType === undefined ? {} : { contentType }),
    bytes: raw.length,
    text,
    hash: createHash("sha1").update(raw).digest("hex"),
    html,
    matched: response.ok && matchesShape(target, raw, text, html) && target.marker.test(text),
  }
}

/**
 * Apakah isi benar-benar berbentuk artefak yang diminta. Menolak halaman HTML untuk berkas yang seharusnya
 * teks/JSON, dan menolak berkas non-ZIP untuk path APK.
 */
function matchesShape(target: (typeof targets)[number], raw: Buffer, text: string, html: boolean) {
  if (raw.length === 0) return false
  if (target.shape === "binary") {
    if (html) return false
    // APK adalah arsip ZIP: empat byte pertama harus "PK\x03\x04".
    return raw.length >= minApkBytes && raw[0] === 0x50 && raw[1] === 0x4b && raw[2] === 0x03 && raw[3] === 0x04
  }
  if (target.shape === "html") return html
  if (html) return false
  if (target.shape === "json") {
    const trimmed = text.trimStart()
    return trimmed.startsWith("{") || trimmed.startsWith("[")
  }
  return true
}

/** Isi yang muncul identik di tiga path berbeda atau lebih adalah halaman fallback, bukan berkas. */
function fallbackHashes(fetched: readonly Fetched[]) {
  const counts = new Map<string, number>()
  for (const entry of fetched) {
    if (entry.status !== 200 || entry.bytes === 0) continue
    counts.set(entry.hash, (counts.get(entry.hash) ?? 0) + 1)
  }
  return new Set([...counts.entries()].filter(([, count]) => count >= fallbackThreshold).map(([hash]) => hash))
}

function finalize(entry: Fetched, fallback: ReadonlySet<string>, baseline: string | undefined): DeepProbe {
  const readable = entry.matched && !fallback.has(entry.hash) && entry.hash !== baseline
  return {
    code: entry.target.code,
    path: entry.target.path,
    url: entry.url,
    status: entry.status,
    ...(entry.contentType === undefined ? {} : { contentType: entry.contentType }),
    bytes: entry.bytes,
    excerpt: readable && entry.target.shape !== "binary" ? excerptOf(entry.text, entry.target.marker) : "",
    readable,
    ...(readable ? {} : { note: noteFor(entry, fallback, baseline) }),
  }
}

function noteFor(entry: Fetched, fallback: ReadonlySet<string>, baseline: string | undefined) {
  if (entry.hash === baseline)
    return "isinya sama persis dengan halaman yang dikirim untuk path acak: ini halaman fallback, bukan berkas yang diminta"
  if (fallback.has(entry.hash))
    return "isi identik dengan path lain: ini halaman fallback catch-all, bukan berkas yang diminta"
  if (entry.status !== 200) return `status ${entry.status}`
  if (entry.target.shape === "binary") return "isi bukan paket APK (bukan arsip ZIP)"
  if (entry.html && entry.target.shape !== "html") return "yang dikirim halaman HTML, bukan berkas yang diminta"
  if (!entry.matched) return "status 200 tetapi isi tidak cocok dengan pola yang diharapkan"
  return "tidak diklaim"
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

function codesFor(fetched: readonly Fetched[], fallback: ReadonlySet<string>, baseline: string | undefined) {
  return [
    ...new Set(
      fetched
        .filter((entry) => entry.matched && !fallback.has(entry.hash) && entry.hash !== baseline)
        .map((entry) => entry.target.code),
    ),
  ].toSorted()
}

async function readCapped(response: Response, limit: number) {
  if (response.body === null) return Buffer.alloc(0)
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
  return Buffer.concat(chunks)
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
