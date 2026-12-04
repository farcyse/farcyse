import { isAddress } from "./blocklist.js"
import { inspectUrl, submissionUrl } from "./normalize.js"

export type ImportRow = {
  readonly line: number
  readonly raw: string
  readonly url?: string
  readonly key?: string
  readonly notes?: string
  readonly problems: readonly string[]
}

export type ImportResult = {
  readonly rows: readonly ImportRow[]
  /** Nama format yang bisa dibaca manusia, untuk ditampilkan ke pengguna. */
  readonly format: string
  readonly headerSkipped: boolean
}

/**
 * Membaca daftar domain dari teks: satu per baris, atau CSV/TSV dengan kolom URL dan catatan.
 *
 * Kolom dikenali dari header bila ada (`url`, `domain`, `link`, `situs`, `notes`, `catatan`, `keterangan`,
 * `sumber`). Tanpa header, kolom pertama dianggap URL dan sisanya digabung sebagai catatan. Baris kosong dan
 * baris berawalan `#` dilewati supaya daftar bisa diberi komentar.
 */
export function parseList(text: string): ImportResult {
  const lines = text.split(/\r?\n/u)
  const delimiter = detectDelimiter(lines)
  const header = delimiter === undefined ? undefined : headerColumns(lines, delimiter)
  const body = header === undefined ? lines : lines.slice(header.line)
  const rows = body.flatMap((line, index) => {
    const number = (header === undefined ? 0 : header.line) + index + 1
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#") || trimmed.startsWith("!")) return []
    const hosts = hostCells(trimmed)
    const cells = hosts ?? (delimiter === undefined ? [trimmed] : splitCells(trimmed, delimiter))
    const urlCell = header === undefined ? (cells[hosts === undefined ? 0 : 1] ?? "") : (cells[header.url] ?? "")
    const noteCells =
      header === undefined ? cells.slice(hosts === undefined ? 1 : 2) : header.notes.map((column) => cells[column] ?? "")
    const raw = urlCell.trim().replace(/^["']|["']$/gu, "")
    const notes = noteCells
      .map((cell) => cell.trim().replace(/^["']|["']$/gu, ""))
      .filter((cell) => cell.length > 0)
      .join(" · ")
    if (raw.length === 0) return []
    const inspection = inspectUrl(raw)
    return [
      {
        line: number,
        raw,
        url: submissionUrl(raw),
        key: inspection.key,
        ...(notes.length === 0 ? {} : { notes }),
        problems: inspection.problems,
      },
    ]
  })
  const hosts = lines.some((line) => hostCells(line.trim()) !== undefined)
  return { rows, format: hosts ? "hosts-file" : formatName(delimiter), headerSkipped: header !== undefined }
}

/**
 * Pisahkan baris hosts-file menjadi kolom, atau undefined bila baris itu bukan hosts-file.
 *
 * Daftar blokir publik lazim memakai format `0.0.0.0 contoh.com`. Tanpa pengenalan ini, seluruh berkas
 * akan ditolak karena `0.0.0.0` bukan URL yang sah, dan pengguna hanya melihat ratusan baris gagal.
 */
function hostCells(line: string) {
  const cells = line.split(/\s+/u)
  if (cells.length < 2 || !isAddress(cells[0] ?? "")) return undefined
  return cells
}

function formatName(delimiter: string | undefined) {
  if (delimiter === "\t") return "TSV"
  if (delimiter === ";") return "CSV titik koma"
  if (delimiter === ",") return "CSV"
  return "teks satu-per-baris"
}

const urlHeaders = ["url", "domain", "link", "situs", "alamat", "website"]
const noteHeaders = ["notes", "note", "catatan", "keterangan", "sumber", "source", "alasan", "komentar"]

function detectDelimiter(lines: readonly string[]) {
  const sample = lines.find((line) => line.trim().length > 0 && !line.trim().startsWith("#"))
  if (sample === undefined) return undefined
  const semicolon = (sample.match(/;/gu) ?? []).length
  const comma = (sample.match(/,/gu) ?? []).length
  const tab = (sample.match(/\t/gu) ?? []).length
  if (tab > 0 && tab >= comma && tab >= semicolon) return "\t"
  if (semicolon > 0 && semicolon >= comma) return ";"
  return comma > 0 ? "," : undefined
}

function splitCells(line: string, delimiter: string) {
  if (delimiter !== ",") return line.split(delimiter)
  // CSV sederhana: dukung tanda kutip ganda dan koma di dalamnya.
  const cells: string[] = []
  let current = ""
  let quoted = false
  for (let index = 0; index < line.length; index++) {
    const char = line[index]
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        current += '"'
        index++
        continue
      }
      quoted = !quoted
      continue
    }
    if (char === "," && !quoted) {
      cells.push(current)
      current = ""
      continue
    }
    current += char
  }
  cells.push(current)
  return cells
}

function headerColumns(lines: readonly string[], delimiter: string) {
  const first = lines.findIndex((line) => line.trim().length > 0 && !line.trim().startsWith("#"))
  if (first < 0) return undefined
  const cells = splitCells(lines[first] ?? "", delimiter).map((cell) => cell.trim().toLowerCase())
  const url = cells.findIndex((cell) => urlHeaders.includes(cell))
  if (url < 0) return undefined
  const notes = cells.flatMap((cell, index) => (noteHeaders.includes(cell) && index !== url ? [index] : []))
  return { line: first + 1, url, notes }
}
