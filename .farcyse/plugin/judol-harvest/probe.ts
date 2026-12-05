import { browse } from "./browser.js"
import { submissionUrl } from "./normalize.js"

export type ProbeResult = {
  readonly status: number
  readonly finalUrl: string
  readonly title: string
  readonly body: string
}

/**
 * Keadaan halaman setelah GET biasa, dari yang paling berguna sampai paling tidak.
 *
 * `verified()` hanya meloloskan `active`. Pengukuran nyata menunjukkan banyak domain di daftar blokir
 * publik menjawab HTTP 200 tetapi isinya halaman parkir GoDaddy, blokir wilayah, atau cangkang JS kosong.
 * Tanpa pembedaan ini, daftar submit akan penuh link 0 poin dan menghabiskan jatah submit.
 */
export type PageKind = "active" | "parked" | "blocked" | "empty"

const parkedPatterns = [
  /parked free/iu,
  /is parked/iu,
  /domain (?:is )?for sale/iu,
  /buy this domain/iu,
  /this domain may be for sale/iu,
  /forsale\.godaddy/iu,
  /hugedomains|afternic|sedo\.com|dan\.com/iu,
  /related searches/iu,
]

const blockedPatterns = [
  /not available in your (?:country|region)/iu,
  /region(?:al)? restriction/iu,
  /地区限制/iu,
  /access denied/iu,
  /you don't have permission to access/iu,
  /service is not available in your region/iu,
]

/** Tebak keadaan halaman dari teks yang bisa dibaca tanpa menjalankan JS. */
export function classifyPage(body: string, title: string): PageKind {
  const text = readableText(`${title} ${body}`)
  const haystack = `${title} ${body}`
  if (parkedPatterns.some((pattern) => pattern.test(haystack))) return "parked"
  if (blockedPatterns.some((pattern) => pattern.test(haystack))) return "blocked"
  // Cangkang JS: HTML besar tetapi hampir tidak ada teks yang bisa dibaca tanpa menjalankan skrip.
  if (text.length < 200) return "empty"
  return "active"
}

/** Teks yang bisa dibaca tanpa menjalankan JavaScript: buang script, style, dan tag. */
export function readableText(html: string) {
  return html
    .replaceAll(/<script[\s\S]*?<\/script>/giu, " ")
    .replaceAll(/<style[\s\S]*?<\/style>/giu, " ")
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
}


const signalGroups: readonly { readonly weight: number; readonly label: string; readonly terms: readonly string[] }[] = [
  {
    weight: 30,
    label: "taruhan",
    terms: [
      "slot",
      "togel",
      "casino",
      "kasino",
      "judi",
      "judol",
      "pinjol",
      "taruhan",
      "bandar",
      "jackpot",
      "poker",
      "toto",
    ],
  },
  {
    weight: 25,
    label: "promo",
    terms: ["gacor", "maxwin", "rtp", "scatter", "bonus new member", "link alternatif", "deposit"],
  },
  { weight: 20, label: "transaksi", terms: ["withdraw", "minimal deposit", "e-wallet", "dana", "ovo", "gopay", "qris"] },
  { weight: 15, label: "provider", terms: ["pragmatic", "pg soft", "habanero", "joker gaming", "slot88", "zeus"] },
  { weight: 10, label: "klaim", terms: ["situs resmi", "daftar sekarang", "wd cepat", "proses cepat"] },
]

// Istilah pendek seperti "dana" dan "ovo" muncul di dalam kata biasa: "pendanaan", "danau", "novo", "provo".
// Pencocokan substring membuat situs sah (berita keuangan, kampus, toko online) dapat skor indikasi.
// Batas kata memakai lookaround Unicode supaya huruf beraksen dan angka tidak dianggap pemisah.
const matchers = signalGroups.map((group) => ({
  weight: group.weight,
  label: group.label,
  patterns: group.terms.map((term) => new RegExp(`(?<![\\p{L}\\p{N}])${escapePattern(term)}(?![\\p{L}\\p{N}])`, "iu")),
}))

export function detectSignals(body: string) {
  return matchers.flatMap((group) => (group.patterns.some((pattern) => pattern.test(body)) ? [group.label] : []))
}

function escapePattern(term: string) {
  return term.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")
}

