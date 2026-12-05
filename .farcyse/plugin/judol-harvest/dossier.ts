import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import type { SignalClass } from "./cluster.js"
import { clusterCap, item, score } from "./items.js"
import { paymentCodes, type PaymentMap } from "./payments.js"
import { buildPdf, pageHeight, pageWidth, wrap, type Color, type Font, type Item } from "./pdf.js"
import type { DeepReport } from "./deep.js"
import { templateUnverified } from "./recon.js"
import type { BorrowedSignal, Tracker } from "./recon.js"

/**
 * Penyusun dua berkas wajib: `claims.json` dan `dossier.pdf`.
 *
 * Yang membuat modul ini berbeda dari pembuat laporan biasa: nomor `evidence_page` dihitung dari tata letak PDF
 * yang benar-benar dihasilkan, bukan ditebak. Panitia membandingkan setiap klaim dengan halaman bukti yang
 * disebut, jadi nomor yang meleset satu halaman saja membuat klaim itu tidak terbukti.
 *
 * Karena nomor halaman dan isi halaman 2 saling bergantung, dokumen dirender dua kali: lintas pertama memakai
 * nomor halaman sementara untuk mengetahui di halaman mana tiap bagian mendarat, lintas kedua mencetak blok
 * claims.json yang sebenarnya. Jumlah baris blok itu hanya bergantung pada jumlah klaim, bukan pada nomor
 * halamannya, sehingga kedua lintas menghasilkan tata letak yang sama.
 *
 * Urutan bagian mengikuti Lampiran D. Klaim hanya dibuat untuk bukti yang benar-benar ada di berkas kasus:
 * lebih baik mengirim 12 poin yang lolos audit daripada 32 poin yang dikoreksi.
 */

export const categoryLiterals = ["judol", "penipuan", "ilegal_lain", "tidak_yakin"] as const
export type Category = (typeof categoryLiterals)[number]

export type ClusterRow = {
  readonly domain: string
  readonly favicon?: string
  readonly tracker?: string
  /**
   * Tanggal pendaftaran domain dari RDAP, dalam bentuk ISO 8601.
   *
   * KLASTER_DOSSIER menuntut "timeline rotasi domain", dan satu-satunya cara jujur menyusunnya adalah tanggal
   * pendaftaran yang benar-benar tercatat di registrar. Domain yang tanggalnya tidak terbaca dibiarkan kosong,
   * bukan diisi perkiraan.
   */
  readonly registered?: string
  readonly registrar?: string
  /**
   * Kelas sinyal yang benar-benar dibagi domain INI dengan anggota lain, bukan kelas klaster secara
   * keseluruhan. Bedanya penting: pada klaster delapan domain, `ceritoto18.com` hanya berbagi GTM ID dan
   * favicon-nya berbeda, jadi menuliskan "favicon, tracker" di barisnya adalah klaim yang salah dan akan
   * gugur saat audit.
   */
  readonly classes: readonly SignalClass[]
}

/** Satu nilai sinyal yang dipakai bersama, beserta domain yang memakainya. */
export type SharedSignal = {
  readonly signal: SignalClass
  readonly value: string
  readonly domains: readonly string[]
}

export type ActionRow = {
  /** Nama jalur bebas, misalnya "Abuse hosting" atau "Aduan Komdigi". Dipetakan ke ACT_* oleh `actionCodeOf`. */
  readonly channel: string
  readonly target: string
  readonly refId: string
  readonly status: string
}

export type CaseFile = {
  readonly submissionId: string
  team: string
  readonly seedDomain: string
  category: Category
  readonly foundAt: string
  contact?: string
  /** Waktu pengambilan bukti terakhir. Ditampilkan di sampul supaya audit tahu kapan data diambil. */
  checkedAt: string
  summary?: string
  active?: {
    readonly status: number
    readonly finalUrl: string
    readonly title?: string
    readonly server?: string
    readonly poweredBy?: string
    readonly cdn?: string
    readonly ip?: string
    readonly asn?: string
    readonly asnName?: string
    readonly nameservers?: readonly string[]
    readonly mx?: readonly string[]
    readonly registrar?: string
    readonly registrarCreated?: string
    readonly redirects?: readonly string[]
    /**
     * Permalink arsip halaman (Wayback, archive.today, atau unggahan sendiri).
     *
     * EVID_ACTIVE menyebut "permalink arsip" sebagai salah satu unsurnya, dan arsip juga satu-satunya cara
     * panitia memeriksa isi halaman setelah situsnya hilang atau berubah. Tanpa kolom ini, klaim EVID_ACTIVE
     * akan berdiri tanpa salah satu unsurnya.
     */
    readonly archives?: readonly string[]
  }
  judol?: {
    readonly keywords?: readonly string[]
    readonly rtp?: string
    readonly deposit?: string
    readonly withdraw?: string
    readonly pasaran?: string
    readonly minimum?: string
    readonly hours?: string
    readonly mirrors?: readonly string[]
  }
  cluster?: {
    readonly domains: readonly ClusterRow[]
    /**
     * Nilai sinyal yang benar-benar dipakai bersama, misalnya `favicon = -1016488670` oleh dua domain.
     * Tanpa ini, dossier hanya menyebut nama kelas sinyal, dan panitia tidak bisa memeriksa nilainya.
     */
    readonly shared?: readonly SharedSignal[]
    readonly san?: readonly string[]
    readonly nameservers?: readonly string[]
    readonly originIp?: string
    readonly apk?: string
    readonly weakNote?: string
  }
  payments?: PaymentMap
  ads?: {
    readonly trackers: readonly Tracker[]
    /**
     * Sinyal yang terbukti milik template pihak ketiga, misalnya ID TeePublic pada halaman yang menyalin
     * HTML toko online. Disimpan karena itu temuan yang sah, tetapi TIDAK boleh menghasilkan klaim ADS_*:
     * `ADS_NETWORK`/`ADS_AUDIT` adalah bukti tentang operator, bukan tentang pemilik template.
     */
    readonly borrowed?: readonly BorrowedSignal[]
    readonly redirects?: readonly string[]
  }
  deep?: DeepReport
  legal?: {
    readonly license?: string
    readonly badge?: string
    readonly terms?: string
    readonly entity?: string
    readonly inconsistent?: string
  }
  actions?: readonly ActionRow[]
  /** Bagian yang sengaja tidak dikerjakan, supaya tidak terlihat seperti kelalaian saat audit. */
  notDone?: readonly string[]
  aiUsed?: readonly string[]
  toolsUsed?: readonly string[]
}

