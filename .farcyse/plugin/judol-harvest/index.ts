import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Plugin, Skill } from "@opencode/plugin"
import { Schema } from "effect"
import { parseList } from "./import.js"
import { parseBlocklist } from "./blocklist.js"
import { count, paths, pending, read, report, row, summary, unverified, verified, write, type Ledger } from "./ledger.js"
import { canonicalKey, inspectUrl, maxLength, submissionUrl } from "./normalize.js"
import { fetchBounded, inspect, inspectMany, isPrivateTarget, type Inspection } from "./probe.js"
import { browserAvailable } from "./browser.js"
import { download } from "./download.js"
import { maxImport, presetUrl, presets } from "./sources.js"
import { assess, cluster, namePatternOf, registeredDomain, type DomainSignals } from "./cluster.js"
import { deepProbe, escalate } from "./deep.js"
import { asnFacts, certificateFacts, dnsFacts, fingerprint, registrarOf, templateUnverified } from "./recon.js"
import { extractPayments, paymentCodes } from "./payments.js"
import { allItems, clusterCap, score } from "./items.js"
import { categoryLiterals, loadCase, renderDossier, saveCase, type CaseFile, type DossierResult } from "./dossier.js"
import { aiUsedLines, chat, netraKey, usageLog } from "./netra.js"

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
            "Aturan dan alur kerja Hackathon 303 Berantas Web Ilegal di Indo (IMPHNEN). Pakai saat memilih seed domain, mengumpulkan bukti, menyusun claims.json dan dossier.pdf, atau menghitung poin sebelum submit.",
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
        name: "judol_recon",
        options: { codemode: false },
        description: `Kumpulkan bukti identitas satu situs: header HTTP, IP, ASN, nameserver, MX, registrar, sidik jari sertifikat, favicon hash mmh3, ID pelacak, dan rantai redirect. Semua dari permintaan publik biasa; tidak ada login dan tidak ada pemindaian.

Dipakai untuk item EVID_ACTIVE (header, IP, ASN), EVID_FINGERPRINT (framework, hosting, registrar, CDN), ADS_NETWORK/ADS_AUDIT (ID pelacak), dan sebagai bahan sinyal klaster.

IP diambil dari record A/AAAA domain, bukan dari koneksi HTTP, karena klien HTTP sering hanya memakai IPv6 dan tidak memberi tahu alamatnya. ASN diambil dari Team Cymru (DNS biasa) sehingga yang dilaporkan adalah nomor AS sungguhan seperti AS13335, bukan rentang jaringan RDAP. Sidik jari sertifikat dibaca langsung dari koneksi TLS, karena nama SAN hampir selalu berisi domain itu sendiri dan karena itu tidak bisa dipakai menyatukan dua domain.

Handbook Bagian 5.4 menyatakan panitia mengambil sendiri HTML mentah, header, IP/ASN, DNS, favicon, dan sertifikat. Jadi jangan menyalin seluruh keluaran ini ke dossier — cukup yang menjadi dasar klaim. Tool ini menyimpannya ke berkas kasus supaya bisa dipakai ulang oleh judol_dossier.

Hasil juga menyebut batasnya: favicon hash memakai bentuk base64+newline yang sama dengan Shodan, jadi angkanya bisa dibandingkan langsung dengan hasil Shodan/FOFA.`,
        input: Schema.Struct({
          url: Schema.String.annotate({ description: "URL atau domain target." }),
          certificate: Schema.optionalKey(Schema.Boolean).annotate({
            description:
              "Ambil juga identitas sertifikat TLS (sidik jari SHA-256, penerbit, nama SAN). Cepat, sekitar satu detik. Default true.",
          }),
        }),
        execute: async ({ url, certificate }) => {
          const inspection = inspectUrl(url)
          const target = submissionUrl(url)
          if (inspection.key === undefined || target === undefined || inspection.problems.length > 0)
            return { content: `Tidak bisa diperiksa: ${inspection.problems.join("; ") || "tidak terbaca"}` }
          if (isPrivateTarget(target)) return { content: "Ditolak: alamat lokal atau privat tidak boleh diperiksa." }

          const domain = registeredDomain(inspection.key)
          const facts = await fingerprint(target)
          if ("error" in facts) return { content: `Gagal mengambil ${target}: ${facts.error}` }

          const [dns, registrar, certificate_] = await Promise.all([
            dnsFacts(domain),
            registrarOf(domain),
            certificate === false ? undefined : certificateFacts(domain),
          ])
          // IP diambil dari DNS, bukan dari `facts.ip`: klien HTTP tidak melaporkan alamat yang dipakai, dan
          // pada jaringan yang hanya punya IPv6 alamat itu tidak pernah terisi. A dulu, lalu AAAA.
          const ip = dns.a[0] ?? dns.aaaa[0]
          const asn = ip === undefined ? undefined : await asnFacts(ip)
          const san = certificate_?.names ?? []

          const caseFile = (await loadCase(directory, domain)) ?? newCase(domain)
          caseFile.active = {
            status: facts.status,
            finalUrl: facts.finalUrl,
            ...(facts.title === undefined ? {} : { title: facts.title }),
            ...(facts.server === undefined ? {} : { server: facts.server }),
            ...(facts.poweredBy === undefined ? {} : { poweredBy: facts.poweredBy }),
            ...(facts.cdn === undefined ? {} : { cdn: facts.cdn }),
            ...(ip === undefined ? {} : { ip }),
            ...(asn?.asn === undefined ? {} : { asn: asn.asn }),
            ...(asn?.name === undefined ? {} : { asnName: asn.name }),
            nameservers: dns.ns,
            mx: dns.mx,
            ...(registrar?.registrar === undefined ? {} : { registrar: registrar.registrar }),
            ...(registrar?.created === undefined ? {} : { registrarCreated: registrar.created }),
            ...(facts.redirects.length === 0 ? {} : { redirects: facts.redirects }),
          }
          caseFile.checkedAt = new Date().toISOString()
          caseFile.ads = {
            trackers: facts.trackers,
            ...(facts.borrowed === undefined || facts.borrowed.length === 0 ? {} : { borrowed: facts.borrowed }),
            ...(facts.redirects.length === 0 ? {} : { redirects: facts.redirects }),
          }
          await saveCase(directory, caseFile)

          return {
            content: [
              `${facts.status} ${target} -> ${facts.finalUrl}`,
              `judul: ${facts.title ?? "(kosong)"}`,
              `server: ${facts.server ?? "-"}${facts.cdn === undefined ? "" : ` (${facts.cdn})`}`,
              `x-powered-by: ${facts.poweredBy ?? "-"}`,
              `generator: ${facts.generator ?? "-"}`,
              `IP: ${ip ?? "-"}${ip !== undefined && dns.a.length > 1 ? ` (+${dns.a.length - 1} lain)` : ""}`,
              `ASN: ${asn === undefined ? "-" : `${asn.asn ?? "-"} ${asn.name ?? ""}`.trim()}`,
              `NS: ${dns.ns.join(", ") || "-"}`,
              `MX: ${dns.mx.join(", ") || "-"}`,
              `registrar: ${registrar?.registrar ?? "-"}${registrar?.created === undefined ? "" : ` (dibuat ${registrar.created})`}`,
              `favicon mmh3: ${facts.faviconHash ?? "-"}`,
              `sertifikat: ${certificate_ === undefined || certificate_.fingerprint === undefined ? "-" : `${certificate_.fingerprint.slice(0, 17)}… (${certificate_.issuer ?? "-"})`}`,
              `pelacak: ${facts.trackers.map((tracker) => `${tracker.kind}:${tracker.id}`).join(", ") || "-"}`,
              ...(facts.borrowed === undefined || facts.borrowed.length === 0
                ? []
                : [
                    `TEMPLATE CURIAN: ${facts.borrowed.length} sinyal di atas milik ${facts.borrowed[0]?.owner ?? "pihak ketiga"}, bukan operator. Halaman ini menyalin HTML pihak ketiga, jadi ID pelacak dan faviconnya tidak boleh dipakai sebagai bukti klaster.`,
                  ]),
              `SAN sertifikat: ${san.length === 0 ? "-" : `${san.length} nama, mis. ${san.slice(0, 6).join(", ")}`}`,
              "",
              `Berkas kasus: ${inspection.key === domain ? domain : `${domain} (dari ${inspection.key})`}`,
              "Yang perlu masuk dossier hanya yang menjadi dasar klaim (Handbook 5.4).",
            ].join("\n"),
            metadata: { domain, ...facts, ip, dns, asn, registrar, certificate: certificate_, san },
          }
        },
      })

      tools.add({
        name: "judol_siblings",
        options: { codemode: false },
        description: `Cari domain saudara satu merek dari daftar blokir publik, tanpa menghubungi situs judol mana pun.

judol_cluster butuh daftar domain sebagai masukan, dan tidak ada yang bisa menyusun daftar itu sendiri. Halaman seed biasanya hanya memuat satu atau dua mirror, sedangkan KLASTER_10 menuntut sepuluh domain terverifikasi. Tool ini menutup celah itu dengan memakai sinyal yang tidak bisa tersalin dari template: pola seri nama domain (Handbook Lampiran A.2). Pola diturunkan dari seed sendiri — koko5000-ax.com menghasilkan koko5000-* — lalu dicocokkan ke daftar blokir resmi Komdigi (TrustPositif, 1,57 juta domain).

Yang dikerjakan hanya membaca daftar teks publik. Tidak ada permintaan HTTP ke domain judol, jadi cepat: pencocokan 1,57 juta baris selesai tanpa jaringan per domain.

PENTING: masuknya sebuah domain ke daftar blokir BUKAN bukti satu operator. Daftar itu mencatat apa yang pernah diblokir, bukan siapa pemiliknya, dan banyak entri sudah mati atau berpindah tangan. Domain yang dikembalikan di sini hanya KANDIDAT; judol_cluster tetap wajib membuktikan klaster dengan minimal dua kelas sinyal independen (Handbook 6.3). Jangan mengklaim KLASTER_* hanya karena dua domain berpola nama sama.`,
        input: Schema.Struct({
          seed: Schema.String.annotate({ description: "Domain utama laporan; pola namanya diturunkan dari sini." }),
          preset: Schema.optionalKey(Schema.String).annotate({
            description: `Sumber siap pakai: ${Object.keys(presets).join(", ")}. Default trustpositif.`,
          }),
          file: Schema.optionalKey(Schema.String).annotate({
            description: "Berkas daftar lokal, relatif terhadap workspace. Menimpa preset.",
          }),
          url: Schema.optionalKey(Schema.String).annotate({ description: "URL daftar publik lain." }),
          limit: Schema.optionalKey(Schema.Number).annotate({
            description: `Batas jumlah kandidat yang dikembalikan. Default 200, maksimum ${maxImport}.`,
          }),
        }),
        execute: async ({ seed, preset, file, url, limit }) => {
          const domain = registeredDomain(inspectUrl(seed).key ?? seed)
          const pattern = namePatternOf(domain)
          if (pattern === undefined)
            return {
              content: [
                `${domain} tidak punya pola seri nama domain, jadi tidak ada saudara yang bisa dicari lewat nama.`,
                "",
                "Pola seri mensyaratkan prefiks berisi angka (mis. koko5000-*, ultra88-*, toto188-*). Kata umum seperti link-*, main-*, dan daftar-* sengaja tidak dipakai: pola semacam itu akan menggabungkan ratusan situs yang tidak berhubungan, dan klaim klasternya gugur saat audit.",
                "",
                "Untuk seed seperti ini, anggota klaster hanya bisa datang dari mirror di halaman itu sendiri atau dari ID pelacak yang sama. Jalankan judol_recon, lihat mirror-nya, lalu masukkan domain itu ke judol_cluster.",
              ].join("\n"),
            }

          const source = presetUrl(preset ?? "trustpositif")
          if (file === undefined && url === undefined && source === undefined)
            return { content: `Preset tidak dikenal: ${preset}. Pilihan: ${Object.keys(presets).join(", ")}.` }
          const raw =
            file !== undefined
              ? await readFile(path.resolve(directory, file), "utf8").catch(() => undefined)
              : await download(url ?? source ?? "")
          if (raw === undefined) return { content: `Tidak bisa membaca daftar: ${file ?? url ?? source}` }

          const parsed = parseBlocklist(raw)
          const matches = parsed.domains.filter((candidate) => candidate !== domain && namePatternOf(candidate) === pattern)
          const cap = Math.min(limit === undefined ? 200 : Math.max(1, Math.trunc(limit)), maxImport)
          const returned = matches.slice(0, cap).toSorted()

          return {
            content: [
              `Pola ${pattern} · ${parsed.domains.length} domain di daftar · ${matches.length} cocok · ${returned.length} dikembalikan.`,
              ...(returned.length === 0
                ? [
                    "",
                    "Tidak ada saudara berpola sama di daftar ini. Merek baru sering belum tercatat. Pakai mirror dari halaman seed, atau ganti seed.",
                  ]
                : ["", ...returned.map((candidate) => `- ${candidate}`)]),
              ...(matches.length > returned.length
                ? ["", `Masih ada ${matches.length - returned.length} lainnya; naikkan limit untuk melihat (maksimum ${maxImport}).`]
                : []),
              "",
              "Langkah berikutnya: masukkan seed bersama daftar ini ke judol_cluster. Pola nama saja hanya SATU kelas sinyal; KLASTER_SIG2 dan seterusnya menuntut kelas kedua yang independen.",
              "Verifikasi juga bahwa tiap domain masih hidup. Domain mati atau parkir tidak boleh ikut diklaim: melaporkan domain mati secara massal adalah pelanggaran (Handbook 7.2).",
            ].join("\n"),
            metadata: { seed: domain, pattern, matched: matches.length, candidates: returned, source: file ?? url ?? source },
          }
        },
      })

      tools.add({
        name: "judol_cluster",
        options: { codemode: false },
        description: `Kelompokkan beberapa domain menjadi klaster operator memakai sinyal yang diakui handbook, lalu hitung item KLASTER_* yang benar-benar didukung buktinya.

Sinyal kuat: favicon mmh3, ID pelacak, sidik jari sertifikat TLS, sertifikat APK, kemiripan konten, pola nama domain. Sinyal lemah: NS pair, IP, ASN. Sesuai Handbook Bagian 6.3 dan glosarium, sinyal lemah TIDAK boleh berdiri sendiri: pasangan domain yang hanya berbagi NS atau IP akan dibuang sebelum penggabungan, karena ratusan domain Cloudflare akan tampak "satu klaster" dan klaimnya gugur saat audit.

Sidik jari sertifikat dipakai sebagai nilai sinyal, bukan daftar nama SAN. Nama SAN hampir selalu berisi domain itu sendiri, jadi dua domain berbeda tidak mungkin berbagi nilai itu; sertifikat yang sama bisa, dan panitia dapat memeriksanya dengan openssl s_client.

Keluaran menyebut kode klaster yang layak (SIG1/SIG2/KLASTER_3/KLASTER_10) beserta alasannya, dan menolak memberi kode bila klaster hanya bersandar pada sinyal lemah. Subdomain otomatis dilipat ke domain terdaftar supaya tidak dihitung berkali-kali (Lampiran C).`,
        input: Schema.Struct({
          domains: Schema.Array(Schema.String).annotate({
            description: "Domain yang mau dikelompokkan. Boleh URL; subdomain dilipat ke domain terdaftar.",
          }),
          seed: Schema.optionalKey(Schema.String).annotate({
            description: "Domain utama laporan. Klaster yang memuatnya disimpan ke berkas kasus untuk dossier.",
          }),
          certificate: Schema.optionalKey(Schema.Boolean).annotate({
            description:
              "Ambil juga sidik jari sertifikat TLS tiap domain sebagai sinyal klaster. Cepat. Default true.",
          }),
        }),
        execute: async ({ domains, seed, certificate }) => {
          const keys = [...new Set(domains.flatMap((domain) => inspectUrl(domain).key ?? []).map(registeredDomain))]
          if (keys.length < 2) return { content: "Butuh minimal 2 domain terdaftar untuk membentuk klaster." }

          const signals: DomainSignals[] = []
          const failures: string[] = []
          const templateNotes: string[] = []
          for (const domain of keys) {
            const facts = await fingerprint(`https://${domain}/`)
            if ("error" in facts) {
              failures.push(`${domain} (${facts.error})`)
              continue
            }
            const presented = certificate === false ? undefined : await certificateFacts(domain)
            // Sinyal yang berasal dari template curian dibuang sebelum pengelompokan. Tanpa ini, delapan
            // situs judol yang memakai template TeePublic yang sama akan tampak "satu operator" hanya karena
            // ID pelacak dan favicon pemilik template ikut tersalin.
            const borrowed = new Set((facts.borrowed ?? []).map((entry) => entry.value))
            const templateOwned = (facts.borrowed?.length ?? 0) > 0
            // Pelacak pada halaman yang menyalin template hanya boleh dipakai sebagai sinyal bila
            // kepemilikannya benar-benar diperiksa. Kalau halaman pemilik tidak bisa diambil (bonanza.com
            // menjawab 403), ID itu bisa saja milik template, dan memakainya akan menggabungkan domain yang
            // tidak berhubungan.
            const unverified = templateUnverified(facts.borrowed)
            const ownTrackers = unverified
              ? []
              : facts.trackers.map((entry) => `${entry.kind}:${entry.id}`).filter((value) => !borrowed.has(value))
            if (templateOwned) {
              const owner = facts.borrowed?.[0]?.owner ?? "pihak ketiga"
              templateNotes.push(
                `${domain}: ${facts.borrowed?.length ?? 0} sinyal berasal dari template ${owner} dan tidak dipakai untuk klaster (${(facts.borrowed ?? []).map((entry) => entry.value).slice(0, 3).join(", ")}).${unverified ? ` Halaman pemilik ${owner} tidak bisa diperiksa, jadi pelacaknya juga dibuang karena kepemilikannya tidak terbukti.` : ""}`,
              )
            }
            signals.push({
              domain,
              // Favicon ikut dibuang bila halaman terbukti menyalin template: berkas ikon itu milik template,
              // dan pada data nyata dua situs judol berbeda memakai ikon yang byte-nya identik karena
              // menyalin halaman yang sama.
              ...(facts.faviconHash === undefined || templateOwned ? {} : { favicon: facts.faviconHash }),
              ...(ownTrackers.length === 0 ? {} : { trackers: ownTrackers }),
              ...(presented?.fingerprint === undefined ? {} : { certificate: presented.fingerprint }),
              ...(facts.title === undefined ? {} : { content: facts.title }),
              ...(namePatternOf(domain) === undefined ? {} : { namePattern: namePatternOf(domain) }),
            })
          }

          const clusters = cluster(signals)
          const assessment = assess(clusters)
          const usable = clusters
            .map((entry, index) => ({ entry, check: assessment[index] as (typeof assessment)[number] }))
            .filter((pair) => pair.check.codes.length > 0)

          const seedDomain = seed === undefined ? undefined : registeredDomain(inspectUrl(seed).key ?? seed)
          const owned = seedDomain === undefined ? undefined : usable.find((pair) => pair.entry.domains.includes(seedDomain))
          if (seedDomain !== undefined && owned !== undefined) {
            const caseFile = (await loadCase(directory, seedDomain)) ?? newCase(seedDomain)
            // Sinyal bersama dikelompokkan per (kelas, nilai). Inilah yang dipakai dossier dan penghitung
            // KLASTER_*: dua domain yang berbagi GTM yang sama membentuk satu sinyal, bukan dua.
            const shared = [
              ...new Map(
                owned.entry.edges.map((edge) => [
                  `${edge.signal}\u0000${edge.value}`,
                  { signal: edge.signal, value: edge.value, domains: [] as string[] },
                ]),
              ).values(),
            ].map((entry) => ({
              ...entry,
              domains: owned.entry.edges
                .filter((edge) => edge.signal === entry.signal && edge.value === entry.value)
                .flatMap((edge) => [edge.a, edge.b])
                .filter((domain, index, list) => list.indexOf(domain) === index)
                .toSorted(),
            }))
            // Tanggal pendaftaran dipakai KLASTER_DOSSIER untuk timeline rotasi. Diambil hanya untuk anggota
            // klaster yang menang, supaya satu kali pengelompokan tidak melakukan puluhan permintaan RDAP yang
            // tidak terpakai. Dibatasi enam sekaligus agar rdap.org tidak membalas dengan pembatasan laju.
            const registered: { domain: string; registrar?: string; created?: string }[] = []
            for (let offset = 0; offset < owned.entry.domains.length; offset += 6) {
              const batch = owned.entry.domains.slice(offset, offset + 6)
              const infos = await Promise.all(
                batch.map(async (domain) => ({ domain, info: await registrarOf(domain).catch(() => undefined) })),
              )
              for (const entry of infos)
                if (entry.info !== undefined) registered.push({ domain: entry.domain, ...entry.info })
            }

            caseFile.cluster = {
              domains: owned.entry.domains.map((domain) => {
                const signal = signals.find((entry) => entry.domain === domain)
                const date = registered.find((entry) => entry.domain === domain)
                // Kelas sinyal per domain dihitung dari sisi graf yang menyentuh domain itu saja, supaya
                // domain yang hanya berbagi satu sinyal tidak ikut diklaim berbagi sinyal lain.
                const classes = [
                  ...new Set(
                    owned.entry.edges.filter((edge) => edge.a === domain || edge.b === domain).map((edge) => edge.signal),
                  ),
                ].toSorted()
                return {
                  domain,
                  ...(signal?.favicon === undefined ? {} : { favicon: signal.favicon }),
                  ...(signal?.trackers?.[0] === undefined ? {} : { tracker: signal.trackers[0] }),
                  ...(date?.created === undefined ? {} : { registered: date.created }),
                  ...(date?.registrar === undefined ? {} : { registrar: date.registrar }),
                  classes,
                }
              }),
              shared,
              nameservers: owned.entry.edges
                .filter((edge) => edge.signal === "nameserver")
                .flatMap((edge) => edge.value.split(","))
                .slice(0, 4),
              weakNote:
                owned.check.weak.length === 0
                  ? "Klaster ini tidak memakai sinyal lemah sama sekali."
                  : `Peringatan metodologis: ${owned.check.weak.join(", ")} dipakai sebagai sinyal kelas lemah, bukan bukti tunggal.`,
            }
            caseFile.checkedAt = new Date().toISOString()
            await saveCase(directory, caseFile)
          }

          return {
            content: [
              `${keys.length} domain diperiksa · ${clusters.length} kelompok terdeteksi · ${usable.length} klaster sah.`,
              ...(failures.length === 0 ? [] : ["", "Gagal diambil:", ...failures.map((item) => `- ${item}`)]),
              ...(templateNotes.length === 0
                ? []
                : [
                    "",
                    "PERINGATAN: sinyal dari template pihak ketiga dibuang sebelum pengelompokan.",
                    "Situs judol sering menyalin mentah HTML toko online, sehingga ID pelacak dan favicon pemilik template ikut tersalin. Dua situs dengan template sama bukan satu operator.",
                    ...templateNotes.map((note) => `- ${note}`),
                  ]),
              "",
              ...(usable.length === 0
                ? [
                    "Tidak ada klaster yang layak diklaim. Klaim KLASTER_* yang tidak didukung ≥2 kelas sinyal independen akan dikoreksi panitia.",
                  ]
                : usable.flatMap((pair) => [
                    `Klaster ${pair.entry.domains.length} domain · ${pair.check.codes.join(", ")} · kuat: ${pair.check.strong.join(", ")}${pair.check.weak.length === 0 ? "" : ` · lemah: ${pair.check.weak.join(", ")}`}`,
                    ...pair.entry.domains.map((domain) => `  - ${domain}`),
                    ...pair.entry.edges
                      .filter((edge) => !["ip", "asn"].includes(edge.signal))
                      .slice(0, 6)
                      .map((edge) => `    ${edge.signal}: ${edge.value}`),
                    "",
                  ])),
              ...(seedDomain === undefined
                ? []
                : [owned === undefined
                    ? `Catatan: ${seedDomain} tidak masuk klaster sah mana pun, jadi tidak ada yang disimpan ke berkas kasus.`
                    : `Disimpan ke berkas kasus ${seedDomain} untuk dipakai judol_dossier.`]),
              "",
              "Sinyal lemah (NS/IP/ASN) tidak pernah menjadi dasar klaster sendirian (Handbook 6.3).",
            ].join("\n"),
            metadata: {
              clusters: clusters.map((entry) => entry.domains),
              codes: usable.flatMap((pair) => pair.check.codes),
              failures,
            },
          }
        },
      })

      tools.add({
        name: "judol_payments",
        options: { codemode: false },
        description: `Ekstrak instrumen pembayaran dari halaman deposit publik: rekening bank, e-wallet, QRIS (NMID), dan virtual account.

Setiap item PAY_* bernilai 4 poin, jadi ini sumber poin terbesar per usaha. Handbook Bagian 12 menegaskan nomor rekening dan nama pemilik boleh dicantumkan karena memang dipublikasikan situs itu sendiri.

Hanya membaca teks yang sudah terpampang: tidak login, tidak membuka panel, tidak menebak. Nomor yang tidak lolos pemeriksaan format dibuang, karena klaim PAY_* yang salah akan dikoreksi panitia. Nomor HP 10-13 digit hanya diterima sebagai e-wallet, bukan rekening bank, supaya nomor pelanggan yang lewat di halaman tidak salah diklaim.`,
        input: Schema.Struct({
          url: Schema.String.annotate({ description: "URL halaman deposit." }),
          seed: Schema.optionalKey(Schema.String).annotate({
            description: "Domain utama laporan; hasil disimpan ke berkas kasusnya.",
          }),
          browser: Schema.optionalKey(Schema.Boolean).annotate({
            description: "Baca dengan Lightpanda bila daftar rekening dirender JavaScript. Default false.",
          }),
        }),
        execute: async ({ url, seed, browser }) => {
          const target = submissionUrl(url)
          if (target === undefined) return { content: "URL tidak terbaca." }
          if (isPrivateTarget(target)) return { content: "Ditolak: alamat lokal atau privat tidak boleh diperiksa." }

          const page = browser === true ? (await inspectMany([target], ["payments"])).get(target) : await inspect(target, "payments")
          if (page === undefined || "error" in page) {
            const reason = page === undefined ? "tidak ada hasil" : page.error
            return { content: `Gagal mengambil ${target}: ${reason}` }
          }
          // `inspect` hanya mengembalikan ringkasan; teks halaman diambil ulang di sini karena ekstraksi
          // pembayaran butuh HTML mentah, bukan skor.
          const raw = await fetchBounded(target).catch(() => undefined)
          const html = raw === undefined || "error" in raw ? "" : raw.body
          if (html.length === 0) return { content: `Tidak bisa membaca isi ${target}.` }

          const map = extractPayments(html)
          const codes = paymentCodes(map)
          const domain = registeredDomain(inspectUrl(seed ?? target).key ?? target)
          const caseFile = (await loadCase(directory, domain)) ?? newCase(domain)
          caseFile.payments = map
          caseFile.checkedAt = new Date().toISOString()
          await saveCase(directory, caseFile)

          const rows = [
            ...map.banks.map((bank) => `Bank     ${bank.bank} ${bank.number}${bank.holder === undefined ? "" : ` a/n ${bank.holder}`}`),
            ...map.ewallets.map((wallet) => `E-wallet ${wallet.provider} ${wallet.number}${wallet.holder === undefined ? "" : ` a/n ${wallet.holder}`}`),
            ...map.qris.map((qris) => `QRIS     ${qris.nmid ?? "(tanpa NMID)"}${qris.merchant === undefined ? "" : ` · ${qris.merchant}`}`),
            ...map.virtualAccounts.map((va) => `VA       ${va.number ?? va.prefix} · ${va.gateway ?? "gateway tidak dikenali"}`),
          ]
          return {
            content: [
              `${target} · ${rows.length} instrumen ditemukan · ${codes.join(", ") || "tidak ada kode yang layak diklaim"}`,
              ...(rows.length === 0 ? [] : ["", ...rows]),
              "",
              `Minimal deposit: ${map.minimum ?? "-"} · jam operasional: ${map.hours ?? "-"}`,
              `Disimpan ke berkas kasus ${domain}.`,
              ...(rows.length === 0
                ? [
                    "Halaman ini tidak menampilkan instrumen apa pun. Coba halaman /deposit, /daftar, atau /cara-deposit; jangan mengklaim PAY_* tanpa nomor.",
                  ]
                : []),
            ].join("\n"),
            metadata: { domain, codes, ...map },
          }
        },
      })

      tools.add({
        name: "judol_deep",
        options: { codemode: false },
        description: `Periksa path terbuka yang disebut Handbook Bagian 8 butir 6: .git, .env, log, sourcemap, directory listing, backup .sql, phpMyAdmin, APK. Semuanya GET read-only.

Batas yang dipegang: hanya GET ke URL yang bisa dibuka siapa saja tanpa kredensial. Tidak mengirim payload serangan, tidak menebak kata sandi, tidak mencoba login, tidak menulis apa pun. DEEP_WRITE sengaja TIDAK diotomatiskan karena mengubah situs pihak ketiga dan handbook mewajibkannya dikembalikan — item itu hanya bisa diklaim manual dengan bukti before-after.

18 permintaan tetap, bukan wordlist. Setiap hasil menyimpan status HTTP dan kutipan pendek, karena panitia menguji apakah klaim tekstual benar-benar ada di respons mentah (Bagian 6.3 butir 3). Nilai rahasia tidak disensor: Bagian 12 meminta nama dan nilai variabel dilampirkan lengkap.`,
        input: Schema.Struct({
          url: Schema.String.annotate({ description: "Origin situs, misalnya https://contoh-slot123.xyz" }),
          seed: Schema.optionalKey(Schema.String).annotate({
            description: "Domain utama laporan; hasil disimpan ke berkas kasusnya.",
          }),
        }),
        execute: async ({ url, seed }) => {
          const target = submissionUrl(url)
          if (target === undefined) return { content: "URL tidak terbaca." }
          if (isPrivateTarget(target)) return { content: "Ditolak: alamat lokal atau privat tidak boleh diperiksa." }

          const origin = new URL(target).origin
          const report = await deepProbe(origin)
          const domain = registeredDomain(inspectUrl(seed ?? target).key ?? target)
          const caseFile = (await loadCase(directory, domain)) ?? newCase(domain)
          caseFile.deep = report
          caseFile.checkedAt = new Date().toISOString()
          await saveCase(directory, caseFile)

          const open = report.probes.filter((probe) => probe.readable)
          const closed = report.probes.filter((probe) => !probe.readable)
          return {
            content: [
              `${origin} · ${report.probes.length} path diperiksa · ${open.length} terbaca · kode: ${report.codes.join(", ") || "tidak ada"}`,
              ...(report.catchAll
                ? [
                    "",
                    "PERINGATAN: situs menjawab HTTP 200 untuk path acak yang tidak mungkin ada (catch-all). Probe yang isinya sama persis dengan halaman fallback itu ditolak; probe yang isinya berbeda tetap dinilai apa adanya.",
                  ]
                : []),
              ...(open.length === 0
                ? []
                : [
                    "",
                    "Terbaca:",
                    ...open.flatMap((probe) => [
                      `- ${probe.code} ${probe.path} · ${probe.status} · ${probe.bytes} byte`,
                      ...probe.excerpt.split("\n").slice(0, 4).map((line) => `    ${line.slice(0, 160)}`),
                    ]),
                  ]),
              "",
              "Tidak terbuka (tidak diklaim):",
              ...closed.slice(0, 18).map((probe) => `- ${probe.path} · ${probe.status}`),
              "",
              ...escalate(report.probes),
              "",
              `Disimpan ke berkas kasus ${domain}.`,
            ].join("\n"),
            metadata: { domain, codes: report.codes, probes: report.probes.length, catchAll: report.catchAll },
          }
        },
      })

      tools.add({
        name: "judol_score",
        options: { codemode: false },
        description: `Hitung poin satu set klaim dengan aturan Handbook Bagian 6.1, persis seperti pipeline panitia.

Aturan yang diterapkan: kode tak dikenal tidak dinilai; milestone ACT_* diambil tertinggi (bukan dijumlahkan); cap ${clusterCap} poin per klaster; klaster ke-5 dan seterusnya bernilai x0,5; poin 5 hanya sah bila ada item poin 1-4 yang valid; item JURI tidak dinilai tanpa minimal satu item AUTO.

Pakai ini sebelum submit untuk melihat berapa poin yang benar-benar berlaku, bukan jumlah mentah. Balikan juga menampilkan berapa poin yang dipotong cap, supaya jelas bahwa menumpuk klaim tipis tidak menambah nilai.`,
        input: Schema.Struct({
          claims: Schema.Array(
            Schema.Struct({
              item_code: Schema.String.annotate({ description: "Kode dari Lampiran A." }),
              cluster: Schema.optionalKey(Schema.String).annotate({
                description: "Domain atau nama klaster. Klaim tanpa klaster dihitung sebagai satu klaster.",
              }),
            }),
          ),
          reportedByOthers: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
            description: "Klaster yang sudah dilaporkan tim lain; klaim di dalamnya hanya dapat kredit konfirmasi 0,1x.",
          }),
          list: Schema.optionalKey(Schema.Boolean).annotate({ description: "Tampilkan seluruh katalog item_code." }),
        }),
        execute: async ({ claims, reportedByOthers, list }) => {
          if (list === true)
            return {
              content: [
                "Katalog item_code (Lampiran A):",
                ...allItems().map(
                  (entry) => `${entry.code.padEnd(20)} ${String(entry.points).padStart(2)} poin · ${entry.verification.padEnd(4)} · ${entry.basis}`,
                ),
              ].join("\n"),
            }
          if (claims.length === 0) return { content: "Tidak ada klaim. Isi `claims`, atau pakai list=true untuk melihat katalog." }

          const result = score(
            claims.map((claim) => ({ code: claim.item_code, ...(claim.cluster === undefined ? {} : { cluster: claim.cluster }) })),
            { ...(reportedByOthers === undefined ? {} : { clustersReportedByOthers: reportedByOthers }) },
          )
          return {
            content: [
              `Total berlaku: ${result.total} poin · mentah ${result.raw} · dipotong aturan ${Math.round((result.raw - result.total) * 100) / 100}.`,
              "",
              ...result.claims.map(
                (entry) =>
                  `${entry.code.padEnd(20)} ${String(entry.points).padStart(2)} poin · ${entry.verification.padEnd(4)} · dikreditkan ${entry.credited}${entry.note === undefined ? "" : ` · ${entry.note}`}`,
              ),
              ...(result.notes.length === 0 ? [] : ["", "Catatan aturan:", ...result.notes.map((note) => `- ${note}`)]),
              ...(result.unknown.length === 0
                ? []
                : ["", `Kode tidak dikenal (tidak dinilai sama sekali): ${result.unknown.join(", ")}`]),
              "",
              "Poin mentah bukan skor. Yang berlaku adalah angka pertama di atas.",
            ].join("\n"),
            metadata: { total: result.total, raw: result.raw, unknown: result.unknown },
          }
        },
      })

      tools.add({
        name: "judol_case",
        options: { codemode: false },
        description: `Kelola berkas kasus satu seed domain: lihat isinya, isi ringkasan/judul/kata kunci, catat tindakan abuse, atau tandai bagian yang sengaja tidak dikerjakan.

Berkas kasus adalah bahan mentah dossier. Tool recon, cluster, payments, dan deep mengisinya otomatis; tool ini untuk bagian yang hanya bisa diisi manusia: identitas tim, kontak, kata kunci promosi yang benar-benar terlihat, nomor tiket abuse, dan klaim legal.

Nomor tiket harus ditulis persis seperti di situs asal (Lampiran C). Bagian `+"`notDone`"+` sengaja ada supaya audit tahu apa yang tidak dikerjakan, bukan mengira ada yang disembunyikan.`,
        input: Schema.Struct({
          seed: Schema.String.annotate({ description: "Domain utama laporan." }),
          view: Schema.optionalKey(Schema.Boolean).annotate({ description: "Tampilkan isi berkas kasus. Default true bila tidak ada perubahan." }),
          submissionId: Schema.optionalKey(Schema.String).annotate({ description: "Submission ID dari dashboard imphnen." }),
          team: Schema.optionalKey(Schema.String).annotate({ description: "Nama tim." }),
          contact: Schema.optionalKey(Schema.String).annotate({ description: "Email ketua tim." }),
          category: Schema.optionalKey(Schema.Literals(categoryLiterals)).annotate({ description: "Kategori klaim." }),
          foundAt: Schema.optionalKey(Schema.String).annotate({
            description: "Waktu temuan, ISO 8601 dengan zona waktu. Tidak boleh mundur >24 jam dari submit.",
          }),
          summary: Schema.optionalKey(Schema.String).annotate({ description: "Ringkasan untuk sampul dossier." }),
          keywords: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
            description: "Kata kunci promosi yang benar-benar terlihat di halaman.",
          }),
          mirrors: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
            description: "Domain mirror dari halaman link alternatif.",
          }),
          actions: Schema.optionalKey(
            Schema.Array(
              Schema.Struct({
                channel: Schema.String.annotate({ description: "Mis. 'Abuse hosting', 'Aduan Komdigi', 'Tiket abuse'." }),
                target: Schema.String.annotate({ description: "Tujuan laporan." }),
                refId: Schema.String.annotate({ description: "Nomor tiket/aplikasi, persis seperti di situs asal." }),
                status: Schema.String.annotate({ description: "Mis. 'Terkirim 5 Des 16:02 WIB'." }),
              }),
            ),
          ).annotate({ description: "Tindakan yang sudah benar-benar dijalankan dan punya nomor referensi." }),
          notDone: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
            description: "Yang sengaja tidak dikerjakan, supaya tidak terlihat seperti kelalaian.",
          }),
          archives: Schema.optionalKey(Schema.Array(Schema.String)).annotate({
            description:
              "Permalink arsip halaman seed (Wayback, archive.today, atau unggahan sendiri). EVID_ACTIVE menyebutnya sebagai unsur bukti, dan ini satu-satunya cara panitia memeriksa halaman setelah situsnya berubah atau hilang.",
          }),
          legal: Schema.optionalKey(
            Schema.Struct({
              license: Schema.optionalKey(Schema.String).annotate({
                description: "Klaim lisensi persis seperti tertulis di halaman, mis. 'lisensi PAGCOR'. Kosongkan bila tidak ada.",
              }),
              badge: Schema.optionalKey(Schema.String).annotate({
                description: "Badge/peringatan usia persis seperti tertulis, mis. '18+'. Kosongkan bila tidak ada.",
              }),
              terms: Schema.optionalKey(Schema.String).annotate({
                description: "Teks syarat/ketentuan atau kebijakan privasi yang benar-benar terpampang.",
              }),
              entity: Schema.optionalKey(Schema.String).annotate({
                description: "Nama entitas/alamat yang diklaim situs, persis seperti tertulis.",
              }),
              inconsistent: Schema.optionalKey(Schema.String).annotate({
                description:
                  "Bukti klaim legal itu palsu atau tidak konsisten, mis. footer menyebut PT yang tidak ada atau menyalin ToS toko online lain. Wajib menyebut bukti pembandingnya.",
              }),
            }),
          ).annotate({
            description:
              "Klaim legal yang terpampang di halaman. LEGAL_CLAIM (2 poin) dari lisensi/badge; LEGAL_INCONSISTENT (3 poin) bila klaim itu terbukti palsu.",
          }),
          toolsUsed: Schema.optionalKey(Schema.Array(Schema.String)).annotate({ description: "Alat yang dipakai." }),
        }),
        execute: async (input) => {
          const domain = registeredDomain(inspectUrl(input.seed).key ?? input.seed)
          const caseFile = (await loadCase(directory, domain)) ?? newCase(domain)
          if (input.submissionId !== undefined) Object.assign(caseFile, { submissionId: input.submissionId })
          if (input.team !== undefined) caseFile.team = input.team
          if (input.contact !== undefined) caseFile.contact = input.contact
          if (input.category !== undefined) Object.assign(caseFile, { category: input.category })
          if (input.foundAt !== undefined) Object.assign(caseFile, { foundAt: input.foundAt })
          if (input.summary !== undefined) caseFile.summary = input.summary
          if (input.keywords !== undefined || input.mirrors !== undefined) {
            caseFile.judol = {
              ...caseFile.judol,
              ...(input.keywords === undefined ? {} : { keywords: input.keywords }),
              ...(input.mirrors === undefined ? {} : { mirrors: input.mirrors }),
            }
          }
          if (input.actions !== undefined) caseFile.actions = input.actions
          if (input.notDone !== undefined) caseFile.notDone = input.notDone
          if (input.archives !== undefined && caseFile.active !== undefined) caseFile.active = { ...caseFile.active, archives: input.archives }
          if (input.legal !== undefined) caseFile.legal = { ...caseFile.legal, ...input.legal }
          if (input.toolsUsed !== undefined) caseFile.toolsUsed = input.toolsUsed
          caseFile.aiUsed = await aiUsedLines(directory)

          const changed =
            input.submissionId !== undefined ||
            input.team !== undefined ||
            input.contact !== undefined ||
            input.category !== undefined ||
            input.foundAt !== undefined ||
            input.summary !== undefined ||
            input.keywords !== undefined ||
            input.mirrors !== undefined ||
            input.actions !== undefined ||
            input.notDone !== undefined ||
            input.archives !== undefined ||
            input.legal !== undefined ||
            input.toolsUsed !== undefined
          if (changed) await saveCase(directory, caseFile)

          if (input.view === false && changed) return { content: `Berkas kasus ${domain} diperbarui.` }
          return {
            content: [
              `Berkas kasus ${domain}`,
              `  submission_id: ${caseFile.submissionId}`,
              `  tim: ${caseFile.team}${caseFile.contact === undefined ? "" : ` <${caseFile.contact}>`}`,
              `  kategori: ${caseFile.category} · ditemukan ${caseFile.foundAt}`,
              `  bukti diambil: ${caseFile.checkedAt}`,
              `  aktif: ${caseFile.active === undefined ? "belum" : `${caseFile.active.status} ${caseFile.active.finalUrl}`}`,
              `  elemen judol: ${(caseFile.judol?.keywords ?? []).length} kata kunci · ${(caseFile.judol?.mirrors ?? []).length} mirror`,
              `  klaster: ${(caseFile.cluster?.domains ?? []).length} domain`,
              `  pembayaran: ${caseFile.payments === undefined ? "belum" : `${caseFile.payments.banks.length} bank · ${caseFile.payments.ewallets.length} e-wallet · ${caseFile.payments.qris.length} QRIS · ${caseFile.payments.virtualAccounts.length} VA`}`,
              `  pelacak: ${(caseFile.ads?.trackers ?? []).length}${(caseFile.ads?.borrowed?.length ?? 0) > 0 ? ` (${(caseFile.ads?.borrowed ?? []).length} milik template, tidak dipakai sebagai klaim)` : ""}`,
              `  legal: ${caseFile.legal === undefined ? "belum" : [caseFile.legal.license, caseFile.legal.badge, caseFile.legal.entity, caseFile.legal.inconsistent === undefined ? undefined : "inkonsisten terbukti"].filter((value) => value !== undefined).join(" · ") || "belum"}`,
              `  deep: ${deepLine(caseFile.deep)}`,
              `  tindakan: ${(caseFile.actions ?? []).length}`,
              `  ai_used: ${(caseFile.aiUsed ?? []).length === 0 ? "KOSONG - submission tidak lengkap" : (caseFile.aiUsed ?? []).join("; ")}`,
              ...(changed ? ["", "Perubahan disimpan."] : []),
              "",
              "Lengkapi yang kosong, lalu jalankan judol_dossier.",
            ].join("\n"),
            metadata: { domain, ...caseFile },
          }
        },
      })

      tools.add({
        name: "judol_ai",
        options: { codemode: false },
        description: `Panggil DeepSeek Uncensored lewat Netra Runtime, dan catat pemakaiannya untuk field ai_used.

Handbook Bagian 4.2 menyatakan pemakaian AI bukan opsional: submission tanpa jejak pemakaian dinyatakan tidak lengkap. Setiap panggilan yang berhasil dicatat ke ai-log.jsonl, dan judol_case/ judol_dossier membangun ai_used dari catatan itu — bukan dari teks yang dikarang.

Pemakaian yang dihargai panitia: variasi kata kunci pencarian, klasifikasi kategori halaman, ekstraksi field pembayaran dari halaman kotor, merangkum dan menerjemahkan, mengelompokkan pola domain. Batas 30 request/menit ditegakkan di sisi klien; 429 diulang dengan jeda karena handbook menyatakan tidak ada penalti.

Kunci dibaca dari NETRA_API_KEY atau berkas .farcyse/artifacts/judol/netra-key (di luar git). Jangan pernah menempelkan kunci ke dalam prompt atau berkas yang di-commit.`,
        input: Schema.Struct({
          prompt: Schema.String.annotate({ description: "Permintaan untuk model." }),
          purpose: Schema.String.annotate({
            description: "Bagian pekerjaan yang dibantu AI, mis. 'klasifikasi kategori' atau 'ekstraksi pembayaran'. Tercatat di ai_used.",
          }),
          system: Schema.optionalKey(Schema.String).annotate({ description: "Instruksi sistem tambahan." }),
          maxTokens: Schema.optionalKey(Schema.Number).annotate({ description: "Batas token keluaran. Default 2000." }),
        }),
        execute: async ({ prompt, purpose, system, maxTokens }) => {
          const key = await netraKey(directory)
          if (key === undefined)
            return {
              content: [
                "NETRA_API_KEY belum ada. Ambil dari dashboard imphnen, lalu salah satu:",
                "- set variabel lingkungan NETRA_API_KEY, atau",
                "- tulis ke .farcyse/artifacts/judol/netra-key (sudah di luar git).",
                "",
                "Tanpa jejak pemakaian Netra, submission dinyatakan tidak lengkap (Handbook 4.2).",
              ].join("\n"),
            }
          const messages = [
            ...(system === undefined ? [] : [{ role: "system" as const, content: system }]),
            { role: "user" as const, content: prompt },
          ]
          const result = await chat(key, messages, {
            purpose,
            directory,
            ...(maxTokens === undefined ? {} : { maxTokens }),
          })
          if ("error" in result) return { content: `Gagal memanggil Netra: ${result.error}` }
          const log = await usageLog(directory)
          return {
            content: [
              result.text,
              "",
              `-- ${purpose} · tercatat, total ${log.length} panggilan dalam log.`,
              ...(result.usage === undefined
                ? []
                : [`-- token: ${result.usage.prompt ?? "?"} masuk, ${result.usage.completion ?? "?"} keluar.`]),
              "",
              "Verifikasi tetap tugasmu: AI yang uncensored lebih jarang menolak, bukan lebih akurat (Handbook 4.3).",
            ].join("\n"),
            metadata: { purpose, calls: log.length, ...result.usage },
          }
        },
      })

      tools.add({
        name: "judol_dossier",
        options: { codemode: false },
        description: `Bangun dossier PDF dan claims.json dari berkas kasus, lalu periksa kelayakannya sebelum submit.

Yang dihasilkan: dossier.pdf mengikuti urutan Lampiran D (sampul, blok claims.json, bukti aktif, elemen judol, klaster, pembayaran, iklan, akses lebih dalam, tindakan, penutup) dan claims.json dengan bentuk Lampiran B. Nomor evidence_page dihitung dari tata letak PDF yang benar-benar dihasilkan, bukan ditebak — panitia membandingkan tiap klaim dengan halaman bukti yang disebut.

PDF memakai font standar sehingga selalu punya text layer (syarat Bagian 5.2) dan berukuran jauh di bawah 25 MB. Klaim hanya dibuat untuk bukti yang benar-benar ada di berkas kasus.

Pemeriksaan kelayakan menyebut apa yang masih kurang: ai_used kosong, found_at di luar 24 jam, klaster hanya sinyal lemah, atau kode yang tidak dikenal. Dossier yang gagal pemeriksaan tetap ditulis, tetapi jangan dikirim sebelum diperbaiki.`,
        input: Schema.Struct({
          seed: Schema.String.annotate({ description: "Domain utama laporan." }),
          out: Schema.optionalKey(Schema.String).annotate({
            description: "Folder keluaran relatif workspace. Default .farcyse/artifacts/judol/out/<domain>.",
          }),
        }),
        execute: async ({ seed, out }) => {
          const domain = registeredDomain(inspectUrl(seed).key ?? seed)
          const caseFile = await loadCase(directory, domain)
          if (caseFile === undefined)
            return {
              content: `Belum ada berkas kasus untuk ${domain}. Jalankan judol_recon dulu, lalu judol_cluster / judol_payments / judol_deep.`,
            }

          // ai_used dibangun ulang dari log pemakaian, supaya isinya tidak bisa dikarang dan selalu
          // mencerminkan panggilan Netra yang benar-benar terjadi.
          const aiUsed = await aiUsedLines(directory)
          if (aiUsed.length > 0) caseFile.aiUsed = aiUsed
          await saveCase(directory, caseFile)

          const result = renderDossier(caseFile)
          const folder = out === undefined ? path.join(".farcyse/artifacts/judol/out", domain) : out
          const target = path.resolve(directory, folder)
          const pdfPath = path.join(target, "dossier.pdf")
          const jsonPath = path.join(target, "claims.json")
          await mkdir(target, { recursive: true })
          await writeFile(pdfPath, result.pdf, { mode: 0o600 })
          await writeFile(jsonPath, `${JSON.stringify(result.json, null, 2)}\n`, { mode: 0o600 })

          const problems = readiness(caseFile, result, domain)
          return {
            content: [
              `Dossier ${domain} · ${result.claims.length} klaim · ${result.points} poin berlaku (mentah ${result.raw}).`,
              `PDF: ${pdfPath} (${Math.round((result.pdf.byteLength / 1024) * 10) / 10} KB, ${Object.keys(result.pages).length} bagian)`,
              `JSON: ${jsonPath}`,
              ...(result.stable ? [] : ["", "PERINGATAN: tata letak tidak stabil antar-render. Periksa nomor evidence_page sebelum submit."]),
              "",
              "Halaman bukti:",
              ...Object.entries(result.pages).map(([section, page]) => `  ${section.padEnd(10)} hal. ${page}`),
              "",
              problems.length === 0 ? "Siap submit menurut pemeriksaan otomatis." : "Belum siap submit:",
              ...problems.map((problem) => `- ${problem}`),
              "",
              "Yang tidak bisa diperiksa mesin dan tetap wajib: screenshot ber-timestamp dengan URL terlihat, dan konfirmasi bahwa situs masih aktif saat submit.",
            ].join("\n"),
            metadata: {
              pdf: pdfPath,
              json: jsonPath,
              points: result.points,
              raw: result.raw,
              claims: result.claims,
              pages: result.pages,
              problems,
            },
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

/**
 * Berkas kasus kosong. Nilai yang tidak diketahui diisi penanda yang jelas, bukan tebakan: `found_at` yang
 * dikarang akan melanggar syarat "tidak boleh mundur >24 jam dari submit" tanpa terlihat.
 */
function newCase(domain: string): CaseFile {
  return {
    submissionId: "SUB-BELUM-DIISI",
    team: "BELUM-DIISI",
    seedDomain: domain,
    category: "judol",
    foundAt: new Date().toISOString(),
    checkedAt: new Date().toISOString(),
  }
}

/**
 * Baris ringkas untuk bagian `deep` di `judol_case`.
 *
 * `deep` bisa ada dengan `codes` kosong: 18 probe sudah dijalankan tetapi tidak ada path yang terbuka.
 * Menampilkan "belum" pada keadaan itu salah — pengguna akan mengira probe belum jalan dan menjalankannya
 * berulang kali. Yang membedakan keduanya adalah ada tidaknya catatan probe.
 */
function deepLine(deep: CaseFile["deep"]) {
  if (deep === undefined) return "belum"
  if (deep.codes.length > 0) return deep.codes.join(", ")
  return `${deep.probes.length} probe, tidak ada yang terbuka`
}

/**
 * Pemeriksaan kelayakan sebelum submit. Semua yang bisa diputuskan mesin diperiksa di sini supaya kesalahan
 * yang membuat submission ditolak atau dikoreksi ketahuan sebelum berkas dikirim, bukan setelah audit.
 */
function readiness(file: CaseFile, result: DossierResult, domain: string) {
  const problems: string[] = []
  if (file.submissionId.startsWith("SUB-BELUM")) problems.push("submission_id belum diisi (ambil dari dashboard imphnen).")
  if (file.team === "BELUM-DIISI") problems.push("Nama tim belum diisi.")
  if (file.aiUsed === undefined || file.aiUsed.length === 0)
    problems.push("ai_used kosong: submission dinyatakan tidak lengkap (Handbook 4.2). Panggil judol_ai minimal sekali.")

  // found_at tidak boleh mundur lebih dari 24 jam dari waktu submit (Handbook 5.1).
  const found = Date.parse(file.foundAt)
  if (Number.isNaN(found)) problems.push("found_at bukan tanggal ISO 8601 yang sah.")
  else if (Date.now() - found > 86_400_000)
    problems.push(`found_at lebih dari 24 jam yang lalu (${Math.round((Date.now() - found) / 3_600_000)} jam). Submit akan ditolak.`)

  if (result.claims.length === 0) problems.push("Tidak ada klaim sama sekali: dossier tidak akan dinilai.")
  if (!result.claims.some((claim) => claim.item_code.startsWith("EVID_")))
    problems.push("Tidak ada item EVID_*: bukti otomatis adalah tiket masuk review (Handbook 6.1).")
  if (file.cluster !== undefined && file.cluster.domains.length < 2)
    problems.push("Klaster berisi kurang dari 2 domain; klaim KLASTER_* tidak akan lolos.")
  if (result.points < result.raw && result.raw > clusterCap)
    problems.push(
      `Poin mentah ${result.raw} melebihi cap ${clusterCap}/klaster. Ini normal; yang berlaku ${result.points}. Menambah klaim tipis tidak menambah nilai.`,
    )
  if (result.unknown.length > 0) problems.push(`Kode tidak dikenal: ${result.unknown.join(", ")}.`)
  if (file.active === undefined) problems.push("Belum ada bukti situs aktif; jalankan judol_recon.")
  else if ((file.active.archives ?? []).length === 0)
    problems.push(
      "Permalink arsip belum diisi, padahal EVID_ACTIVE menyebutnya sebagai unsur bukti dan arsip satu-satunya cara panitia memeriksa halaman setelah situs berubah. Arsipkan halaman seed lalu isi `archives` di judol_case.",
    )

  // Kelengkapan isi, bukan format. Tanpa ini dossier untuk domain biasa (mis. example.com) tetap dilaporkan
  // "siap submit" hanya karena formatnya benar, padahal tidak ada satu pun elemen judol yang bisa diklaim.
  if ((file.judol?.keywords?.length ?? 0) === 0)
    problems.push("Belum ada kata kunci judol yang dicatat; EVID_KEYWORD tidak bisa diklaim. Isi `keywords` di judol_case.")
  if (
    file.payments === undefined ||
    file.payments.banks.length +
      file.payments.ewallets.length +
      file.payments.qris.length +
      file.payments.virtualAccounts.length ===
      0
  )
    problems.push(
      "Belum ada instrumen pembayaran; seluruh PAY_* (4 poin per instrumen) hilang. Jalankan judol_payments pada halaman deposit (/deposit, /daftar, /cara-deposit).",
    )
  if (file.cluster === undefined)
    problems.push("Belum ada klaster; KLASTER_* (1-3 poin) hilang dan cap 20 sulit dicapai. Jalankan judol_cluster.")
  if (file.deep === undefined || file.deep.probes.length === 0)
    problems.push("Belum ada pemeriksaan akses terbuka; DEEP_* hilang. Jalankan judol_deep.")

  // Pelacak pinjaman tidak boleh menjadi dasar ADS_*, dan pada banyak situs judol seluruh pelacak yang
  // terlihat memang milik template. Tanpa peringatan ini dossier tampak siap padahal klaim iklannya kosong.
  const adsBorrowed = new Set((file.ads?.borrowed ?? []).map((entry) => entry.value))
  const ownTrackers = (file.ads?.trackers ?? []).filter(
    (tracker) => !adsBorrowed.has(`${tracker.kind}:${tracker.id}`),
  )
  if ((file.ads?.trackers.length ?? 0) > 0 && ownTrackers.length === 0)
    problems.push(
      "Seluruh pelacak yang terlihat milik template pihak ketiga, jadi ADS_NETWORK/ADS_AUDIT tidak diklaim. Cari bukti iklan lain (APK, Play Store, redirect iklan) atau terima kehilangan 3-6 poin itu.",
    )
  return problems.filter((problem) => !problem.includes("Ini normal"))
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