export function scoreSignals(signals: readonly string[], finalUrl: string) {
  const byLabel = new Map(signalGroups.map((group) => [group.label, group.weight]))
  const base = signals.reduce((total, label) => total + (byLabel.get(label) ?? 0), 0)
  const risky = /\.(?:xyz|top|vip|cc|biz|site|online|fun|icu|cyou|sbs)(?::|\/|$)/iu.test(finalUrl) ? 10 : 0
  // Sinyal pendukung ("transaksi", "klaim") juga muncul di situs sah: portal berita menyebut QRIS, toko
  // menyebut GoPay. Tanpa sinyal inti perjudian, skor ditahan rendah supaya tidak menyesatkan prioritas.
  const core = signals.some((label) => label === "taruhan" || label === "promo" || label === "provider")
  return Math.min(100, core ? base + risky : Math.min(base, 10))
}

// Kata fungsi yang khas bahasa Indonesia. Dipakai untuk menilai apakah halaman benar-benar menyasar
// Indonesia, bukan sekadar berisi kata "casino" dalam bahasa Inggris, Vietnam, Polandia, atau Turki.
const functionWords = [
  "yang", "dan", "dengan", "untuk", "adalah", "ini", "itu", "tidak", "bisa", "sudah",
  "akan", "dari", "kami", "anda", "juga", "atau", "pada", "dalam", "cara", "telah",
  "lebih", "hanya", "semua", "setiap", "banyak", "karena", "tetapi", "tersebut", "baru", "sangat",
]

const functionMatchers = functionWords.map((word) => new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, "u"))

/**
 * Nilai 0-1: seberapa besar kemungkinan halaman ini berbahasa Indonesia.
 *
 * Ini penting karena daftar blokir berlabel "Indonesia" ternyata berisi situs dari banyak negara. Pengukuran
 * sampel 120 domain: 60% hidup, tetapi hanya sekitar 10% memakai bahasa Indonesia. Tanpa penilaian ini, bang
 * bisa menghabiskan jatah submit untuk situs Vietnam, Turki, dan Brasil yang dinilai 0 poin oleh panitia.
 */
export function indonesianAffinity(body: string) {
  const text = readableText(body).toLowerCase()
  if (text.length < 200) return 0
  const hits = functionMatchers.filter((pattern) => pattern.test(text)).length
  // Halaman Indonesia normal memuat 8-25 kata fungsi dari daftar ini. Di bawah 4 hampir pasti bukan Indonesia.
  return Math.min(1, hits / 10)
}

/** Menolak localhost, alamat privat, dan apa pun yang bukan http/https. */
export function isPrivateTarget(input: string) {
  if (!URL.canParse(input)) return true
  const url = new URL(input)
  if (url.protocol !== "http:" && url.protocol !== "https:") return true
  const host = url.hostname.toLowerCase()
  if (host === "localhost" || host.endsWith(".localhost")) return true
  if (host.startsWith("[") || host.includes(":")) return true
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(host)) return false
  const [a = 0, b = 0] = host.split(".").map(Number)
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
}

/**
 * Judul halaman sering memuat entitas HTML (`&amp;`, `&#39;`). Tanpa didekode, teks itu muncul mentah di
 * laporan dan di jawaban tool, sehingga sulit dibaca saat verifikasi manual.
 */
function decodeEntities(value: string) {
  return value.replaceAll(/&(#\d+|#x[0-9a-f]+|[a-z]+);/giu, (entity, code: string) => {
    if (code.startsWith("#x") || code.startsWith("#X")) return String.fromCodePoint(Number.parseInt(code.slice(2), 16))
    if (code.startsWith("#")) return String.fromCodePoint(Number.parseInt(code.slice(1), 10))
    const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }
    return named[code.toLowerCase()] ?? entity
  })
}

/**
 * Batas baca body. Situs judol sering berupa satu halaman beberapa megabyte dengan menu dan teks promosi di
 * bagian akhir dokumen; batas 200 KB membuat `judol_probe` menilai halaman seperti itu "0/100 · lemah"
 * padahal kata kunci judolnya benar-benar terpampang. Pada `koko5000-ax.com` kata pertama muncul di byte
 * 1.961.892. Batasnya disamakan dengan `recon.ts` supaya kedua jalur melihat halaman yang sama.
 */