export type Claim = {
  readonly item_code: string
  readonly evidence_page: number
  readonly ref_id?: string
}

export type ClaimsFile = {
  readonly submission_id: string
  readonly team: string
  readonly seed_domain: string
  readonly category_claim: Category
  readonly found_at: string
  readonly claims: readonly Claim[]
  readonly cluster_claim: readonly string[]
  readonly tools_used: readonly string[]
  readonly ai_used: readonly string[]
  readonly contact?: string
}

export function casePath(directory: string, seedDomain: string) {
  return path.join(directory, ".farcyse/artifacts/judol/cases", `${seedDomain.replaceAll(/[^a-z0-9.-]/giu, "_")}.json`)
}

export async function loadCase(directory: string, seedDomain: string): Promise<CaseFile | undefined> {
  const raw = await readFile(casePath(directory, seedDomain), "utf8").catch(() => undefined)
  if (raw === undefined) return undefined
  const parsed: unknown = JSON.parse(raw)
  return typeof parsed === "object" && parsed !== null ? (parsed as CaseFile) : undefined
}

export async function saveCase(directory: string, file: CaseFile) {
  const target = casePath(directory, file.seedDomain)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 })
}

// ------------------------------------------------------------------ klaim

/**
 * Klaim beserta bagian dossier yang mendukungnya. Bagian dipisahkan dari nomor halaman supaya kode item bisa
 * dicetak di halaman buktinya sebelum nomor halaman diketahui.
 */
export type SourcedClaim = { readonly section: string; readonly code: string; readonly refId?: string }

export function sourcedClaims(file: CaseFile): SourcedClaim[] {
  const claims: SourcedClaim[] = []
  const add = (code: string, section: string, refId?: string) => {
    if (item(code) === undefined) return
    claims.push({ section, code, ...(refId === undefined ? {} : { refId }) })
  }

  if (file.active !== undefined) {
    add("EVID_BASIC", "active")
    add("EVID_ACTIVE", "active")
    if (file.active.server !== undefined || file.active.registrar !== undefined) add("EVID_FINGERPRINT", "active")
  }
  if (file.judol !== undefined && (file.judol.keywords?.length ?? 0) > 0) add("EVID_KEYWORD", "judol")
  if ((file.judol?.mirrors?.length ?? 0) >= 2) add("LINK_ALT", "judol")

  for (const code of clusterCodesOf(file)) add(code, "cluster")
  // KLASTER_DOSSIER (3 poin, SEMI) menuntut tiga hal: timeline rotasi domain, peta jaringan, dan arsip
  // lengkap. Menghitung jumlah domain saja tidak membuktikan satu pun dari ketiganya. Klaim hanya dibuat bila
  // tanggal pendaftaran benar-benar membentuk timeline (minimal tiga domain bertanggal, tersebar di dua bulan
  // atau lebih) DAN arsip halaman seed sudah ada. Kalau tidak, klaim dibiarkan hilang: 3 poin lebih baik
  // hilang daripada dikoreksi.
  if (rotationTimeline(file).length >= 3 && (file.active?.archives?.length ?? 0) > 0) add("KLASTER_DOSSIER", "cluster")

  if (file.payments !== undefined) for (const code of paymentCodes(file.payments)) add(code, "payments")

  const trackers = file.ads?.trackers ?? []
  // Pelacak milik template pihak ketiga tidak dihitung sebagai bukti operator. Pada `koko5000-a1.com`,
  // seluruh pelacak yang terlihat (GTM-KL7BC3L, UA-39467830-1) milik teepublic.com; mengklaim ADS_NETWORK
  // dari situ berarti mengklaim aktivitas iklan TeePublic sebagai milik situs judol.
  //
  // Hal yang sama berlaku saat kepemilikan tidak bisa diperiksa: halaman yang menyalin bonanza.com tidak bisa
  // dibandingkan dengan halaman aslinya (403), jadi ID di sana mungkin milik Bonanza.
  const borrowedValues = new Set((file.ads?.borrowed ?? []).map((entry) => entry.value))
  const unverified = templateUnverified(file.ads?.borrowed)
  const ownTrackers = unverified
    ? []
    : trackers.filter((tracker) => !borrowedValues.has(`${tracker.kind}:${tracker.id}`))
  if (ownTrackers.length > 0) add("ADS_NETWORK", "ads")
  // ADS_REDIRECT menuntut "rantai redirect IKLAN ke mirror". Redirect `http://situs` -> `https://www.situs`
  // adalah kanonikalisasi, bukan iklan, dan bukan mirror: tujuannya domain yang sama. Pada data nyata itulah
  // satu-satunya "rantai" yang terlihat, jadi klaim ADS_REDIRECT dari situ akan dikoreksi saat audit.
  if (adRedirectChain(file.ads?.redirects)) add("ADS_REDIRECT", "ads")
  if (ownTrackers.length >= 2) add("ADS_AUDIT", "ads")
  if (file.deep?.probes.some((probe) => probe.code === "ADS_STORE" && probe.readable) === true) add("ADS_STORE", "deep")

  for (const code of file.deep?.codes ?? []) add(code, "deep")

  if (file.legal !== undefined) {
    // Lampiran A memberi LEGAL_CLAIM basis "Klaim lisensi, ToS, badge 18+, kontak resmi didokumentasikan".
    // Keempatnya setara, jadi ToS atau kontak resmi saja sudah cukup. Versi sebelumnya hanya menerima
    // lisensi dan badge, sehingga situs yang jelas memuat "Syarat dan Ketentuan" + "Kebijakan Privasi"
    // kehilangan 2 poin yang sebenarnya sah.
    const documented = [file.legal.license, file.legal.badge, file.legal.terms, file.legal.entity].some(
      (value) => value !== undefined && value.trim().length > 0,
    )
    if (documented) add("LEGAL_CLAIM", "legal")
    if (file.legal.inconsistent !== undefined) add("LEGAL_INCONSISTENT", "legal")
  }

  // Milestone tindakan diambil tertinggi oleh `score()`, jadi semua yang punya nomor referensi boleh diklaim.
  for (const action of file.actions ?? []) {
    const code = actionCodeOf(action.channel)
    if (code !== undefined) add(code, "actions", action.refId)
  }

  // Satu kode hanya boleh muncul sekali; klaim ganda tidak menambah poin dan membingungkan audit.
  const seen = new Set<string>()
  return claims.filter((claim) => {
    if (seen.has(claim.code)) return false
    seen.add(claim.code)
    return true
  })
}

