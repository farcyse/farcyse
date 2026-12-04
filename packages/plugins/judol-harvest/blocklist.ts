import { inspectUrl } from "./normalize.js"

/**
 * Membaca daftar blokir publik berformat hosts-file atau satu-domain-per-baris.
 *
 * Format yang didukung:
 * - hosts: `0.0.0.0 contoh.com`, `127.0.0.1 contoh.com`, `::1 contoh.com`
 * - satu domain per baris: `contoh.com`
 * - komentar `#` dan baris kosong dilewati
 * - awalan wildcard `*.contoh.com` dan titik di akhir FQDN dibuang
 *
 * Baris yang bukan domain sah dilewati, bukan dilaporkan sebagai error: daftar publik memang berisi
 * entri aneh, dan melaporkan 300 ribu baris gagal tidak berguna bagi pengguna.
 */
export function parseBlocklist(text: string) {
  const seen = new Set<string>()
  const domains: string[] = []
  let skipped = 0
  let duplicates = 0
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#") || trimmed.startsWith("!")) continue
    const domain = extractDomain(trimmed)
    if (domain === undefined) {
      skipped++
      continue
    }
    if (seen.has(domain)) {
      duplicates++
      continue
    }
    seen.add(domain)
    domains.push(domain)
  }
  return { domains, skipped, duplicates }
}

/** Ambil domain dari satu baris hosts-file atau baris polos. */
export function extractDomain(line: string) {
  // hosts-file: kolom pertama alamat IP, kolom berikutnya nama host. Ambil nama host pertama.
  const parts = line.split(/[\s,;]+/u).filter((part) => part.length > 0)
  if (parts.length === 0) return undefined
  const candidate = parts.length > 1 && isAddress(parts[0]) ? parts[1] : parts[0]
  return normaliseDomain(candidate)
}

/** Alamat IP yang lazim muncul di kolom pertama hosts-file. */
export function isAddress(value: string) {
  return /^(?:\d{1,3}(?:\.\d{1,3}){3}|::1|0\.0\.0\.0|::)$/u.test(value)
}

function normaliseDomain(value: string | undefined) {
  if (value === undefined) return undefined
  const cleaned = value
    .trim()
    .replace(/^[a-z]+:\/\//iu, "")
    .replace(/^\*\./u, "")
    .replace(/\.$/u, "")
    .replace(/\/.*$/u, "")
    .toLowerCase()
  if (cleaned.length === 0 || cleaned.length > 253) return undefined
  // Tolak localhost dan nama tanpa titik: daftar publik memuat entri seperti "localhost" yang tidak bisa disubmit.
  if (!cleaned.includes(".") || cleaned === "localhost" || cleaned.endsWith(".local")) return undefined
  // Validasi memakai aturan bentuk catat yang sama dengan impor biasa, supaya tidak ada domain sampah masuk.
  if (inspectUrl(cleaned).problems.length > 0) return undefined
  return cleaned
}
