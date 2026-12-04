/**
 * Runner tanpa model untuk dijalankan otomatis oleh `automation` atau penjadwal sistem.
 *
 * Kenapa berkas terpisah: tool plugin memakai `codemode: false`, sehingga automation bertipe `code` tidak bisa
 * memanggilnya, dan automation bertipe `prompt` akan membakar satu panggilan model setiap kali jalan. Runner ini
 * memakai jalur yang sama dengan tool (parser, probe, ledger, laporan) tetapi tanpa model sama sekali, jadi satu
 * jadwal bisa jalan tiap jam tanpa biaya token dan tanpa risiko agent mengarang tindakan.
 *
 * Batas keras tetap dipegang: hanya GET read-only, tidak ada submit otomatis, tidak ada login atau bypass.
 *
 * Pakai:
 *   bun .farcyse/plugin/judol-harvest/runner.ts --status
 *   bun .farcyse/plugin/judol-harvest/runner.ts --probe 50
 *   bun .farcyse/plugin/judol-harvest/runner.ts --preset trustpositif --limit 500 --probe 100
 */
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { parseBlocklist } from "./blocklist.js"
import { browserAvailable } from "./browser.js"
import { download } from "./download.js"
import { count, paths, pending, read, report, summary, verified, write } from "./ledger.js"
import { inspectUrl, submissionUrl } from "./normalize.js"
import { inspect, inspectMany, isPrivateTarget } from "./probe.js"
import { maxImport, presetUrl, presets } from "./sources.js"

const directory = process.cwd()
const argv = process.argv.slice(2)

function flag(name: string) {
  const index = argv.indexOf(`--${name}`)
  if (index < 0) return undefined
  const value = argv[index + 1]
  return value === undefined || value.startsWith("--") ? "" : value
}

function number(name: string, fallback: number) {
  const raw = flag(name)
  if (raw === undefined || raw === "") return fallback
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) ? parsed : fallback
}

const ledger = await read(directory)

if (argv.includes("--status")) {
  const ready = verified(ledger).length
  console.log(
    [
      `Ledger ${ledger.entries.length} entri · valid ${count(ledger, "valid")} · submitted ${count(ledger, "submitted")} · candidate ${count(ledger, "candidate")}.`,
      `Siap submit: ${ready} · belum terverifikasi: ${pending(ledger).length - ready}.`,
    ].join("\n"),
  )
} else {
  await collect()
  await probe()
  await exportAll()
}

async function collect() {
  const preset = flag("preset")
  if (preset === undefined) return
  const url = presetUrl(preset)
  if (url === undefined) {
    console.error(`Preset tidak dikenal: ${preset}. Pilihan: ${Object.keys(presets).join(", ")}.`)
    process.exitCode = 1
    return
  }
  const raw = await download(url)
  if (raw === undefined) {
    console.error(`Gagal mengunduh preset: ${preset}`)
    process.exitCode = 1
    return
  }
  const parsed = parseBlocklist(raw)
  const cap = Math.min(number("limit", 200), maxImport)
  const held = new Set(ledger.entries.map((entry) => entry.key))
  const at = new Date().toISOString()
  let added = 0
  let duplicates = 0
  for (const domain of parsed.domains) {
    if (added >= cap) break
    const inspection = inspectUrl(domain)
    if (inspection.key === undefined || inspection.problems.length > 0) continue
    if (held.has(inspection.key)) {
      duplicates++
      continue
    }
    held.add(inspection.key)
    ledger.entries.push({
      key: inspection.key,
      url: submissionUrl(domain) ?? `https://${domain}`,
      status: "candidate",
      notes: `preset ${preset}`,
      addedAt: at,
      updatedAt: at,
    })
    added++
  }
  if (added > 0) await write(directory, ledger)
  console.log(`Preset ${preset}: ${parsed.domains.length} terbaca · +${added} baru · ${duplicates} sudah ada.`)
}

async function probe() {
  const budget = number("probe", 0)
  if (budget <= 0) return
  // Yang belum pernah dicek lebih dulu, lalu yang paling lama tidak dicek.
  const queue = ledger.entries
    .filter((entry) => entry.checkedAt === undefined || entry.score === undefined)
    .toSorted((a, b) => Date.parse(a.checkedAt ?? "1970-01-01") - Date.parse(b.checkedAt ?? "1970-01-01"))
    .slice(0, budget)
  const failed: string[] = []
  for (let index = 0; index < queue.length; index += 6) {
    await Promise.all(
      queue.slice(index, index + 6).map(async (entry) => {
        if (isPrivateTarget(entry.url)) {
          failed.push(`${entry.key} (alamat privat)`)
          return
        }
        const result = await inspect(entry.url, entry.key)
        if ("error" in result) {
          failed.push(`${entry.key} (${result.error})`)
          return
        }
        entry.score = result.score
        entry.signals = result.signals
        entry.finalUrl = result.finalUrl
        entry.title = result.title
        entry.httpStatus = result.status
        entry.kind = result.kind
        entry.indonesian = result.indonesian
        entry.checkedAt = new Date().toISOString()
        entry.updatedAt = entry.checkedAt
      }),
    )
  }

  // Halaman yang GET biasa lihat sebagai cangkang kosong dibaca ulang dengan Lightpanda. Tanpa tahap ini,
  // situs yang merender isinya lewat JavaScript tetap terhitung kosong padahal sebenarnya berisi judol.
  const shells = queue.filter((entry) => entry.kind === "empty")
  let browsed = 0
  if (shells.length > 0 && (await browserAvailable())) {
    const results = await inspectMany(
      shells.map((entry) => entry.url),
      shells.map((entry) => entry.key),
    )
    for (const entry of shells) {
      const result = results.get(entry.url)
      if (result === undefined || "error" in result) continue
      entry.score = result.score
      entry.signals = result.signals
      entry.finalUrl = result.finalUrl
      entry.title = result.title
      entry.httpStatus = result.status
      entry.kind = result.kind
      entry.indonesian = result.indonesian
      browsed++
    }
  }

  if (queue.length > 0) await write(directory, ledger)
  console.log(`Probe: ${queue.length - failed.length}/${queue.length} berhasil.`)
  if (browsed > 0) console.log(`Lightpanda membaca ulang ${browsed} cangkang kosong.`)
  if (failed.length > 0) console.log(`Gagal: ${failed.slice(0, 10).join(", ")}${failed.length > 10 ? ", …" : ""}`)
}

async function exportAll() {
  const target = paths(directory)
  const queue = verified(ledger)
  if (queue.length > 0)
    await writeFile(target.submit, queue.map((entry) => entry.url).join("\n") + "\n", { mode: 0o600 })
  await writeFile(target.summary, summary(ledger), { mode: 0o600 })
  if (pending(ledger).length > 0) await writeFile(target.report, report(ledger), { mode: 0o600 })
  const parked = ledger.entries.filter((entry) => entry.kind === "parked").length
  const blocked = ledger.entries.filter((entry) => entry.kind === "blocked").length
  const empty = ledger.entries.filter((entry) => entry.kind === "empty").length
  console.log(
    [
      `Ledger ${ledger.entries.length} entri · valid ${count(ledger, "valid")} · siap submit ${queue.length}.`,
      `Bukan halaman aktif: parkir ${parked} · blokir wilayah ${blocked} · cangkang kosong ${empty}.`,
      `Laporan: ${path.relative(directory, target.report)}`,
    ].join("\n"),
  )
}