/**
 * Susun klaim dari isi berkas kasus. `pages` memberi nomor halaman untuk tiap bagian; bagian yang belum punya
 * nomor dianggap halaman 1, sehingga lintas pendahuluan tetap menghasilkan daftar kode yang sama.
 */
export function claimsOf(file: CaseFile, pages: Record<string, number>): Claim[] {
  return sourcedClaims(file).map((claim) => ({
    item_code: claim.code,
    evidence_page: pages[claim.section] ?? 1,
    ...(claim.refId === undefined ? {} : { ref_id: claim.refId }),
  }))
}

/**
 * Kode klaster yang layak diklaim, dihitung ulang dari isi kasus. Tidak disimpan, supaya berkas kasus lama
 * tidak bisa mengklaim klaster yang aturannya sudah berubah.
 *
 * Yang dihitung adalah sinyal yang BENAR-BENAR DIBAGI, bukan sinyal yang dimiliki masing-masing domain.
 * Perbedaan ini bukan detail: pada satu klaster delapan domain, setiap domain punya favicon dan ID pelacak,
 * tetapi hanya dua yang berbagi favicon dan enam hanya berbagi GTM. Menghitung kelas milik masing-masing
 * domain akan memberi KLASTER_SIG2 pada klaster yang sebenarnya hanya punya satu kelas bersama — klaim yang
 * gugur saat audit.
 */
function clusterCodesOf(file: CaseFile) {
  if (file.cluster === undefined) return []
  const rows = file.cluster.domains
  // Sumber kebenaran adalah daftar sinyal bersama bila ada. Berkas kasus lama belum menyimpannya, jadi
  // `classes` per baris dipakai sebagai cadangan — dan itu hanya benar bila semua baris menyebut kelas yang
  // sama, yang diperiksa di bawah.
  const sharedSignals: readonly SignalClass[] =
    file.cluster.shared === undefined
      ? rows.length === 0
        ? []
        : rows[0]!.classes.filter((signal) => rows.every((row) => row.classes.includes(signal)))
      : file.cluster.shared.map((entry) => entry.signal)
  const strong = new Set<SignalClass>()
  for (const signal of sharedSignals)
    if (signal !== "nameserver" && signal !== "ip" && signal !== "asn" && signal !== "content") strong.add(signal)
  // KLASTER_3 menuntut ">=3 domain dengan >=2 kelas sinyal", bukan sekadar klaster bertiga yang punya dua
  // kelas secara keseluruhan. Pada data nyata klaster `koko5000-*` berisi 20 domain, tetapi hanya dua yang
  // berbagi pelacak; sisanya hanya berbagi pola nama. Menghitung baris akan memberi KLASTER_3 yang salah.
  const multiClass =
    file.cluster.shared === undefined
      ? rows.length
      : rows.filter(
          (row) => row.classes.filter((signal) => strong.has(signal) && !isWeakSignal(signal)).length >= 2,
        ).length
  return [
    ...(strong.size >= 1 ? ["KLASTER_SIG1"] : []),
    ...(strong.size >= 2 ? ["KLASTER_SIG2"] : []),
    ...(multiClass >= 3 && strong.size >= 2 ? ["KLASTER_3"] : []),
    ...(rows.length >= 10 ? ["KLASTER_10"] : []),
  ]
}

/**
 * Timeline rotasi: domain klaster yang tanggal pendaftarannya terbaca, diurutkan menurut tanggal.
 *
 * Syarat "tersebar di dua bulan atau lebih" penting. Sepuluh domain yang didaftarkan pada hari yang sama
 * adalah pendaftaran massal, bukan rotasi, dan menyebutnya timeline rotasi akan gugur saat audit.
 */
function rotationTimeline(file: CaseFile) {
  const rows = (file.cluster?.domains ?? [])
    .filter((row): row is typeof row & { registered: string } => row.registered !== undefined)
    .filter((row) => !Number.isNaN(Date.parse(row.registered)))
    .toSorted((a, b) => Date.parse(a.registered) - Date.parse(b.registered))
  const months = new Set(rows.map((row) => row.registered.slice(0, 7)))
  return months.size >= 2 ? rows : []
}

/**
 * Apakah rantai redirect ini benar-benar iklan ke mirror, bukan sekadar kanonikalisasi.
 *
 * Tiga syarat, semuanya harus dipenuhi:
 *   1. Ada minimal dua hop (asal -> tujuan antara -> tujuan akhir).
 *   2. Hop terakhir menuju domain LAIN, bukan domain yang sama dengan bentuk berbeda. `koko5000-ax.com` ke
 *      `www.koko5000-ax.com` adalah kanonikalisasi dan tidak membuktikan apa pun.
 *   3. Ada jejak iklan di salah satu hop: penyingkat, parameter klik, atau jaringan iklan.
 */
function adRedirectChain(redirects: readonly string[] | undefined) {
  if (redirects === undefined || redirects.length < 2) return false
  const last = redirects[redirects.length - 1]
  const first = redirects[0]
  if (last === undefined || first === undefined) return false
  const hostOf = (value: string) => {
    const parsed = new URL(value).hostname.toLowerCase().replace(/^www\./u, "")
    return parsed.split(".").slice(-2).join(".")
  }
  if (hostOf(first) === hostOf(last)) return false
  return redirects.some((hop) =>
    /(?:bit\.ly|tinyurl|t\.co|go\.link|l\.facebook\.com|l\.instagram\.com|s\.id|short\.link|linktree|adsterra|propeller|clickadu|popads|exoclick|juicyads)/iu.test(
      hop,
    ) || /(?:[?&](?:clickid|utm_source|utm_medium|utm_campaign|gclid|fbclid)=)/iu.test(hop),
  )
}

/** Sinyal lemah (NS/IP/ASN) tidak pernah dihitung sebagai kelas klaster yang sah (Bagian 6.3). */
function isWeakSignal(signal: SignalClass) {
  return signal === "nameserver" || signal === "ip" || signal === "asn"
}

