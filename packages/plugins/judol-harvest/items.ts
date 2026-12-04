/**
 * Katalog item_code resmi Hackathon 303, disalin dari Handbook Peserta v1.0 Lampiran A.
 *
 * Kenapa katalog ini ada di kode, bukan di kepala model: panitia menilai "kode persis seperti tertulis", dan
 * kode yang tidak dikenali tidak dinilai sama sekali. Menyimpan daftarnya di sini membuat plugin bisa menolak
 * kode salah ketik sebelum dossier dikirim, dan menghitung poin dengan aturan Bagian 6.1 yang sama dengan
 * yang dipakai pipeline panitia.
 */

/** Kelas verifikasi: AUTO diputuskan mesin, SEMI dihitung mesin lalu disampel, JURI wajib manusia. */
export type VerificationClass = "AUTO" | "SEMI" | "JURI"

export type ItemDefinition = {
  readonly code: string
  readonly points: number
  readonly verification: VerificationClass
  /** Dasar klaim, disalin dari Lampiran A. Dipakai sebagai panduan saat menyusun bukti. */
  readonly basis: string
}

/**
 * Poin diambil tertinggi, bukan dijumlahkan. Satu klaster hanya boleh mengklaim satu milestone tindakan.
 * Lihat Bagian 6.1: "Milestone tindakan (ACT_*) tidak dijumlahkan: diambil yang tertinggi."
 */
export const actionItems = [
  { code: "ACT_TICKET", points: 3, verification: "SEMI", basis: "Laporan abuse terkirim dan punya nomor tiket" },
  { code: "ACT_ADUAN", points: 3, verification: "SEMI", basis: "Aduan Komdigi/TrustPositif terkirim dan punya nomor aduan" },
  { code: "ACT_ACK", points: 4, verification: "SEMI", basis: "Abuse desk membalas secara resmi" },
  { code: "ACT_AD", points: 5, verification: "JURI", basis: "Iklan dicabut, app di-remove, atau PG suspend" },
  { code: "ACT_NXDOMAIN", points: 5, verification: "AUTO", basis: "Domain NXDOMAIN atau 5xx permanen setelah tindakan" },
  { code: "ACT_BLOCK", points: 5, verification: "AUTO", basis: "Blokir terverifikasi dari jejaring Indonesia" },
  { code: "ACT_MULTIRAIL", points: 5, verification: "SEMI", basis: "≥2 jalur tindakan aktif sekaligus" },
  { code: "ACT_FULL", points: 5, verification: "JURI", basis: "Klaster ≥10 + payment rail + ≥2 takedown + dossier reproducible" },
] as const satisfies readonly ItemDefinition[]

/**
 * Item klaster yang diberikan kepada pelapor PERTAMA klaster tersebut (Bagian 6.1: "poin klaster (KLASTER_)
 * diberikan kepada pelapor pertama"). Item lain diberikan kepada paket bukti terbaik, jadi keduanya dipisah.
 */
export const clusterAttributionItems = [
  { code: "KLASTER_SIG1", points: 1, verification: "AUTO", basis: "Satu sinyal klaster (favicon/tracker/cert/APK/infra/pola seri)" },
  { code: "KLASTER_SIG2", points: 2, verification: "AUTO", basis: "≥2 sinyal dari ≥2 kelas independen" },
  { code: "KLASTER_3", points: 3, verification: "AUTO", basis: "≥3 domain dengan ≥2 kelas sinyal, dedup rapi" },
  { code: "KLASTER_10", points: 3, verification: "AUTO", basis: "≥10 domain terverifikasi" },
] as const satisfies readonly ItemDefinition[]

