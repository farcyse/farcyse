import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { isRecord } from "./record.js"

// Semua berkas kerja disimpan di luar git; .farcyse/artifacts sudah di-gitignore.
export const stateDirectory = ".farcyse/artifacts/judol"

export type Status = "candidate" | "submitted" | "valid" | "duplicate" | "rejected"

export type Entry = {
  readonly key: string
  readonly url: string
  status: Status
  score?: number
  signals?: readonly string[]
  finalUrl?: string
  title?: string
  httpStatus?: number
  /** Keadaan halaman hasil probe. Hanya `active` yang boleh masuk daftar submit. */
  kind?: "active" | "parked" | "blocked" | "empty"
  /** 0-1, seberapa besar kemungkinan halaman ini berbahasa Indonesia. */
  indonesian?: number
  notes?: string
  /** Waktu probe terakhir. Terpisah dari `updatedAt`, yang juga berubah saat status atau catatan diedit. */
  checkedAt?: string
  readonly addedAt: string
  updatedAt: string
}

export type Ledger = { readonly entries: Entry[] }

export function paths(directory: string) {
  const root = path.join(directory, stateDirectory)
  return {
    root,
    ledger: path.join(root, "ledger.json"),
    submit: path.join(root, "daftar-submit.txt"),
    summary: path.join(root, "ringkasan.md"),
    report: path.join(root, "laporan.html"),
  }
}

export async function read(directory: string): Promise<Ledger> {
  const raw = await optional(readFile(paths(directory).ledger, "utf8"))
  if (raw === undefined) return { entries: [] }
  const parsed: unknown = JSON.parse(raw)
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) return { entries: [] }
  return { entries: parsed.entries.filter(isEntry) }
}

export async function write(directory: string, ledger: Ledger) {
  const target = paths(directory)
  await mkdir(target.root, { recursive: true })
  const temporary = `${target.ledger}.tmp`
  await writeFile(temporary, JSON.stringify(ledger, null, 2) + "\n", { mode: 0o600 })
  await rename(temporary, target.ledger)
}

export function count(ledger: Ledger, status: Status) {
  return ledger.entries.filter((entry) => entry.status === status).length
}

/** Antrean submit: kandidat yang belum dikirim, skor tertinggi dulu. */
export function pending(ledger: Ledger) {
  return ledger.entries
    .filter((entry) => entry.status === "candidate")
    .toSorted((a, b) => (b.score ?? 0) - (a.score ?? 0))
}

export function row(entry: Entry) {
  const language = entry.indonesian === undefined ? "" : ` · ID ${Math.round(entry.indonesian * 100)}%`
  return `- ${entry.url} · ${entry.score ?? 0}/100${language}${entry.notes === undefined ? "" : ` · ${entry.notes}`}`
}

/**
 * Kandidat yang layak disubmit: sudah diperiksa, menjawab HTTP, dan halamannya benar-benar berisi.
 *
 * Hanya `kind === "active"` yang lolos. Domain parkir, blokir wilayah, dan cangkang JS kosong menjawab HTTP 200
 * juga, tetapi isinya bukan situs judol, jadi mengirimnya hanya membuang jatah submit untuk 0 poin. Ini gerbang
 * yang aman: diukur pada sampel nyata, halaman parkir GoDaddy dan blokir wilayah tidak pernah berisi judol.
 *
 * Skor bahasa (`indonesian`) SENGAJA tidak dipakai sebagai gerbang. Diukur pada sampel nyata, skornya bimodal
 * dan menyesatkan: situs judol Indonesia yang teksnya pendek (misalnya "Dunia Virtual Berkelas dengan Tantangan
 * Terbaru") hanya mendapat 0.1, sedangkan ambang 0.2 akan membuangnya. Karena submit tetap diverifikasi manusia,
 * skor bahasa dipakai untuk mengurutkan dan memberi label, bukan untuk membuang kandidat.
 */
export function verified(ledger: Ledger) {
  return pending(ledger)
    .filter((entry) => entry.httpStatus !== undefined && entry.httpStatus < 400 && entry.kind === "active")
    .toSorted((a, b) => confidence(b) - confidence(a))
}

/**
 * Urutan prioritas untuk verifikasi manual: sinyal judol, lalu kedekatan bahasa Indonesia, lalu skor mentah.
 * Halaman berbahasa Indonesia naik ke atas karena itu yang dicari panitia lomba ini.
 */
export function confidence(entry: Entry) {
  return (entry.score ?? 0) + (entry.indonesian ?? 0) * 20
}

/** Kandidat yang menjawab HTTP tetapi isinya bukan halaman aktif: parkir, blokir, cangkang, atau mati. */
export function unverified(ledger: Ledger) {
  const ready = new Set(verified(ledger).map((entry) => entry.key))
  return pending(ledger).filter((entry) => !ready.has(entry.key))
}