/** Nama jalur tindakan -> item_code. Nama bebas supaya tabel tindakan tetap terbaca manusia. */
function actionCodeOf(channel: string) {
  const value = channel.toLowerCase()
  if (value.includes("nxdomain") || value.includes("5xx")) return "ACT_NXDOMAIN"
  if (value.includes("blokir") || value.includes("block")) return "ACT_BLOCK"
  if (value.includes("iklan") || value.includes("app") || value.includes("cabut")) return "ACT_AD"
  if (value.includes("balas") || value.includes("ack")) return "ACT_ACK"
  if (value.includes("komdigi") || value.includes("aduan") || value.includes("trustpositif")) return "ACT_ADUAN"
  if (value.includes("tiket") || value.includes("ticket") || value.includes("abuse")) return "ACT_TICKET"
  return undefined
}

export function claimsFileOf(file: CaseFile, claims: readonly Claim[]): ClaimsFile {
  return {
    submission_id: file.submissionId,
    team: file.team,
    seed_domain: file.seedDomain,
    category_claim: file.category,
    found_at: file.foundAt,
    claims,
    // Seluruh anggota klaster, bukan potongan. `KLASTER_10` menuntut >=10 domain terverifikasi dan dossier
    // mencetak semuanya; memotong daftar di sini membuat claims.json menyebut jumlah yang berbeda dari bukti
    // yang dilampirkan, dan panitia tidak bisa mencocokkan klaim dengan tabel di halaman 6.
    cluster_claim: (file.cluster?.domains ?? []).map((row) => row.domain),
    tools_used: file.toolsUsed ?? ["curl", "resolver DNS sistem (A/AAAA/NS/MX)", "Team Cymru (ASN)", "TLS (sidik jari sertifikat)", "Lightpanda"],
    ai_used: file.aiUsed ?? [],
    ...(file.contact === undefined ? {} : { contact: file.contact }),
  }
}

// ------------------------------------------------------------------ tata letak

const margin = 56
const contentWidth = pageWidth - margin * 2
const contentTop = 74
const contentBottom = pageHeight - 58

const ink: Color = [0.08, 0.09, 0.11]
const muted: Color = [0.42, 0.45, 0.5]
const rule: Color = [0.82, 0.84, 0.87]
const accent: Color = [0.55, 0.1, 0.15]
const band: Color = [0.96, 0.96, 0.97]

/**
 * Penyusun halaman. Satu-satunya tujuan: menjaga agar nomor halaman yang dicatat untuk sebuah bagian sama
 * dengan halaman tempat bagian itu benar-benar dicetak.
 */
class Layout {
  readonly pages: Item[][] = []
  y = contentTop
  index = 0

  constructor(
    private readonly header: string,
    private readonly footer: string,
  ) {
    this.pages.push([])
  }  newPage() {
    this.pages.push([])
    this.index = this.pages.length - 1
    this.y = contentTop
    // Sampul tidak memakai header/footer: isinya sudah menyebut submission ID dan tim.
    if (this.index === 0) return
    this.text(this.header, { size: 8, color: muted })
    this.text(this.footer.replace("{page}", String(this.index + 1)), {
      size: 8,
      color: muted,
      y: pageHeight - 40,
    })
    this.line(this.y - 4, muted)
    this.y += 6
  }

  get page() {
    return this.index + 1
  }

  push(item: Item) {
    ;(this.pages[this.index] as Item[]).push(item)
  }

  text(
    value: string,
    options: { size?: number; font?: Font; color?: Color; x?: number; y?: number; width?: number } = {},
  ) {
    const size = options.size ?? 9.5
    const font = options.font ?? "regular"
    const width = options.width ?? contentWidth - ((options.x ?? margin) - margin)
    for (const line of wrap(font, size, value, width)) {
      this.push({
        kind: "text",
        x: options.x ?? margin,
        y: options.y ?? this.y,
        size,
        font,
        text: line,
        color: options.color ?? ink,
      })
      if (options.y === undefined) this.y += size * 1.35
    }
  }

  line(y: number, color: Color = rule) {
    this.push({ kind: "rect", x: margin, y, width: contentWidth, height: 0.6, fill: color })
  }

  need(height: number) {
    if (this.y + height <= contentBottom) return
    this.newPage()
  }

  heading(value: string) {
    this.need(52)
    this.y += 4
    this.text(value, { size: 13, font: "bold" })
    this.line(this.y - 2, accent)
    this.y += 10
  }

  /**
   * Kode item_code yang didukung bagian ini, dicetak tepat di bawah judulnya.
   *
   * Panitia mencocokkan `item_code` di claims.json dengan halaman bukti yang disebut. Tanpa baris ini, halaman
   * bukti hanya memuat isinya, dan pemeriksa harus menebak klaim mana yang dimaksud. Kode ditulis apa adanya
   * supaya bisa dicari mesin.
   */
  codes(values: readonly string[]) {
    if (values.length === 0) return
    this.need(20)
    this.push({ kind: "rect", x: margin, y: this.y - 2, width: contentWidth, height: 15, fill: band })
    this.text(`Klaim halaman ini: ${values.join("  ")}`, { size: 8.4, font: "mono", color: accent })
    this.y += 6
  }

  paragraph(value: string, options: { size?: number; color?: Color; font?: Font } = {}) {
    this.need(20)
    this.text(value, options)
    this.y += 4
  }

  bullets(values: readonly string[]) {
    for (const value of values) {
      this.need(18)
      this.text("-", { size: 9.5, x: margin })
      this.text(value, { size: 9.5, x: margin + 10, width: contentWidth - 10 })
      this.y += 1
    }
    this.y += 3
  }

  /** Blok kode: latar abu-abu, font mono. Baris dibungkus agar URL panjang tidak terpotong di tepi. */
  code(value: string) {
    const size = 7.6
    const lines = value
      .split("\n")
      .flatMap((entry) => wrap("mono", size, entry.length === 0 ? " " : entry, contentWidth - 16))
    for (const line of lines) {
      this.need(size * 1.3 + 4)
      this.push({ kind: "rect", x: margin, y: this.y - 1.5, width: contentWidth, height: size * 1.3, fill: band })
      this.push({ kind: "text", x: margin + 8, y: this.y, size, font: "mono", text: line, color: ink })
      this.y += size * 1.3
    }
    this.y += 6
  }