/** Item yang dinilai dari paket bukti terbaik, bukan dari siapa yang melapor lebih dulu. */
export const dossierItems = [
  { code: "EVID_BASIC", points: 1, verification: "AUTO", basis: "Domain aktif, screenshot ber-timestamp, ringkasan" },
  { code: "EVID_ACTIVE", points: 1, verification: "AUTO", basis: "Bukti aktif saat diperiksa: header, IP, ASN, permalink arsip" },
  { code: "EVID_KEYWORD", points: 1, verification: "AUTO", basis: "Elemen judol terverifikasi: kata kunci, RTP, deposit/WD, bonus, pasaran" },
  { code: "EVID_FINGERPRINT", points: 1, verification: "AUTO", basis: "Framework, tema/vendor, hosting, registrar, CDN" },
  { code: "LINK_ALT", points: 2, verification: "AUTO", basis: "Halaman link alternatif dengan ≥2 mirror" },
  { code: "KLASTER_DOSSIER", points: 3, verification: "SEMI", basis: "Timeline rotasi domain, peta jaringan, arsip lengkap" },
  { code: "DEEP_DIRLIST", points: 2, verification: "AUTO", basis: "Directory listing atau bucket CDN terbuka" },
  { code: "DEEP_SOURCEMAP", points: 2, verification: "AUTO", basis: "Sourcemap atau JS bundle terbaca" },
  { code: "DEEP_GIT", points: 3, verification: "AUTO", basis: ".git terbuka (config, HEAD)" },
  { code: "DEEP_LOG", points: 3, verification: "AUTO", basis: "Log viewer / /telescope / /horizon terbaca" },
  { code: "DEEP_ENV", points: 3, verification: "AUTO", basis: ".env terbaca, nama dan nilai variabel dilampirkan" },
  { code: "DEEP_PMA", points: 3, verification: "SEMI", basis: "phpMyAdmin/Adminer terbuka, dibaca saja" },
  { code: "DEEP_SQL", points: 3, verification: "AUTO", basis: "Backup .sql atau .zip terbaca" },
  { code: "DEEP_SOURCE", points: 3, verification: "SEMI", basis: "Source direkonstruksi dari .git, diarsipkan dengan hash" },
  { code: "DEEP_DATA", points: 4, verification: "SEMI", basis: "Isi data benar-benar terbaca (tabel user/bet/transaksi)" },
  { code: "DEEP_WRITE", points: 4, verification: "SEMI", basis: "Write access terbukti, before-after, sudah dikembalikan" },
  { code: "LEGAL_CLAIM", points: 2, verification: "AUTO", basis: "Klaim lisensi, ToS, badge 18+, kontak resmi didokumentasikan" },
  { code: "LEGAL_INCONSISTENT", points: 3, verification: "SEMI", basis: "Inkonsistensi klaim terbukti (lisensi palsu, entitas/alamat fiktif)" },
  { code: "ADS_NETWORK", points: 3, verification: "AUTO", basis: "Ad network / AdSense / Meta ad teridentifikasi" },
  { code: "ADS_REDIRECT", points: 3, verification: "AUTO", basis: "Rantai redirect iklan ke mirror terdokumentasi (≤5 hop)" },
  { code: "ADS_AUDIT", points: 3, verification: "AUTO", basis: "Audit pelacak lengkap: GA/GTM/Pixel/affiliate/sponsored" },
  { code: "ADS_STORE", points: 3, verification: "AUTO", basis: "APK atau Play Store listing teridentifikasi" },
  { code: "PAY_BANK", points: 4, verification: "SEMI", basis: "Rekening bank deposit: bank, nomor, nama terpampang" },
  { code: "PAY_EWALLET", points: 4, verification: "SEMI", basis: "E-wallet deposit dan nama terpampang" },
  { code: "PAY_QRIS", points: 4, verification: "SEMI", basis: "QRIS merchant / NMID" },
  { code: "PAY_VA", points: 4, verification: "AUTO", basis: "Prefix VA menandakan payment gateway" },
  { code: "PAY_MAP", points: 4, verification: "SEMI", basis: "Peta pembayaran lengkap: instrumen, PG, minimum, jam" },
  { code: "PAY_DOSSIER", points: 4, verification: "JURI", basis: "Paket pembayaran siap kirim ke PG atau bank" },
] as const satisfies readonly ItemDefinition[]

const catalog = new Map<string, ItemDefinition>(
  [...clusterAttributionItems, ...dossierItems, ...actionItems].map((item) => [item.code, item]),
)

export function item(code: string): ItemDefinition | undefined {
  return catalog.get(code)
}

export function allItems(): readonly ItemDefinition[] {
  return [...catalog.values()]
}

/** Kode yang tidak ada di katalog tidak dinilai panitia, jadi lebih baik ditolak sebelum dossier dikirim. */
export function unknownCodes(codes: readonly string[]) {
  return codes.filter((code) => !catalog.has(code))
}

/**
 * Batas Bagian 6.1. Diekspor supaya laporan bisa menyebut angkanya, bukan menyembunyikannya di dalam fungsi.
 */
