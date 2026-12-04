#!/usr/bin/env bun
/**
 * Sinkronkan kode plugin dari paket npm ke salinan lokal `.farcyse/plugin/judol-harvest`.
 *
 * Kenapa ada dua salinan: FarCyse di repo ini memuat plugin dari `.farcyse/plugin`, sedangkan paket yang
 * dipublikasikan ke npm tinggal di `packages/plugins/judol-harvest`. Menyalin ulang lewat skrip ini lebih
 * aman daripada menautkan folder, karena impor dinamis ke path berawalan titik terbukti tidak andal di Bun
 * Windows.
 *
 * Pakai `--check` untuk memeriksa apakah keduanya masih sama tanpa mengubah apa pun.
 */
import { readdir } from "node:fs/promises"
import path from "node:path"

const root = path.resolve(import.meta.dir, "../../..")
const source = import.meta.dir
const target = path.join(root, ".farcyse/plugin/judol-harvest")

const files = (await readdir(source)).filter((name) => name.endsWith(".ts") && name !== "sync.ts").toSorted()
const check = Bun.argv.includes("--check")

const drift: string[] = []
for (const name of files) {
  const from = path.join(source, name)
  const to = path.join(target, name)
  const expected = await Bun.file(from).text()
  const actual = await Bun.file(to)
    .text()
    .catch(() => undefined)
  if (actual === expected) continue
  if (check) {
    drift.push(actual === undefined ? `${name} (hilang)` : name)
    continue
  }
  await Bun.write(to, expected)
}

if (check) {
  if (drift.length === 0) {
    console.log(`Sinkron: ${files.length} berkas sama.`)
    process.exit(0)
  }
  console.log(`Tidak sinkron: ${drift.join(", ")}`)
  console.log("Jalankan `bun run .farcyse/plugin/judol-harvest/sync.ts` untuk memperbaiki.")
  process.exit(1)
}

console.log(`Disalin ${files.length} berkas ke .farcyse/plugin/judol-harvest.`)