  /**
   * Tabel berkolom tetap. Baris yang tidak muat dipindah ke halaman baru, dan header diulang di halaman
   * lanjutan supaya tabel panjang tetap terbaca.
   */
  table(headers: readonly string[], rows: readonly (readonly string[])[], widths: readonly number[]) {
    const size = 8.6
    const drawHeader = () => {
      this.need(30)
      this.push({ kind: "rect", x: margin, y: this.y - 3, width: contentWidth, height: 16, fill: band })
      let x = margin + 6
      for (const [index, header] of headers.entries()) {
        this.push({ kind: "text", x, y: this.y + 1, size: 8.4, font: "bold", text: header, color: ink })
        x += widths[index] as number
      }
      this.y += 16
    }
    drawHeader()
    for (const row of rows) {
      // Kolom pertama dicetak tebal, jadi lebar barisnya harus dihitung dengan metrik tebal juga. Memakai
      // metrik regular membuat kode panjang seperti LEGAL_INCONSISTENT terpotong di tengah kata.
      const cells = row.map((cell, index) =>
        wrap(index === 0 ? "bold" : "regular", size, cell, (widths[index] as number) - 10),
      )
      const height = Math.max(...cells.map((lines) => lines.length)) * size * 1.3 + 6
      if (this.y + height > contentBottom) {
        this.newPage()
        drawHeader()
      }
      let x = margin + 6
      for (const [index, lines] of cells.entries()) {
        lines.forEach((line, lineIndex) => {
          this.push({
            kind: "text",
            x,
            y: this.y + lineIndex * size * 1.3,
            size,
            font: index === 0 ? "bold" : "regular",
            text: line,
            color: ink,
          })
        })
        x += widths[index] as number
      }
      this.y += height
      this.push({ kind: "rect", x: margin, y: this.y - 2, width: contentWidth, height: 0.5, fill: rule })
    }
    this.y += 8
  }
}

// ------------------------------------------------------------------ dossier

export type DossierResult = {
  readonly pdf: Buffer
  readonly claims: readonly Claim[]
  readonly json: ClaimsFile
  /** Bagian yang tercetak beserta nomor halamannya, dipakai untuk memeriksa `evidence_page`. */
  readonly pages: Record<string, number>
  readonly points: number
  readonly raw: number
  readonly notes: readonly string[]
  /** Kode yang tidak ada di katalog Lampiran A. Tidak dinilai sama sekali oleh panitia. */
  readonly unknown: readonly string[]
  /** Benar bila kedua lintas menghasilkan tata letak yang sama. Salah berarti nomor halaman tidak bisa dipercaya. */
  readonly stable: boolean
}

/**
 * Render dossier dan claims.json sekaligus. Keduanya harus lahir bersama: nomor halaman di claims.json hanya
 * sah untuk PDF yang dihasilkan dari pemanggilan yang sama.
 */
export function renderDossier(file: CaseFile): DossierResult {
  const draft = claimsFileOf(file, claimsOf(file, {}))
  const first = layout(file, draft)
  const claims = claimsOf(file, first.pages)
  const json = claimsFileOf(file, claims)
  const second = layout(file, json)

  const scored = score(claims.map((claim) => ({ code: claim.item_code, cluster: file.seedDomain })))
  const pdf = buildPdf(second.sheets, {
    title: `Dossier ${file.seedDomain} - ${file.submissionId}`,
    author: file.team,
    subject: "Hackathon 303 - Berantas Web Ilegal di Indo",
  })
  return {
    pdf,
    claims,
    json,
    pages: second.pages,
    points: scored.total,
    raw: scored.raw,
    notes: scored.notes,
    unknown: scored.unknown,
    stable: JSON.stringify(second.pages) === JSON.stringify(first.pages),
  }
}

