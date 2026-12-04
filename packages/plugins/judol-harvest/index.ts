import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Plugin, Skill } from "@opencode/plugin"
import { Schema } from "effect"
import { parseList } from "./import.js"
import { parseBlocklist } from "./blocklist.js"
import { count, paths, pending, read, report, row, summary, unverified, verified, write, type Ledger } from "./ledger.js"
import { canonicalKey, inspectUrl, maxLength, submissionUrl } from "./normalize.js"
import { inspect, inspectMany, isPrivateTarget, type Inspection } from "./probe.js"
import { browserAvailable } from "./browser.js"
import { download } from "./download.js"
import { maxImport, presetUrl, presets } from "./sources.js"

const statusLiterals = ["candidate", "submitted", "valid", "duplicate", "rejected"] as const

export default Plugin.define({
  id: "judol-harvest",
  setup: async (ctx) => {
    const directory = ctx.location.directory

    // ---------------------------------------------------------------- skill

    // Skill dibaca dari folder paket, bukan dari `.farcyse/skills`, supaya aturan lomba ikut terpasang
    // bersama plugin saat dipasang lewat npm. Kalau berkasnya tidak ada (misalnya plugin dipasang sebagai
    // salinan sumber tanpa folder `skills`), skill dilewati saja: aturan lomba mungkin sudah disediakan lewat
    // `.farcyse/skills`, dan kehilangan skill tidak boleh membuat seluruh tool ikut gagal dimuat.
    const skillPath = fileURLToPath(new URL("./skills/judol-harvest/SKILL.md", import.meta.url))
    const skillBody = await readFile(skillPath, "utf8").then(stripFrontmatter, () => undefined)
    if (skillBody !== undefined)
      await ctx.skill.transform((skills) => {
        if (skills.get("judol-harvest") !== undefined) return
        skills.add({
          id: Skill.ID.make("judol-harvest"),
          name: Skill.Name.make("judol-harvest"),
          description:
            "Aturan dan alur kerja lomba Hackathon Berantas Web Ilegal (imphnen.dev/hackaton-anti-judol). Pakai saat mengumpulkan, menilai, atau mengekspor kandidat domain judol, pinjol, dan penipuan digital untuk lomba ini.",
          autoinvoke: true,
          path: Skill.Info.fields.path.make(skillPath),
          content: skillBody,
        })
      })

    // ---------------------------------------------------------------- tools

    await ctx.tool.transform((tools) => {
      tools.add({
        name: "judol_normalize",
        options: { codemode: false },
        description: `Normalisasi dan validasi URL memakai aturan bentuk catat panitia Hackathon Berantas Web Ilegal (imphnen.dev/hackaton-anti-judol).

Aturan: skema http/https, www., huruf besar domain, query setelah ?, fragmen setelah #, dan garis miring di akhir dibuang. Path TETAP dihitung dan peka huruf besar-kecil. Maksimal ${maxLength} karakter, tanpa port, tanpa user/password, bukan IP atau localhost.

Pakai ini sebelum mengumpulkan kandidat: dua URL dengan bentuk catat yang sama akan berstatus Duplikat (0 poin) bagi tim yang submit belakangan. Balikan berisi bentuk catat, URL siap-submit, masalah format, dan apakah link itu sudah tercatat di ledger lokal.`,
        input: Schema.Struct({
          urls: Schema.Array(Schema.String).annotate({
            description: "Satu atau banyak URL. Boleh tanpa skema, misalnya tokobudi.id/produk.",
          }),
        }),
        execute: async ({ urls }) => {
          const ledger = await read(directory)
          const held = new Map(ledger.entries.map((entry) => [entry.key, entry]))
          const rows = urls.map((url) => {
            const inspection = inspectUrl(url)
            const existing = inspection.key === undefined ? undefined : held.get(inspection.key)
            return {
              input: url,
              key: inspection.key,
              submission: submissionUrl(url),
              problems: inspection.problems,
              warnings: inspection.warnings,
              ledger: existing === undefined ? "baru" : `sudah tercatat (${existing.status})`,
            }
          })
          const ready = rows.filter((item) => item.problems.length === 0 && item.ledger === "baru").length
          return {
            content: [
              `Normalisasi ${rows.length} URL · ${ready} siap dikumpulkan · ${rows.length - ready} bermasalah/duplikat.`,
              "",
              ...rows.map((item) => {
                const notes = [...item.problems.map((problem) => `MASALAH: ${problem}`), ...item.warnings]
                return [
                  item.problems.length === 0 ? "OK  " : "BAD ",
                  item.key ?? "(tidak terbaca)",
                  ` · ${item.ledger}`,
                  notes.length === 0 ? "" : ` · ${notes.join("; ")}`,
                  item.problems.length > 0 || item.submission === undefined ? "" : `\n    submit: ${item.submission}`,
                ].join("")
              }),
            ].join("\n"),
            metadata: { rows, ready },
          }
        },
      })

      tools.add({
        name: "judol_harvest",
        options: { codemode: false },
        description: `Catat kandidat link ke ledger lokal tanpa menyentuh jaringan. Duplikat di dalam ledger ditolak supaya tidak ada dua entri dengan bentuk catat yang sama.

Balikan memisahkan mana yang benar-benar baru dan mana yang sudah dipegang. Ini ledger milikmu sendiri, bukan papan panitia: klaim tim lain baru ketahuan saat submit, jadi catat juga link yang kamu curigai sudah dipegang orang lain pada field notes.`,
        input: Schema.Struct({
          urls: Schema.Array(Schema.String).annotate({ description: "Kandidat URL yang mau dicatat." }),
          notes: Schema.optionalKey(Schema.String).annotate({
            description: "Catatan singkat, misalnya sumber atau alasan mencurigakan.",
          }),
        }),
        execute: async ({ urls, notes }) => {
          const ledger = await read(directory)
          const held = new Set(ledger.entries.map((entry) => entry.key))
          const at = new Date().toISOString()
          const added: string[] = []
          const skipped: string[] = []
          for (const url of urls) {
            const inspection = inspectUrl(url)
            const submission = submissionUrl(url)
            if (inspection.key === undefined || submission === undefined || inspection.problems.length > 0) {
              skipped.push(`${url} (${inspection.problems.join("; ") || "tidak terbaca"})`)
              continue
            }
            if (held.has(inspection.key)) {
              skipped.push(`${inspection.key} (sudah tercatat)`)
              continue
            }
            held.add(inspection.key)
            ledger.entries.push({
              key: inspection.key,
              url: submission,
              status: "candidate",
              ...(notes === undefined ? {} : { notes }),
              addedAt: at,
              updatedAt: at,
            })
            added.push(inspection.key)
          }
          if (added.length > 0) await write(directory, ledger)
          return {
            content: [
              `Ledger: +${added.length} baru, ${skipped.length} dilewati, total ${ledger.entries.length} kandidat.`,
              ...(added.length === 0 ? [] : ["", "Baru:", ...added.map((key) => `- ${key}`)]),
              ...(skipped.length === 0 ? [] : ["", "Dilewati:", ...skipped.map((item) => `- ${item}`)]),
            ].join("\n"),
            metadata: { added, skipped, total: ledger.entries.length },
          }
        },
      })

      tools.add({
        name: "judol_import",
        options: { codemode: false },
        description: `Impor daftar domain dari berkas CSV, TSV, atau teks satu-per-baris, lalu catat yang baru ke ledger.

Format yang diterima: satu domain per baris, atau CSV/TSV dengan header kolom url/domain/link/situs dan notes/catatan/keterangan/sumber. Baris kosong dan baris berawalan # dilewati, jadi daftar boleh diberi komentar.

Baris yang formatnya bermasalah dilewati dan dilaporkan beserta nomor barisnya. Balikan menyebut jumlah baru, duplikat, dan baris gagal.`,
        input: Schema.Struct({
          file: Schema.optionalKey(Schema.String).annotate({
            description: "Path berkas relatif terhadap workspace. Mutually exclusive dengan text.",
          }),
          text: Schema.optionalKey(Schema.String).annotate({
            description: "Isi daftar langsung, untuk tempel-cepat tanpa berkas.",
          }),
          notes: Schema.optionalKey(Schema.String).annotate({
            description: "Catatan yang diterapkan ke semua baris tanpa kolom catatan.",
          }),
        }),
        execute: async ({ file, text, notes }) => {
          if (file === undefined && text === undefined) return { content: "Isi salah satu: file atau text." }
          const raw = text ?? (await readFile(path.resolve(directory, file ?? ""), "utf8").catch(() => undefined))
          if (raw === undefined) return { content: `Tidak bisa membaca berkas: ${file}` }
          const parsed = parseList(raw)
          const ledger = await read(directory)
          const held = new Set(ledger.entries.map((entry) => entry.key))
          const at = new Date().toISOString()
          const added: string[] = []
          const duplicates: string[] = []
          const invalid: string[] = []
          for (const item of parsed.rows) {
            if (item.key === undefined || item.url === undefined || item.problems.length > 0) {
              invalid.push(`baris ${item.line}: ${item.raw} (${item.problems.join("; ") || "tidak terbaca"})`)
              continue
            }
            if (held.has(item.key)) {
              duplicates.push(item.key)
              continue
            }
            held.add(item.key)
            const note = [item.notes, notes].filter((value) => value !== undefined && value.length > 0).join(" · ")
            ledger.entries.push({
              key: item.key,
              url: item.url,
              status: "candidate",
              ...(note.length === 0 ? {} : { notes: note }),
              addedAt: at,
              updatedAt: at,
            })
            added.push(item.key)
          }
          if (added.length > 0) await write(directory, ledger)
          return {
            content: [
              `Impor (${parsed.format}${parsed.headerSkipped ? ", header terdeteksi" : ""}): ${parsed.rows.length} baris dibaca · +${added.length} baru · ${duplicates.length} duplikat · ${invalid.length} gagal.`,
              `Total ledger: ${ledger.entries.length} kandidat.`,
              ...(added.length === 0 ? [] : ["", "Baru:", ...added.map((key) => `- ${key}`)]),
              ...(duplicates.length === 0 ? [] : ["", "Duplikat:", ...duplicates.map((key) => `- ${key}`)]),
              ...(invalid.length === 0 ? [] : ["", "Gagal:", ...invalid.map((item) => `- ${item}`)]),
            ].join("\n"),
            metadata: { added, duplicates, invalid, total: ledger.entries.length },
          }
        },
      })

      tools.add({
        name: "judol_probe",
        options: { codemode: false },
        description: `Ambil satu halaman publik dengan GET read-only untuk memverifikasi apakah link masih hidup dan seberapa kuat indikasi perjudiannya. Tidak mengirim POST, tidak login, tidak melewati kontrol apa pun, dan menolak localhost atau alamat privat.

Balikan berisi status HTTP, URL akhir setelah redirect, judul halaman, keadaan halaman, skor indikasi 0-100, dan sinyal yang cocok. Redirect ke bentuk catat lain dicatat sebagai alias karena domain alternatif sering dipakai untuk menghindari pemblokiran.

Keadaan halaman membedakan \`active\` (benar-benar berisi) dari \`parked\` (domain parkir), \`blocked\` (blokir wilayah), dan \`empty\` (cangkang JS kosong). Ini penting: banyak domain di daftar blokir publik menjawab HTTP 200 tetapi isinya halaman parkir, dan mengirimkannya hanya membuang jatah submit untuk 0 poin.`,
        input: Schema.Struct({
          url: Schema.String.annotate({ description: "URL yang mau diperiksa." }),
          browser: Schema.optionalKey(Schema.Boolean).annotate({
            description:
              "Baca dengan Lightpanda (menjalankan JavaScript) supaya situs yang isinya dirender lewat skrip tetap terbaca. Default false: GET biasa lebih cepat dan sudah cukup untuk sebagian besar halaman.",
          }),
          updateLedger: Schema.optionalKey(Schema.Boolean).annotate({
            description: "Simpan hasil ke ledger bila link sudah tercatat. Default true.",
          }),
        }),
        execute: async ({ url, browser, updateLedger }) => {
          const inspection = inspectUrl(url)
          const target = submissionUrl(url)
          if (inspection.key === undefined || target === undefined || inspection.problems.length > 0)
            return { content: `Tidak bisa diperiksa: ${inspection.problems.join("; ") || "tidak terbaca"}` }
          if (isPrivateTarget(target)) return { content: "Ditolak: alamat lokal atau privat tidak boleh diperiksa." }

          const viaBrowser = browser === true
          const result = viaBrowser ? (await inspectMany([target], [inspection.key])).get(target) : await inspect(target, inspection.key)
          if (result === undefined || "error" in result) {
            const reason = result === undefined ? "tidak ada hasil" : result.error
            const hint = viaBrowser ? " Coba tanpa browser, atau pastikan Lightpanda terpasang." : ""
            return { content: `Gagal mengambil ${target}: ${reason}.${hint}` }
          }

          if (updateLedger !== false) {
            const ledger = await read(directory)
            const entry = ledger.entries.find((item) => item.key === inspection.key)
            if (entry !== undefined) {
              entry.score = result.score
              entry.signals = result.signals
              entry.finalUrl = result.finalUrl
              entry.title = result.title
              entry.httpStatus = result.status
              entry.kind = result.kind
              entry.indonesian = result.indonesian
              entry.checkedAt = new Date().toISOString()
              entry.updatedAt = entry.checkedAt
              if (result.alias !== undefined && !ledger.entries.some((item) => item.key === result.alias))
                ledger.entries.push({
                  key: result.alias,
                  url: submissionUrl(result.finalUrl) ?? result.finalUrl,
                  status: "candidate",
                  // Alias adalah bentuk catat dari halaman yang sama, jadi keadaan dan skornya ikut. Tanpa
                  // ini, alias tidak akan pernah lolos `verified()` karena `kind` belum diketahui.
                  score: result.score,
                  kind: result.kind,
                  indonesian: result.indonesian,
                  signals: result.signals,
                  finalUrl: result.finalUrl,
                  title: result.title,
                  httpStatus: result.status,
                  checkedAt: entry.updatedAt,
                  notes: `alias dari ${entry.key}`,
                  addedAt: entry.updatedAt,
                  updatedAt: entry.updatedAt,
                })
              await write(directory, ledger)
            }
          }

          return {
            content: [
              `${result.status} ${target}`,
              `akhir: ${result.finalUrl}`,
              `bentuk catat: ${inspection.key}${result.alias === undefined ? "" : ` (alias ${result.alias})`}`,
              `judul: ${result.title || "(kosong)"}`,
              `keadaan: ${result.kind}${result.kind === "active" ? "" : " · tidak layak submit"}`,
              `indikasi: ${result.score}/100 · ${strength(result.score)}`,
              `bahasa: ${Math.round(result.indonesian * 100)}% kemungkinan Indonesia`,
              ...(result.signals.length === 0 ? [] : [`sinyal: ${result.signals.join(", ")}`]),
              `dibaca dengan: ${viaBrowser ? "Lightpanda (JavaScript dijalankan)" : "GET biasa (tanpa JavaScript)"}`,
            ].join("\n"),
            metadata: { ...result, key: inspection.key, browser: viaBrowser },
          }
        },
      })

      tools.add({
        name: "judol_blocklist",
        options: { codemode: false },
        description: `Impor daftar blokir publik berformat hosts-file atau satu-domain-per-baris ke ledger.

Format yang dibaca: \`0.0.0.0 contoh.com\`, \`127.0.0.1 contoh.com\`, \`::1 contoh.com\`, atau \`contoh.com\` polos. Komentar \`#\` dan \`!\`, baris kosong, wildcard \`*.\`, dan titik akhir FQDN ditangani. Baris yang bukan domain sah dilewati tanpa dilaporkan satu per satu.

Sumber: pakai \`preset\` untuk daftar yang sudah dikenal, atau isi \`file\`/\`url\` sendiri. Preset \`trustpositif\` adalah daftar blokir resmi Komdigi (1,57 juta domain judol yang menyasar Indonesia) — paling relevan untuk lomba ini, dan TLD-nya sebagian besar bukan \`.id\`.

JANGAN pakai \`onlyIndonesian\` untuk daftar Indonesia: penyaring itu hanya melihat akhiran domain, sedangkan situs judol Indonesia justru kebanyakan memakai \`.com\`, \`.xyz\`, dan \`.site\`. Pakai \`onlyIndonesian\` hanya untuk daftar internasional yang ingin dibatasi ke domain Indonesia.

Tool ini tidak menghubungi situs judol mana pun; ia hanya membaca daftar teks. Batas ${maxImport} entri per impor, dan \`limit\` untuk kuota submit.

PENTING: verifikasi manual tetap wajib. Daftar publik bisa memuat entri usang, dan panitia bisa menganggap entri dari daftar publik sebagai duplikat.`,
        input: Schema.Struct({
          preset: Schema.optionalKey(Schema.String).annotate({
            description: `Sumber siap pakai: ${Object.keys(presets).join(", ")}.`,
          }),
          file: Schema.optionalKey(Schema.String).annotate({
            description: "Path berkas daftar relatif terhadap workspace.",
          }),
          url: Schema.optionalKey(Schema.String).annotate({
            description: "URL daftar publik yang mau diunduh, misalnya daftar hosts-file.",
          }),
          limit: Schema.optionalKey(Schema.Number).annotate({
            description: `Batasi jumlah domain yang dicatat. Default 200, maksimum ${maxImport}.`,
          }),
          onlyIndonesian: Schema.optionalKey(Schema.Boolean).annotate({
            description: "Hanya ambil domain berakhiran .id dan sejenisnya. Jangan dipakai untuk daftar Indonesia.",
          }),
          notes: Schema.optionalKey(Schema.String).annotate({
            description: "Catatan yang diterapkan ke semua entri baru.",
          }),
        }),
        execute: async ({ preset, file, url, limit, onlyIndonesian, notes }) => {
          const source = preset === undefined ? url : presetUrl(preset)
          if (preset !== undefined && source === undefined)
            return { content: `Preset tidak dikenal: ${preset}. Pilihan: ${Object.keys(presets).join(", ")}.` }
          if (file === undefined && source === undefined) return { content: "Isi salah satu: preset, file, atau url." }
          const raw =
            file !== undefined
              ? await readFile(path.resolve(directory, file), "utf8").catch(() => undefined)
              : await download(source ?? "")
          if (raw === undefined) return { content: `Tidak bisa membaca daftar: ${file ?? source}` }

          const parsed = parseBlocklist(raw)
          const filtered = onlyIndonesian === true ? parsed.domains.filter(isIndonesian) : parsed.domains
          const cap = Math.min(limit === undefined ? 200 : Math.max(0, Math.trunc(limit)), maxImport)
          const ledger = await read(directory)
          const held = new Set(ledger.entries.map((entry) => entry.key))
          const at = new Date().toISOString()
          const added: string[] = []
          let duplicates = 0
          for (const domain of filtered) {
            if (added.length >= cap) break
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
              ...(notes === undefined ? {} : { notes }),
              addedAt: at,
              updatedAt: at,
            })
            added.push(inspection.key)
          }
          if (added.length > 0) await write(directory, ledger)

          return {
            content: [
              `Daftar: ${parsed.domains.length} domain terbaca${parsed.skipped === 0 ? "" : `, ${parsed.skipped} baris dilewati`}${parsed.duplicates === 0 ? "" : `, ${parsed.duplicates} duplikat dalam daftar`}${onlyIndonesian === true ? `, ${filtered.length} berakhiran Indonesia` : ""}.`,
              `Dicatat: +${added.length} baru · ${duplicates} sudah ada · batas ${cap}.`,
              `Total ledger: ${ledger.entries.length} kandidat.`,
              ...(added.length === 0 ? [] : ["", "Contoh yang dicatat:", ...added.slice(0, 10).map((key) => `- ${key}`)]),
              ...(added.length <= 10 ? [] : [`- … dan ${added.length - 10} lainnya`]),
              "",
              onlyIndonesian === true
                ? "Peringatan: onlyIndonesian hanya melihat akhiran domain. Situs judol Indonesia justru kebanyakan memakai .com/.xyz/.site, jadi penyaring ini membuang sebagian besar isi daftar Indonesia."
                : "Verifikasi manual sebelum submit: daftar publik tidak menjamin isinya masih hidup atau belum pernah disubmit tim lain.",
              ...(parsed.domains.length > cap
                ? [`Daftar ini punya ${parsed.domains.length} domain; baru ${cap} yang dicatat. Naikkan limit untuk menambah (maksimum ${maxImport}).`]
                : []),
            ].join("\n"),
            metadata: { read: parsed.domains.length, added: added.length, duplicates, total: ledger.entries.length },
          }
        },
      })

      tools.add({
        name: "judol_report",
        options: { codemode: false },
        description: `Perbarui status entri, lalu susun urutan kerja dan ekspor berkas siap-submit.

Status mengikuti istilah panitia: candidate (belum disubmit), submitted (menunggu penilaian), valid (+1 poin), duplicate (0 poin), rejected (0 poin, link dilepas dan boleh disubmit ulang oleh siapa pun). Poin hanya dihitung dari status valid.

Ekspor menghasilkan daftar-submit.txt berisi satu URL per baris dan ringkasan.md untuk bahan write-up.`,
        input: Schema.Struct({
          update: Schema.optionalKey(
            Schema.Array(
              Schema.Struct({
                url: Schema.String.annotate({ description: "URL atau bentuk catat yang sudah ada di ledger." }),
                status: Schema.Literals(statusLiterals),
                notes: Schema.optionalKey(Schema.String),
              }),
            ),
          ).annotate({ description: "Perubahan status yang mau dicatat." }),
          export: Schema.optionalKey(Schema.Boolean).annotate({
            description: "Tulis daftar-submit.txt dan ringkasan.md. Default true.",
          }),
        }),
        execute: async ({ update, export: doExport }) => {
          const ledger = await read(directory)
          const updated: string[] = []
          for (const change of update ?? []) {
            const key = canonicalKey(change.url)
            const entry = ledger.entries.find((item) => item.key === key || item.key === change.url.trim())
            if (entry === undefined) {
              updated.push(`${change.url} (tidak ada di ledger)`)
              continue
            }
            entry.status = change.status
            if (change.notes !== undefined) entry.notes = change.notes
            entry.updatedAt = new Date().toISOString()
            updated.push(`${entry.key} -> ${entry.status}`)
          }
          if (updated.length > 0) await write(directory, ledger)

          const queue = verified(ledger)
          const rest = unverified(ledger)
          const foreign = queue.filter((entry) => (entry.indonesian ?? 0) < 0.3)
          const target = paths(directory)
          if (doExport !== false && queue.length > 0) {
            await writeFile(target.submit, queue.map((entry) => entry.url).join("\n") + "\n", { mode: 0o600 })
            await writeFile(target.summary, summary(ledger), { mode: 0o600 })
          }
          // Laporan HTML ditulis setiap kali ada isi, termasuk saat semua kandidat belum terverifikasi:
          // justru di situ bang perlu melihat mana yang harus dicek dulu.
          if (doExport !== false && pending(ledger).length > 0)
            await writeFile(target.report, report(ledger), { mode: 0o600 })

          return {
            content: [
              tally(ledger),
              ...(updated.length === 0 ? [] : ["", "Status diperbarui:", ...updated.map((item) => `- ${item}`)]),
              ...(queue.length === 0
                ? []
                : ["", `Siap submit (${queue.length}), skor tertinggi dulu:`, ...queue.map(row)]),
              ...(foreign.length === 0
                ? []
                : [
                    "",
                    `Perhatian: ${foreign.length} di antaranya skor bahasanya rendah — kemungkinan situs negara lain, bukan Indonesia:`,
                    ...foreign.map((entry) => `- ${entry.key} · ID ${Math.round((entry.indonesian ?? 0) * 100)}% · ${entry.title ?? "(judul kosong)"}`),
                    "Periksa dulu sebelum submit; situs yang bukan sasaran panitia tetap 0 poin.",
                  ]),
              ...(rest.length === 0
                ? []
                : [
                    "",
                    `Belum layak submit (${rest.length}) — parkir, blokir wilayah, cangkang kosong, atau mati:`,
                    ...rest.map((entry) => `${row(entry)} [${entry.kind ?? "mati"}]`),
                  ]),
              ...(doExport === false || queue.length === 0
                ? []
                : ["", `Ekspor: ${target.submit}, ${target.summary}, dan ${target.report}`]),
            ].join("\n"),
            metadata: { total: ledger.entries.length, pending: queue.length, unverified: rest.length },
          }
        },
      })
    })

    // ------------------------------------------------------------- commands

    await ctx.command.transform((commands) => {
      commands.add({
        name: "judol-scan",
        description: "Periksa kandidat dengan GET read-only [--limit N] [--force] [--since 7d] [--browser]",
        execute: async ({ sessionID, prompt, delivery }) => {
          const args = prompt.text.trim().split(/\s+/u).filter((part) => part.length > 0)
          const limitFlag = args.findIndex((part) => part === "--limit")
          const limit = limitFlag >= 0 ? Number.parseInt(args[limitFlag + 1] ?? "", 10) : Number.POSITIVE_INFINITY
          const force = args.includes("--force")
          const sinceFlag = args.findIndex((part) => part === "--since")
          const since = sinceFlag >= 0 ? parseSince(args[sinceFlag + 1]) : undefined
          // --browser memaksa semua kandidat dibaca dengan Lightpanda. Tanpa flag, browser hanya dipakai
          // untuk halaman yang GET biasa lihat sebagai cangkang kosong, karena itu satu-satunya kasus yang
          // GET tidak bisa jawab dan browser bisa.
          const forceBrowser = args.includes("--browser")

          const ledger = await read(directory)
          // Tanpa flag: periksa yang belum pernah dicek. --force: semua. --since: yang terakhir dicek sebelum
          // batas waktu itu, supaya domain yang pindah host bisa diperiksa ulang tanpa memindai seluruh ledger.
          // Memakai checkedAt, bukan updatedAt: updatedAt juga berubah saat status atau catatan diedit, sehingga
          // entri yang belum pernah diprobe akan salah dianggap sudah diperiksa.
          const queue = ledger.entries.filter((entry) => {
            if (since !== undefined) {
              if (entry.checkedAt === undefined) return true
              const checked = Date.parse(entry.checkedAt)
              return Number.isNaN(checked) || checked < since
            }
            return force || entry.score === undefined
          })
          const batch = queue.slice(0, Number.isFinite(limit) && limit > 0 ? limit : queue.length)

          if (batch.length === 0) {
            await ctx.session.synthetic({
              sessionID,
              text: `Scan: tidak ada kandidat untuk diperiksa. ${tally(ledger)}`,
              description: "Scan: antrean kosong",
              delivery,
              resume: false,
            })
            return
          }

          const failed: string[] = []
          let browsed = 0

          // Simpan hasil ke entri dan catat alias. Dipakai oleh jalur GET maupun jalur browser supaya
          // kedua jalur menulis keadaan yang sama ke ledger.
          const record = (entry: (typeof batch)[number], result: Inspection) => {
            entry.score = result.score
            entry.signals = result.signals
            entry.finalUrl = result.finalUrl
            entry.title = result.title
            entry.httpStatus = result.status
            entry.kind = result.kind
            entry.indonesian = result.indonesian
            entry.checkedAt = new Date().toISOString()
            entry.updatedAt = entry.checkedAt
            if (result.alias !== undefined && !ledger.entries.some((item) => item.key === result.alias))
              ledger.entries.push({
                key: result.alias,
                url: submissionUrl(result.finalUrl) ?? result.finalUrl,
                status: "candidate",
                // Alias adalah bentuk catat dari halaman yang sama, jadi keadaan dan skornya ikut. Tanpa
                // ini, alias tidak akan pernah lolos `verified()` karena `kind` belum diketahui.
                score: result.score,
                kind: result.kind,
                indonesian: result.indonesian,
                signals: result.signals,
                finalUrl: result.finalUrl,
                title: result.title,
                httpStatus: result.status,
                checkedAt: entry.updatedAt,
                notes: `alias dari ${entry.key}`,
                addedAt: entry.updatedAt,
                updatedAt: entry.updatedAt,
              })
          }

          // Tahap 1: GET biasa untuk semua kandidat. Dibatasi 6 permintaan paralel: cukup cepat untuk
          // ratusan baris, tetapi tidak membanjiri situs pihak ketiga maupun koneksi lokal.
          for (let index = 0; index < batch.length; index += 6) {
            await Promise.all(
              batch.slice(index, index + 6).map(async (entry) => {
                if (isPrivateTarget(entry.url)) {
                  failed.push(`${entry.key} (alamat privat)`)
                  return
                }
                const result = await inspect(entry.url, entry.key)
                if ("error" in result) {
                  failed.push(`${entry.key} (${result.error})`)
                  return
                }
                record(entry, result)
              }),
            )
          }

          // Tahap 2: halaman yang GET biasa hanya lihat sebagai cangkang kosong dibaca ulang dengan
          // Lightpanda. Hanya kasus ini yang layak dibayar dengan browser; halaman yang sudah terbaca
          // tidak perlu diulang karena hasilnya sama tetapi jauh lebih mahal.
          const needsBrowser = forceBrowser
            ? batch.filter((entry) => !failed.some((item) => item.startsWith(`${entry.key} `)))
            : batch.filter((entry) => entry.kind === "empty")
          if (needsBrowser.length > 0 && (await browserAvailable())) {
            const results = await inspectMany(
              needsBrowser.map((entry) => entry.url),
              needsBrowser.map((entry) => entry.key),
            )
            for (const entry of needsBrowser) {
              const result = results.get(entry.url)
              if (result === undefined || "error" in result) continue
              record(entry, result)
              browsed++
            }
          }

          await write(directory, ledger)

          const probed = ledger.entries.filter((entry) => entry.kind !== undefined)
          const strong = probed.filter((entry) => (entry.score ?? 0) >= 60)
          const medium = probed.filter((entry) => (entry.score ?? 0) >= 30 && (entry.score ?? 0) < 60)
          const kinds = (kind: string) => probed.filter((entry) => entry.kind === kind).length
          const message = [
            `Scan selesai: ${batch.length - failed.length}/${batch.length} diperiksa.`,
            tally(ledger),
            "",
            `Keadaan halaman: aktif ${kinds("active")} · parkir ${kinds("parked")} · blokir wilayah ${kinds("blocked")} · cangkang kosong ${kinds("empty")}.`,
            "Hanya halaman aktif yang masuk daftar submit; sisanya tetap 0 poin dan menghabiskan jatah submit.",
            ...(browsed === 0
              ? []
              : [
                  `${browsed} halaman dibaca ulang dengan Lightpanda karena GET biasa hanya melihat cangkang kosong.`,
                ]),
            ...(failed.length === 0 ? [] : ["", "Gagal:", ...failed.map((item) => `- ${item}`)]),
            "",
            `Indikasi kuat (>=60): ${strong.length}${strong.length === 0 ? "" : ` — ${strong.map((entry) => entry.key).join(", ")}`}`,
            `Indikasi sedang (30-59): ${medium.length}${medium.length === 0 ? "" : ` — ${medium.map((entry) => entry.key).join(", ")}`}`,
            "",
            "Skor indikasi hanya alat bantu prioritas, bukan penilaian panitia. Verifikasi manual sebelum submit.",
          ].join("\n")
          await ctx.session.synthetic({
            sessionID,
            text: message,
            description: `Scan: ${batch.length} kandidat diperiksa`,
            delivery,
            resume: false,
          })
        },
      })

      commands.add({
        name: "judol-import",
        description: "Impor daftar domain dari berkas CSV/TSV/teks ke ledger <path>",
        execute: async ({ sessionID, prompt, delivery }) => {
          const file = prompt.text.trim()
          if (file.length === 0) {
            await ctx.session.synthetic({
              sessionID,
              text: "Pakai: /judol-import <path-berkas>. Contoh: /judol-import daftar.csv",
              description: "Impor: path kosong",
              delivery,
              resume: false,
            })
            return
          }
          const raw = await readFile(path.resolve(directory, file), "utf8").catch(() => undefined)
          if (raw === undefined) {
            await ctx.session.synthetic({
              sessionID,
              text: `Tidak bisa membaca berkas: ${file}`,
              description: "Impor: berkas tidak terbaca",
              delivery,
              resume: false,
            })
            return
          }
          const parsed = parseList(raw)
          const ledger = await read(directory)
          const held = new Set(ledger.entries.map((entry) => entry.key))
          const at = new Date().toISOString()
          let added = 0
          let duplicates = 0
          const invalid: string[] = []
          for (const item of parsed.rows) {
            if (item.key === undefined || item.url === undefined || item.problems.length > 0) {
              invalid.push(`baris ${item.line}: ${item.raw}`)
              continue
            }
            if (held.has(item.key)) {
              duplicates++
              continue
            }
            held.add(item.key)
            ledger.entries.push({
              key: item.key,
              url: item.url,
              status: "candidate",
              ...(item.notes === undefined ? {} : { notes: item.notes }),
              addedAt: at,
              updatedAt: at,
            })
            added++
          }
          if (added > 0) await write(directory, ledger)
          await ctx.session.synthetic({
            sessionID,
            text: [
              `Impor ${file}: ${parsed.rows.length} baris · +${added} baru · ${duplicates} duplikat · ${invalid.length} gagal.`,
              `Total ledger: ${ledger.entries.length} kandidat.`,
              ...(invalid.length === 0 ? [] : ["", "Gagal:", ...invalid.slice(0, 20).map((item) => `- ${item}`)]),
            ].join("\n"),
            description: `Impor: +${added} kandidat`,
            delivery,
            resume: false,
          })
        },
      })
    })
  },
})