export function summary(ledger: Ledger) {
  const valid = ledger.entries.filter((entry) => entry.status === "valid")
  const queue = verified(ledger)
  const rest = unverified(ledger)
  const parked = rest.filter((entry) => entry.kind === "parked")
  const blocked = rest.filter((entry) => entry.kind === "blocked")
  const empty = rest.filter((entry) => entry.kind === "empty")
  const dead = rest.filter((entry) => entry.kind === undefined || (entry.httpStatus ?? 0) >= 400)
  const foreign = rest.filter((entry) => entry.kind === "active" && (entry.indonesian ?? 0) < 0.3)
  return [
    "# Ringkasan kandidat situs ilegal",
    "",
    `Total entri: ${ledger.entries.length}. Valid: ${valid.length}. Siap submit: ${queue.length}. Belum siap: ${rest.length}.`,
    "",
    "## Siap submit (halaman aktif, bukan parkir/blokir/cangkang)",
    "",
    ...(queue.length === 0 ? ["Tidak ada kandidat siap submit. Jalankan /judol-scan dulu."] : queue.map(row)),
    "",
    "## Tidak layak submit",
    "",
    `Domain parkir: ${parked.length} · blokir wilayah: ${blocked.length} · cangkang kosong: ${empty.length} · mati/belum dicek: ${dead.length}.`,
    "",
    ...(rest.length === 0 ? ["Tidak ada."] : rest.map((entry) => `${row(entry)} [${entry.kind ?? "mati"}]`)),
    "",
    "## Perlu dicek dulu: kemungkinan bukan situs Indonesia",
    "",
    `Daftar blokir berlabel "Indonesia" tetap memuat situs negara lain. ${foreign.length} halaman aktif di bawah ini skor bahasanya rendah; periksa dulu sebelum submit.`,
    "",
    ...(foreign.length === 0 ? ["Tidak ada."] : foreign.map(row)),
    "",
    "## Sudah valid",
    "",
    ...(valid.length === 0 ? ["Belum ada entri valid."] : valid.map(row)),
    "",
    "## Catatan",
    "",
    "- Poin hanya dari entri yang dinilai Valid oleh panitia.",
    "- Bentuk catat membuang skema, www., huruf besar domain, query, fragmen, dan garis miring di akhir; path tetap dan peka huruf besar-kecil.",
    "- Kirim yang berstatus siap submit lebih dulu: link mati, domain parkir, dan cangkang JS tetap 0 poin dan menghabiskan jatah submit.",
    "- Pemblokiran domain adalah kewenangan pihak berwenang, bukan hasil yang dijamin panitia.",
    "",
  ].join("\n")
}

/**
 * Laporan HTML mandiri untuk verifikasi manual.
 *
 * Tujuannya satu: membuat bang bisa membuka ratusan kandidat sekaligus, melihat judul dan sinyalnya, lalu
 * menandai mana yang layak submit tanpa membuka satu per satu di browser. Semua data disematkan di berkas
 * yang sama; tidak ada permintaan jaringan, dan tidak ada skrip yang memuat sumber luar.
 *
 * Isi halaman berasal dari situs pihak ketiga (judul halaman), jadi diperlakukan sebagai data: seluruh teks
 * di-escape sebelum masuk HTML, dan link keluar memakai rel="noreferrer noopener".
 */
export function report(ledger: Ledger) {
  const queue = pending(ledger)
  const rows = queue.map((entry) => {
    const status = entry.kind ?? (entry.httpStatus === undefined ? "belum" : "mati")
    const tone = status === "active" ? "ok" : status === "belum" ? "wait" : "bad"
    return `<tr data-status="${status}" data-score="${entry.score ?? 0}">
      <td class="score">${entry.score ?? "-"}</td>
      <td class="score">${entry.indonesian === undefined ? "-" : `${Math.round(entry.indonesian * 100)}%`}</td>
      <td><a href="${escapeHtml(entry.url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(entry.key)}</a></td>
      <td><span class="tag ${tone}">${status}${entry.httpStatus === undefined ? "" : ` ${entry.httpStatus}`}</span></td>
      <td>${escapeHtml(entry.title ?? "")}</td>
      <td>${escapeHtml((entry.signals ?? []).join(", "))}</td>
      <td>${escapeHtml(entry.notes ?? "")}</td>
    </tr>`
  })
  const live = queue.filter((entry) => entry.kind === "active").length
  return `<!doctype html>
<html lang="id">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kandidat situs ilegal — ${queue.length} entri</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.5 system-ui, sans-serif; margin: 2rem; }
  h1 { font-size: 1.4rem; margin-bottom: .25rem; }
  p.meta { margin-top: 0; opacity: .75; }
  table { border-collapse: collapse; width: 100%; font-size: 14px; }
  th, td { text-align: left; padding: .4rem .6rem; border-bottom: 1px solid #8884; vertical-align: top; }
  th { position: sticky; top: 0; background: Canvas; }
  td.score { text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; }
  a { color: inherit; }
  .tag { font-size: 12px; padding: .1rem .4rem; border-radius: .4rem; white-space: nowrap; }
  .tag.ok { background: #16a34a33; }
  .tag.bad { background: #dc262633; }
  .tag.wait { background: #ca8a0433; }
  tr[data-status="gagal"] td:nth-child(2) { opacity: .6; }
</style>
<h1>Kandidat situs ilegal</h1>
<p class="meta">${queue.length} kandidat · ${live} terbukti hidup · dibuat ${new Date().toISOString()}</p>
<p class="meta">Skor 0-100 hanya alat bantu prioritas. Verifikasi manual sebelum submit; link mati tetap 0 poin.</p>
<table>
  <thead><tr><th>Skor</th><th>Bahasa ID</th><th>Bentuk catat</th><th>Keadaan</th><th>Judul halaman</th><th>Sinyal</th><th>Catatan</th></tr></thead>
  <tbody>
    ${rows.join("\n    ")}
  </tbody>
</table>
</html>
`
}

function escapeHtml(value: string) {
  return value.replaceAll(/[&<>"']/gu, (char) => {
    if (char === "&") return "&amp;"
    if (char === "<") return "&lt;"
    if (char === ">") return "&gt;"
    if (char === '"') return "&quot;"
    return "&#39;"
  })
}

function isEntry(value: unknown): value is Entry {
  return (
    isRecord(value) &&
    typeof value.key === "string" &&
    typeof value.url === "string" &&
    typeof value.status === "string"
  )
}

async function optional<T>(operation: Promise<T>) {
  return operation.catch((error: unknown) => {
    if (isRecord(error) && error.code === "ENOENT") return undefined
    throw error
  })
}