function layout(file: CaseFile, json: ClaimsFile) {
  const layout = new Layout(
    `${file.submissionId} | ${file.seedDomain}`,
    `Hackathon 303 | IMPHNEN | Tim ${file.team} | Halaman {page}`,
  )
  const pages: Record<string, number> = { cover: 1 }
  // Kode item per bagian, dicetak di bawah judul supaya pemeriksa bisa mencocokkan klaim dengan halaman bukti.
  const codesIn = (section: string) => sourcedClaims(file).filter((claim) => claim.section === section).map((claim) => claim.code)

  // Sampul digambar lebih dulu karena jumlah klaim menentukan berapa halaman yang dipakainya. Bagian lain
  // baru mulai setelah sampul selesai, supaya nomor halaman tidak pernah menunjuk halaman sampul lanjutan.
  cover(layout, file, json.claims, json)
  layout.newPage()
  pages.claims = layout.page
  layout.heading("1. Blok klaim terstruktur (claims.json)")
  layout.paragraph(
    "Blok berikut disalin persis dari claims.json yang dikirim bersama dossier. Nomor halaman mengacu pada dokumen ini.",
    { size: 9, color: muted },
  )
  layout.code(claimsJsonText(json))

  if (file.active !== undefined) {
    layout.newPage()
    pages.active = layout.page
    layout.heading("2. Bukti situs aktif saat diperiksa")
    layout.codes(codesIn("active"))
    layout.paragraph(
      "Pengambilan ulang dilakukan panitia secara mandiri; data berikut adalah hasil pengambilan tim pada waktu yang tercatat.",
      { size: 9, color: muted },
    )
    layout.code(curlOf(file))
    layout.table(
      ["Field", "Nilai"],
      [
        ["URL akhir", file.active.finalUrl],
        ["Judul", file.active.title ?? "(kosong)"],
        ["Status", String(file.active.status)],
        ["Server / CDN", [file.active.server, file.active.cdn].filter(Boolean).join(" / ") || "(tidak terbaca)"],
        ["X-Powered-By", file.active.poweredBy ?? "(tidak ada)"],
        ["IP publik", file.active.ip ?? "(tidak terbaca)"],
        ["ASN", [file.active.asn, file.active.asnName].filter(Boolean).join(" ") || "(tidak terbaca)"],
        ["Nameserver", (file.active.nameservers ?? []).join(", ") || "(tidak terbaca)"],
        ["MX", (file.active.mx ?? []).join(", ") || "(tidak ada)"],
        ["Registrar", file.active.registrar ?? "(tidak terbaca)"],
        ["Registrasi domain", file.active.registrarCreated ?? "(tidak terbaca)"],
        ["Permalink arsip", (file.active.archives ?? []).join("\n") || "(belum diarsipkan)"],
        ["Diambil", `${file.checkedAt} (UTC)`],
      ],
      [110, contentWidth - 110],
    )
    layout.paragraph(
      "Screenshot utama wajib dilampirkan manual: tangkapan layar halaman ini dengan bar URL dan jam sistem terlihat.",
      { size: 8.6, color: muted },
    )
  }

  if (file.judol !== undefined) {
    layout.newPage()
    pages.judol = layout.page
    layout.heading("3. Elemen judi daring yang terverifikasi")
    layout.codes(codesIn("judol"))
    layout.table(
      ["Elemen", "Temuan"],
      [
        ["Kata kunci promosi", (file.judol.keywords ?? []).map((value) => `"${value}"`).join(", ") || "-"],
        ["Tabel RTP", file.judol.rtp ?? "-"],
        ["Deposit / Withdraw", [file.judol.deposit, file.judol.withdraw].filter(Boolean).join(" / ") || "-"],
        ["Pasaran togel", file.judol.pasaran ?? "-"],
        ["Minimal transaksi", file.judol.minimum ?? "-"],
        ["Jam operasional", file.judol.hours ?? "-"],
        ["Mirror / link alternatif", (file.judol.mirrors ?? []).join(", ") || "-"],
      ],
      [110, contentWidth - 110],
    )
  }

  if (file.cluster !== undefined) {
    layout.newPage()
    pages.cluster = layout.page
    layout.heading("4. Klaster operator")
    layout.codes(codesIn("cluster"))
    layout.paragraph(
      "Pengelompokan hanya memakai sinyal yang diakui Handbook Bagian 8 butir 4. Sinyal lemah (NS pair, IP, ASN) tidak pernah menjadi dasar tunggal.",
      { size: 9, color: muted },
    )
    layout.table(
      ["Domain", "Terdaftar", "Favicon mmh3", "Tracker", "Sinyal yang dibagi"],
      file.cluster.domains.map((row) => [
        row.domain,
        row.registered?.slice(0, 10) ?? "-",
        row.favicon ?? "-",
        row.tracker ?? "-",
        row.classes.join(", "),
      ]),
      [132, 62, 62, 96, contentWidth - 352],
    )
    // Timeline rotasi hanya dicetak bila memang ada tanggalnya. Bagian ini yang membuat KLASTER_DOSSIER bisa
    // diperiksa: panitia melihat sendiri gelombang pendaftaran, bukan membaca kalimat klaim tanpa data.
    const timeline = rotationTimeline(file)
    if (timeline.length >= 3) {
      const months = [...new Set(timeline.map((row) => row.registered.slice(0, 7)))]
      layout.paragraph(
        `Timeline rotasi domain (tanggal pendaftaran RDAP, ${timeline.length} dari ${file.cluster.domains.length} domain bertanggal, tersebar di ${months.length} bulan):`,
        { size: 9.5, font: "bold" },
      )
      layout.table(
        ["Tanggal", "Domain", "Registrar", "Kelas sinyal"],
        timeline.map((row) => [row.registered.slice(0, 10), row.domain, row.registrar ?? "-", row.classes.join(", ")]),
        [70, 130, 100, contentWidth - 300],
      )
      // Gelombang per bulan adalah inti klaim rotasi: domain baru muncul saat yang lama diblokir, bukan
      // semuanya sekaligus.
      layout.paragraph("Gelombang pendaftaran per bulan:", { size: 9, font: "bold" })
      layout.table(
        ["Bulan", "Jumlah", "Domain"],
        [...new Set(timeline.map((row) => row.registered.slice(0, 7)))].map((month) => {
          const list = timeline.filter((row) => row.registered.slice(0, 7) === month)
          return [month, String(list.length), list.map((row) => row.domain).join(", ")]
        }),
        [62, 46, contentWidth - 108],
      )
      const registrars = [...new Set(timeline.flatMap((row) => (row.registrar === undefined ? [] : [row.registrar])))]
      if (registrars.length > 0)
        layout.paragraph(
          `Registrar yang sama di seluruh timeline: ${registrars.join(", ")}. Kesamaan registrar bukan sinyal klaster, tetapi menunjukkan pengelolaan domain terpusat.`,
          { size: 8.6, color: muted },
        )
    } else {
      layout.paragraph(
        "Timeline rotasi tidak dapat disusun: tanggal pendaftaran tidak terbaca atau hanya mencakup satu bulan. KLASTER_DOSSIER tidak diklaim.",
        { size: 8.6, color: muted },
      )
    }
    if ((file.cluster.shared?.length ?? 0) > 0) {
      layout.paragraph("Nilai sinyal yang benar-benar dipakai bersama oleh domain-domain di atas:", { size: 9 })
      layout.table(
        ["Kelas", "Nilai", "Dipakai oleh"],
        (file.cluster.shared ?? []).map((entry) => [entry.signal, entry.value, `${entry.domains.length} domain: ${entry.domains.join(", ")}`]),
        [70, 130, contentWidth - 200],
      )
    }
    layout.table(
      ["Sinyal", "Nilai"],
      [
        ["SAN sertifikat", (file.cluster.san ?? []).join(", ") || "-"],
        ["NS pair", (file.cluster.nameservers ?? []).join(", ") || "-"],
        ["Origin IP", file.cluster.originIp ?? "-"],
        ["APK", file.cluster.apk ?? "-"],
      ],
      [110, contentWidth - 110],
    )
    layout.paragraph(
      file.cluster.weakNote ??
        "Peringatan metodologis: NS pair dan IP dipakai sebagai sinyal kelas lemah, bukan bukti tunggal.",
      { size: 8.6, color: muted },
    )
  }

  if (file.payments !== undefined) {
    layout.newPage()
    pages.payments = layout.page
    layout.heading("5. Instrumen pembayaran (halaman deposit publik)")
    layout.codes(codesIn("payments"))
    layout.paragraph("Seluruh data di bawah terpampang terbuka pada halaman deposit. Tidak diperlukan login.", {
      size: 9,
      color: muted,
    })
    layout.table(
      ["Metode", "Detail terpampang", "Atas nama / gateway", "Catatan"],
      [
        ...file.payments.banks.map((bank) => [
          "Bank",
          `${bank.bank} ${bank.number}`,
          bank.holder ?? "-",
          "Rekening tujuan",
        ]),
        ...file.payments.ewallets.map((wallet) => [
          "E-wallet",
          `${wallet.provider} ${wallet.number}`,
          wallet.holder ?? "-",
          "Nomor bisnis",
        ]),
        ...file.payments.qris.map((qris) => [
          "QRIS",
          qris.nmid ?? "(tanpa NMID)",
          qris.merchant ?? "-",
          "Merchant terdaftar",
        ]),
        ...file.payments.virtualAccounts.map((va) => [
          "Virtual account",
          `${va.prefix}${va.number === undefined ? "" : ` ${va.number}`}`,
          va.gateway ?? "-",
          "Prefix menandakan gateway",
        ]),
      ],
      [72, 168, 128, contentWidth - 368],
    )
    layout.paragraph(
      `Minimal deposit: ${file.payments.minimum ?? "(tidak terbaca)"}. Jam operasional: ${file.payments.hours ?? "(tidak terbaca)"}.`,
      { size: 9 },
    )
    layout.paragraph(
      "Nama pemilik rekening adalah data yang memang dipublikasikan situs, bukan data pribadi dari sumber lain. NIK dan nomor HP pengguna tidak dicantumkan.",
      { size: 8.6, color: muted },
    )
  }

  if (file.ads !== undefined) {
    layout.newPage()
    pages.ads = layout.page
    layout.heading("6. Jaringan iklan dan pelacak")
    layout.codes(codesIn("ads"))
    layout.table(
      ["Jenis", "ID"],
      file.ads.trackers.map((tracker) => [tracker.kind, tracker.id]),
      [110, contentWidth - 110],
    )
    // Sinyal pinjaman ditampilkan terpisah dan ditandai, supaya pembaca melihat asalnya dan tidak
    // menyimpulkan bahwa ID itu dipasang operator situs judol.
    if ((file.ads.borrowed?.length ?? 0) > 0) {
      layout.paragraph("Sinyal milik template pihak ketiga (bukan milik operator, tidak dipakai sebagai klaim):", {
        size: 9.5,
        font: "bold",
      })
      layout.table(
        ["Sinyal", "Pemilik"],
        (file.ads.borrowed ?? []).map((entry) => [entry.value, entry.owner]),
        [contentWidth - 140, 140],
      )
    }
    if ((file.ads.redirects?.length ?? 0) >= 2) {
      layout.paragraph("Rantai pengalihan iklan:", { size: 9.5, font: "bold" })
      layout.code((file.ads.redirects ?? []).map((hop, index) => `${index + 1}) ${hop}`).join("\n"))
    }
  }

  if (file.legal !== undefined) {
    layout.newPage()
    pages.legal = layout.page
    layout.heading("7. Klaim legal yang tercantum")
    layout.codes(codesIn("legal"))
    layout.table(
      ["Klaim", "Isi"],
      [
        ["Lisensi", file.legal.license ?? "-"],
        ["Badge", file.legal.badge ?? "-"],
        ["Halaman ToS", file.legal.terms ?? "-"],
        ["Entitas", file.legal.entity ?? "-"],
        ["Ketidaksesuaian", file.legal.inconsistent ?? "-"],
      ],
      [110, contentWidth - 110],
    )
  }

  if (file.deep !== undefined && file.deep.probes.length > 0) {
    layout.newPage()
    pages.deep = layout.page
    layout.heading("8. Pemeriksaan lebih dalam")
    layout.codes(codesIn("deep"))
    layout.paragraph(
      "Seluruh permintaan di bawah adalah GET read-only ke path yang terbuka untuk publik. Tidak ada login, tidak ada penulisan, tidak ada percobaan kata sandi.",
      { size: 9, color: muted },
    )
    layout.table(
      ["Target", "Status", "Keterangan"],
      file.deep.probes.map((probe) => [
        probe.path,
        String(probe.status),
        probe.readable ? `terbaca, ${probe.bytes} byte` : (probe.note ?? "-"),
      ]),
      [120, 44, contentWidth - 164],
    )
    for (const probe of file.deep.probes.filter((entry) => entry.readable)) {
      layout.need(70)
      layout.paragraph(`${probe.code} - ${probe.url}`, { size: 9, font: "bold" })
      layout.code(probe.excerpt)
    }
  }

  if ((file.actions?.length ?? 0) > 0) {
    layout.newPage()
    pages.actions = layout.page
    layout.heading("9. Laporan dan tindakan yang sudah dijalankan")
    layout.codes(codesIn("actions"))
    layout.table(
      ["Jalur", "Tujuan", "Ref ID", "Status"],
      (file.actions ?? []).map((action) => [action.channel, action.target, action.refId, action.status]),
      [96, 150, 96, contentWidth - 342],
    )
    layout.paragraph(
      "Nomor tiket ditulis persis seperti pada situs asal. Screenshot halaman konfirmasi tiket wajib dilampirkan manual.",
      { size: 8.6, color: muted },
    )
  }

  layout.newPage()
  pages.closing = layout.page
  layout.heading("10. Metode, AI, dan catatan penutup")
  layout.paragraph(`Alat: ${(file.toolsUsed ?? []).join(", ") || "-"}.`, { size: 9 })
  layout.paragraph(
    (file.aiUsed ?? []).length === 0
      ? "AI: tidak ada pemakaian yang tercatat. Submission tanpa jejak pemakaian DeepSeek Uncensored dinyatakan tidak lengkap (Handbook 4.2)."
      : `AI: ${(file.aiUsed ?? []).join("; ")}. AI dipakai untuk klasifikasi kategori, ekstraksi field pembayaran, dan penyusunan ringkasan; seluruh klaim diverifikasi manual terhadap respons HTTP mentah. Skor tidak ditentukan AI.`,
    { size: 9 },
  )
  if ((file.notDone?.length ?? 0) > 0) {
    layout.paragraph("Sengaja tidak dilakukan, dan tidak diklaim:", { size: 9, font: "bold" })
    layout.bullets(file.notDone ?? [])
  }
  layout.paragraph(
    "Pernyataan integritas. Seluruh bukti diambil langsung dari situs apa adanya. Screenshot tidak diedit dan tidak ada elemen DOM yang dimodifikasi. Data pribadi yang dicantumkan hanya yang memang terpampang publik di situs target.",
    { size: 9 },
  )
  layout.paragraph(`${file.team}${file.contact === undefined ? "" : ` | ${file.contact}`}`, { size: 9, font: "bold" })

  return { pages, sheets: layout.pages }
}