export const clusterCap = 20
export const fullClusterCount = 4
export const overflowMultiplier = 0.5
export const duplicateCreditMultiplier = 0.1
export const duplicateCreditCap = 5

export type ScoredClaim = {
  readonly code: string
  readonly points: number
  readonly verification: VerificationClass
  /** Poin setelah aturan cap dan pembobotan klaster. */
  readonly credited: number
  readonly note?: string
}

export type ClaimInput = {
  readonly code: string
  /** Klaster pemilik klaim. Klaim tanpa klaster dihitung sebagai klaster tunggal. */
  readonly cluster?: string
  /** Nominal tiket/aduan untuk ACT_*, dipakai saat milestone diambil tertinggi. */
  readonly refId?: string
}

export type ScoreResult = {
  readonly claims: readonly ScoredClaim[]
  /** Total setelah semua aturan. Inilah angka yang berlaku, bukan jumlah poin mentah. */
  readonly total: number
  /** Jumlah poin mentah sebelum cap. Ditampilkan supaya terlihat berapa yang dipotong aturan. */
  readonly raw: number
  readonly notes: readonly string[]
  readonly unknown: readonly string[]
}

/**
 * Hitung poin dengan aturan Bagian 6.1.
 *
 * Aturan yang diterapkan, berurutan:
 * 1. Kode tak dikenal tidak dinilai.
 * 2. Milestone tindakan (ACT_*) diambil tertinggi per klaster, bukan dijumlahkan.
 * 3. Cap 20 poin per klaster.
 * 4. Klaster ke-5 dan seterusnya bernilai x0.5.
 * 5. Poin 5 hanya sah bila klaim yang sama punya minimal satu item poin 1-4.
 * 6. Item JURI tidak dinilai bila tidak ada satu pun item AUTO yang valid.
 *
 * `clustersReportedByOthers` menandai klaster yang sudah dilaporkan tim lain: klaim klaster di dalamnya
 * hanya mendapat kredit konfirmasi 0,1x dengan batas 5 poin, sesuai aturan duplikat.
 */