const maxBodyBytes = 8_000_000

/**
 * GET read-only ke halaman publik. Tidak mengirim POST, tidak memakai cookie, tidak menjalankan JS.
 * Body dibatasi supaya satu halaman besar tidak menghabiskan memori selama batch.
 */
export async function fetchBounded(target: string, timeoutMs = 15_000): Promise<ProbeResult | { error: string }> {
  const response = await fetch(target, {
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "User-Agent": "Mozilla/5.0 (compatible; farcyse-judol-check/1.0)", Accept: "text/html,*/*;q=0.8" },
  }).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))))
  if (response instanceof Error) return { error: response.message }
  const body = await readCapped(response, maxBodyBytes)
  return {
    status: response.status,
    finalUrl: response.url || target,
    title: decodeEntities(/<title[^>]*>([^<]{0,200})/iu.exec(body)?.[1]?.trim() ?? ""),
    body,
  }
}

export type Inspection = {
  readonly status: number
  readonly finalUrl: string
  readonly title: string
  readonly score: number
  readonly signals: readonly string[]
  /** Keadaan halaman: hanya `active` yang layak masuk daftar submit. */
  readonly kind: PageKind
  /** 0-1, seberapa besar kemungkinan halaman ini berbahasa Indonesia. */
  readonly indonesian: number
  /** Bentuk catat dari URL akhir, bila berbeda dari yang diperiksa. */
  readonly alias?: string
}

/** Periksa satu URL dan ringkas hasilnya. `alias` terisi bila redirect berpindah bentuk catat. */
export async function inspect(target: string, key: string): Promise<Inspection | { error: string }> {
  const probe = await fetchBounded(target)
  if ("error" in probe) return probe
  return summarize(probe, key)
}

/**
 * Ringkas satu halaman menjadi penilaian. Dipakai bersama oleh jalur GET biasa dan jalur browser supaya
 * keduanya menilai dengan aturan yang sama — kalau tidak, skor dari dua jalur tidak bisa dibandingkan.
 */
export function summarize(probe: ProbeResult, key: string): Inspection {
  const signals = detectSignals(probe.body)
  const alias = submissionUrl(probe.finalUrl)
  const aliasKey = alias === undefined ? undefined : alias.slice("https://".length)
  return {
    status: probe.status,
    finalUrl: probe.finalUrl,
    title: probe.title,
    score: scoreSignals(signals, probe.finalUrl),
    signals,
    kind: classifyPage(probe.body, probe.title),
    indonesian: indonesianAffinity(probe.body),
    ...(aliasKey === undefined || aliasKey === key ? {} : { alias: aliasKey }),
  }
}

/**
 * Periksa sekelompok URL memakai Lightpanda, lalu ringkas dengan aturan yang sama seperti `inspect`.
 *
 * Dipakai untuk halaman yang GET biasa hanya melihat cangkang kosong. Lightpanda menjalankan JavaScript,
 * jadi isi yang dirender setelah muat ikut terbaca. Mengembalikan peta URL ke hasil, termasuk kegagalan,
 * supaya pemanggil tidak perlu menebak mana yang belum terjawab.
 */
export async function inspectMany(targets: readonly string[], keys: readonly string[]) {
  const results = new Map<string, Inspection | { error: string }>()
  if (targets.length === 0) return results
  const browsed = await browse(targets)
  for (const [index, target] of targets.entries()) {
    const key = keys[index] ?? target
    const result = browsed.get(target)
    if (result === undefined) {
      results.set(target, { error: "tidak ada hasil dari Lightpanda" })
      continue
    }
    if ("error" in result) {
      results.set(target, result)
      continue
    }
    // Tantangan anti-bot tidak boleh dinilai sebagai halaman kosong: isinya memang tidak pernah dikirim.
    if (result.challenge) {
      results.set(target, { error: "ditantang anti-bot, isi tidak bisa dinilai" })
      continue
    }
    results.set(
      target,
      summarize(
        {
          status: result.status,
          finalUrl: result.finalUrl || target,
          title: decodeEntities(/<title[^>]*>([^<]{0,200})/iu.exec(result.body)?.[1]?.trim() ?? ""),
          body: result.body,
        },
        key,
      ),
    )
  }
  return results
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