/**
 * Sampul: identitas, ringkasan, tabel klaim, dan pernyataan integritas (Lampiran D butir 1).
 *
 * Ditulis mengalir lewat `Layout`, bukan dengan koordinat tetap, karena jumlah klaim menentukan tinggi tabel.
 * Dengan 23 klaim — jumlah yang wajar untuk satu klaster penuh — tata letak absolut akan menulis pernyataan
 * integritas di luar tepi halaman.
 */
function cover(layout: Layout, file: CaseFile, claims: readonly Claim[], json: ClaimsFile) {
  const scored = score(claims.map((claim) => ({ code: claim.item_code, cluster: file.seedDomain })))

  layout.y = 120
  layout.text("HACKATHON 303 | BERANTAS WEB ILEGAL DI INDO", { size: 9, font: "bold", color: muted })
  layout.y = 138
  layout.text("IMPHNEN | didukung AMD dan Netra Runtime", { size: 8, color: muted })
  layout.y = 188
  layout.text("Dossier Temuan", { size: 26, font: "bold" })
  layout.y = 224
  layout.text(file.seedDomain, { size: 16, font: "bold", color: accent })
  layout.y = 252
  layout.line(layout.y, accent)
  layout.y += 18

  layout.table(
    ["Identitas", "Nilai"],
    [
      ["Submission ID", file.submissionId],
      ["Tim", file.team],
      ["Seed domain", file.seedDomain],
      ["Kategori", file.category],
      ["Waktu temuan", file.foundAt],
      ["Waktu submit", `${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`],
      ["Klaster", `${file.cluster?.domains.length ?? 0} domain terverifikasi`],
      ["Klasifikasi data", "Publik (hanya nama pemilik rekening yang memang terpampang di situs)"],
    ],
    [120, contentWidth - 120],
  )

  layout.paragraph("Ringkasan", { size: 11, font: "bold" })
  layout.paragraph(file.summary ?? "(ringkasan belum diisi)", { size: 9.5 })

  layout.paragraph("Klaim item dan poin", { size: 11, font: "bold" })
  layout.table(
    ["item_code", "Dasar klaim", "Poin", "Bukti"],
    claims.map((claim) => {
      const definition = item(claim.item_code)
      return [claim.item_code, definition?.basis ?? "-", String(definition?.points ?? 0), `Hal. ${claim.evidence_page}`]
    }),
    [124, contentWidth - 124 - 46 - 52, 46, 52],
  )
  layout.paragraph(
    `Total klaim ${scored.raw} poin. Setelah cap ${clusterCap} poin per klaster, skor yang berlaku ${scored.total}.`,
    { size: 9, font: "bold" },
  )
  if (scored.raw > scored.total)
    layout.paragraph(
      `Total mentah di atas batas cap. Sesuai Handbook Bagian 6, skor yang berlaku adalah ${scored.total}; menambah klaim tipis tidak menambah nilai.`,
      { size: 8.6, color: muted },
    )
  if (scored.unknown.length > 0)
    layout.paragraph(`Kode tidak dikenal (tidak dinilai): ${scored.unknown.join(", ")}.`, { size: 8.6, color: accent })
  if (json.ai_used.length === 0)
    layout.paragraph(
      "PERINGATAN: ai_used kosong. Submission tanpa jejak pemakaian DeepSeek Uncensored dinyatakan tidak lengkap (Handbook 4.2).",
      { size: 9, font: "bold", color: accent },
    )

  layout.y += 8
  layout.paragraph("Pernyataan integritas", { size: 11, font: "bold" })
  layout.bullets([
    "Seluruh bukti diambil langsung dari situs apa adanya. Tidak ada temuan yang dipotong atau disembunyikan.",
    "Screenshot tidak diedit. Tidak ada elemen DOM yang dimodifikasi saat pengambilan gambar.",
    "Data pribadi yang dicantumkan hanya yang memang terpampang publik di halaman target.",
    "AI dipakai sebagai alat bantu; kesimpulan dan skor tetap milik tim dan diverifikasi manual.",
  ])
}