export function score(
  claims: readonly ClaimInput[],
  options: { readonly clustersReportedByOthers?: readonly string[] } = {},
): ScoreResult {
  const unknown = unknownCodes(claims.map((claim) => claim.code))
  const notes: string[] = []
  const reportedByOthers = new Set(options.clustersReportedByOthers ?? [])

  const resolved = claims.flatMap((claim) => {
    const definition = item(claim.code)
    if (definition === undefined) return []
    return [{ claim, definition, cluster: claim.cluster ?? "(tanpa klaster)" }]
  })

  // Gerbang kelayakan. Dua aturan Bagian 6.1 bergantung pada isi submission, bukan pada klaim itu sendiri.
  //
  // Poin 5 hanya sah bila ada minimal satu item poin 1-4 yang valid. Item AUTO poin 5 seperti ACT_NXDOMAIN
  // tidak bisa menjadi tiket masuknya sendiri, jadi gerbang ini dihitung dari item poin <= 4 saja.
  const hasSupport = resolved.some((entry) => entry.definition.points <= 4 && entry.definition.verification !== "JURI")
  // Item JURI tidak dinilai tanpa minimal satu item AUTO yang valid.
  const hasAuto = resolved.some((entry) => entry.definition.verification === "AUTO")

  const eligible = (entry: (typeof resolved)[number]) => {
    if (entry.definition.verification === "JURI") return hasAuto
    if (entry.definition.points === 5) return hasSupport
    return true
  }

  const rejected = resolved.filter((entry) => !eligible(entry))
  if (rejected.some((entry) => entry.definition.points === 5))
    notes.push(
      `Item poin 5 (${[...new Set(rejected.filter((entry) => entry.definition.points === 5).map((entry) => entry.definition.code))].join(", ")}) tidak sah tanpa minimal satu item poin 1-4 yang valid (Bagian 6.1).`,
    )
  if (rejected.some((entry) => entry.definition.verification === "JURI"))
    notes.push("Item JURI tidak dinilai karena tidak ada item AUTO yang valid di submission ini (Bagian 6.1).")

  // Milestone tindakan diambil tertinggi per klaster, bukan dijumlahkan.
  const bestAction = new Map<string, number>()
  for (const entry of resolved) {
    if (!entry.definition.code.startsWith("ACT_")) continue
    if (!eligible(entry)) continue
    const current = bestAction.get(entry.cluster) ?? 0
    if (entry.definition.points > current) bestAction.set(entry.cluster, entry.definition.points)
  }

  // Poin per klaster dihitung dari klaim yang layak saja. Memakai poin mentah di sini adalah kesalahan yang
  // tidak terlihat sampai audit: satu item JURI tanpa AUTO akan menambah total klaster walau item itu
  // sendiri tidak dinilai.
  const perCluster = new Map<string, { raw: number; claims: typeof resolved }>()
  for (const entry of resolved) {
    const bucket = perCluster.get(entry.cluster) ?? { raw: 0, claims: [] }
    const counted =
      eligible(entry) &&
      (!entry.definition.code.startsWith("ACT_") || entry.definition.points === bestAction.get(entry.cluster))
    if (counted) bucket.raw += entry.definition.points
    bucket.claims.push(entry)
    perCluster.set(entry.cluster, bucket)
  }

  // Klaster diurutkan menurut poin mentah supaya aturan "4 klaster penuh" jatuh ke klaster terkuat.
  const ranked = [...perCluster.entries()].toSorted((a, b) => b[1].raw - a[1].raw)
  const clusterWeight = new Map<string, number>()
  for (const [index, [cluster]] of ranked.entries()) {
    clusterWeight.set(cluster, index < fullClusterCount ? 1 : overflowMultiplier)
  }
  if (ranked.length > fullClusterCount)
    notes.push(`Klaster ke-${fullClusterCount + 1} dan seterusnya bernilai x${overflowMultiplier} (Bagian 6.1).`)

  const credited = new Map<string, number>()
  for (const [cluster, bucket] of perCluster) {
    const weight = clusterWeight.get(cluster) ?? 1
    const duplicate = reportedByOthers.has(cluster)
    const capped = Math.min(clusterCap, bucket.raw)
    if (bucket.raw > clusterCap)
      notes.push(`Klaster ${cluster}: ${bucket.raw} poin mentah dipotong ke cap ${clusterCap}.`)
    const value = duplicate ? Math.min(duplicateCreditCap, capped * duplicateCreditMultiplier) : capped * weight
    credited.set(cluster, value)
  }

  // Bagian tiap klaim sebanding dengan poin layak di klasternya. Klaim yang tidak layak selalu 0, apa pun
  // nilai klaster lainnya.
  const claimsOut: ScoredClaim[] = resolved.map((entry) => {
    const bucket = perCluster.get(entry.cluster)
    const counted =
      eligible(entry) &&
      (!entry.definition.code.startsWith("ACT_") || entry.definition.points === bestAction.get(entry.cluster))
    const share =
      bucket === undefined || bucket.raw === 0 || !counted
        ? 0
        : ((credited.get(entry.cluster) ?? 0) * entry.definition.points) / bucket.raw
    return {
      code: entry.definition.code,
      points: entry.definition.points,
      verification: entry.definition.verification,
      credited: round(share),
      ...(counted ? {} : { note: noteFor(entry.definition) }),
    }
  })

  const total = round([...credited.values()].reduce((sum, value) => sum + value, 0))
  const raw = [...perCluster.values()].reduce((sum, bucket) => sum + bucket.raw, 0)
  return { claims: claimsOut, total, raw, notes, unknown }
}

/**
 * Alasan sebuah klaim tidak dihitung, dipakai untuk menjelaskan ke pengguna.
 *
 * Urutannya penting: alasan ketidaklayakan diperiksa lebih dulu. Versi sebelumnya memeriksa awalan `ACT_`
 * lebih dulu, sehingga `ACT_NXDOMAIN` yang diklaim sendirian dilaporkan sebagai "milestone lebih rendah" —
 * padahal milestone itu justru satu-satunya klaim, dan alasan sebenarnya adalah tidak ada item poin 1-4
 * pendukung. Pesan yang salah membuat pengguna memperbaiki hal yang tidak perlu.
 */
function noteFor(definition: ItemDefinition) {
  const reasons: string[] = []
  if (definition.points === 5) reasons.push("poin 5 tanpa item poin 1-4 pendukung")
  if (definition.verification === "JURI") reasons.push("JURI tanpa AUTO pendukung")
  if (reasons.length > 0) return reasons.join("; ")
  if (definition.code.startsWith("ACT_")) return "milestone lebih rendah, hanya yang tertinggi dihitung"
  return "tidak dihitung"
}

function round(value: number) {
  return Math.round(value * 100) / 100
}