function tally(ledger: Ledger) {
  return `Ledger ${ledger.entries.length} entri · valid ${count(ledger, "valid")} · submitted ${count(ledger, "submitted")} · candidate ${count(ledger, "candidate")} · duplikat ${count(ledger, "duplicate")} · ditolak ${count(ledger, "rejected")}. Perkiraan poin: ${count(ledger, "valid")}.`
}

/** Domain berakhiran Indonesia: inti lomba ini, dan paling kecil kemungkinan salah negara. */
function isIndonesian(domain: string) {
  return /\.(?:id|co\.id|my\.id|web\.id|or\.id|ac\.id|sch\.id|net\.id|biz\.id)$/u.test(domain)
}

/**
 * Buang blok frontmatter YAML di awal SKILL.md.
 *
 * Skill.Info memisahkan metadata (`name`, `description`) dari isi, jadi isi tidak boleh membawa frontmatter
 * lagi — kalau tidak, model membaca `---` dan metadata mentah sebagai bagian dari aturan lomba.
 */
function stripFrontmatter(markdown: string) {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/u.exec(markdown)
  return match === null ? markdown : markdown.slice(match[0].length)
}

/**
 * Baca batas waktu untuk `--since`: `7d`, `24h`, `30m`, atau tanggal ISO `2026-12-01`.
 * Balikan berupa milidetik epoch, atau undefined bila bentuknya tidak dikenali.
 */
function parseSince(value: string | undefined) {
  if (value === undefined) return undefined
  const relative = /^(\d+)([dhm])$/u.exec(value.trim().toLowerCase())
  if (relative !== null) {
    const amount = Number.parseInt(relative[1] ?? "", 10)
    const unit = relative[2]
    const size = unit === "d" ? 86_400_000 : unit === "h" ? 3_600_000 : 60_000
    return Date.now() - amount * size
  }
  const absolute = Date.parse(value)
  return Number.isNaN(absolute) ? undefined : absolute
}

function strength(score: number) {
  if (score >= 60) return "kuat"
  return score >= 30 ? "sedang" : "lemah"
}