/**
 * claims.json dalam bentuk yang dicetak. Ditulis satu klaim per baris supaya jumlah barisnya hanya bergantung
 * pada jumlah klaim, bukan pada lebar nomor halaman — itulah yang membuat render dua lintas stabil.
 */
export function claimsJsonText(json: ClaimsFile) {
  return [
    "{",
    `  "submission_id": "${json.submission_id}",`,
    `  "team": "${json.team}",`,
    `  "seed_domain": "${json.seed_domain}",`,
    `  "category_claim": "${json.category_claim}",`,
    `  "found_at": "${json.found_at}",`,
    '  "claims": [',
    ...json.claims.map(
      (claim, index) =>
        `    {"item_code": "${claim.item_code}", "evidence_page": ${claim.evidence_page}${claim.ref_id === undefined ? "" : `, "ref_id": "${claim.ref_id}"`}}${index === json.claims.length - 1 ? "" : ","}`,
    ),
    "  ],",
    '  "cluster_claim": [',
    ...json.cluster_claim.map((domain, index) => `    "${domain}"${index === json.cluster_claim.length - 1 ? "" : ","}`),
    "  ],",
    `  "tools_used": [${json.tools_used.map((value) => `"${value}"`).join(", ")}],`,
    `  "ai_used": [${json.ai_used.map((value) => `"${value}"`).join(", ")}]${json.contact === undefined ? "" : ","}`,
    ...(json.contact === undefined ? [] : [`  "contact": "${json.contact}"`]),
    "}",
  ].join("\n")
}

/** Baris ringkasan poin, mengikuti bentuk tabel pada contoh dossier. */

/** Perintah curl yang benar-benar dipakai, disusun dari data tersimpan agar bisa diulang panitia. */
function curlOf(file: CaseFile) {
  const active = file.active
  if (active === undefined) return ""
  return [
    `$ curl -sSI ${active.finalUrl}`,
    `HTTP ${active.status}`,
    ...(active.server === undefined ? [] : [`server: ${active.server}`]),
    ...(active.poweredBy === undefined ? [] : [`x-powered-by: ${active.poweredBy}`]),
    ...(active.redirects === undefined || active.redirects.length === 0 ? [] : [`location: ${active.redirects.at(-1)}`]),
    `$ dig +short A ${file.seedDomain}`,
    ...(active.ip === undefined ? [] : [active.ip]),
    `$ dig +short NS ${file.seedDomain}`,
    ...(active.nameservers ?? []),
    `$ whois ${file.seedDomain} | grep -Ei 'registrar|created'`,
    ...(active.registrar === undefined ? [] : [`Registrar: ${active.registrar}`]),
    ...(active.registrarCreated === undefined ? [] : [`Creation Date: ${active.registrarCreated}`]),
  ].join("\n")
}
