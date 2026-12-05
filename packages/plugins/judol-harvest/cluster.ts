/**
 * Pengelompokan domain jadi klaster operator, memakai sinyal yang diakui handbook.
 *
 * Handbook Bagian 8 butir 4 menyebut sinyal yang sah: favicon hash, ID pelacak, SAN sertifikat, sertifikat
 * APK, NS pair, dan pola nama domain. Tetapi Bagian 6.3 butir 4 dan glosarium menegaskan sinyal lemah
 * (NS pair, IP bersama, ASN) TIDAK boleh berdiri sendiri sebagai dasar klaster.
 *
 * Karena itu modul ini memisahkan sinyal kuat dari sinyal lemah, dan hanya menyatakan dua domain satu klaster
 * bila ada bukti kuat, atau bukti lemah yang dikuatkan minimal satu sinyal lain. Tanpa aturan ini, ratusan
 * domain Cloudflare akan "satu klaster" dan klaim KLASTER_SIG2 gugur saat audit.
 */

/** Sinyal kuat: dipakai bersama hampir tidak mungkin kebetulan. */
export type StrongSignal =
  | "favicon"
  | "tracker"
  | "certificate"
  | "apk"
  | "content"
  | "name-pattern"

/** Sinyal lemah: dipakai bersama bisa kebetulan, butuh pendukung. */
export type WeakSignal = "nameserver" | "ip" | "asn"

export type SignalClass = StrongSignal | WeakSignal

/**
 * Kelas sinyal yang diakui Handbook Lampiran A.2 untuk klaim KLASTER_*.
 *
 * Daftarnya persis "favicon/tracker/cert/APK/infra/pola seri". `content` sengaja TIDAK ada di sini:
 * kemiripan judul memang berguna untuk menghubungkan domain, tetapi panitia tidak menyebutnya sebagai sinyal
 * klaster, jadi menjadikannya dasar KLASTER_SIG2 adalah klaim yang tidak didukung katalog item. Ia tetap
 * dipakai sebagai penghubung dan pendukung, bukan sebagai dasar pemberian kode.
 */
const countedSignals = new Set<SignalClass>(["favicon", "tracker", "certificate", "apk", "name-pattern", "nameserver", "ip", "asn"])

export type DomainSignals = {
  readonly domain: string
  readonly favicon?: string
  readonly trackers?: readonly string[]
  /**
   * Sidik jari sertifikat TLS (SHA-256), bukan daftar nama SAN.
   *
   * Daftar nama SAN hampir selalu berisi domain itu sendiri, jadi dua domain berbeda tidak mungkin berbagi
   * nilai dan sinyal ini tidak pernah menyatukan apa pun. Sidik jari sertifikat yang sama adalah bukti kuat
   * bahwa sertifikat yang dipasang memang satu, dan panitia bisa memeriksanya dengan `openssl s_client`.
   */
  readonly certificate?: string
  readonly apk?: string
  readonly nameservers?: readonly string[]
  readonly ip?: string
  readonly asn?: string
  /** Teks khas yang dipakai bersama, misalnya nama merek di judul atau template error yang sama. */
  readonly content?: string
  /** Pola nama domain, misalnya seri `slot123-*`. */
  readonly namePattern?: string
}

export type ClusterEdge = {
  readonly a: string
  readonly b: string
  readonly signal: SignalClass
  readonly value: string
}

export type Cluster = {
  readonly domains: readonly string[]
  /** Kelas sinyal yang menyatukan klaster ini. Dipakai untuk memutuskan KLASTER_SIG1 vs SIG2. */
  readonly classes: readonly SignalClass[]
  readonly edges: readonly ClusterEdge[]
}

/** Berapa kelas sinyal yang dibutuhkan sebelum klaster dianggap sah. */
const minimumIndependentClasses = 2

/**
 * Kelompokkan domain. Dua domain dianggap bertetangga bila berbagi satu sinyal kuat, atau berbagi sinyal
 * lemah DAN satu sinyal lain apa pun. Klaster adalah komponen terhubung dari graf itu, jadi tiga domain yang
 * masing-masing hanya berbagi sinyal lemah dengan tetangga berbeda tetap bisa sah selama ada sinyal kedua.
 */
export function cluster(signals: readonly DomainSignals[]): Cluster[] {
  const edges = collectEdges(signals)
  const parent = new Map(signals.map((entry) => [entry.domain, entry.domain]))

  const find = (value: string): string => {
    const root = parent.get(value) ?? value
    if (root === value) return value
    const resolved = find(root)
    parent.set(value, resolved)
    return resolved
  }
  const union = (a: string, b: string) => {
    const rootA = find(a)
    const rootB = find(b)
    if (rootA !== rootB) parent.set(rootA, rootB)
  }

  for (const edge of edges) union(edge.a, edge.b)

  const groups = new Map<string, string[]>()
  for (const entry of signals) {
    const root = find(entry.domain)
    groups.set(root, [...(groups.get(root) ?? []), entry.domain])
  }

  return [...groups.values()]
    .filter((domains) => domains.length > 1)
    .map((domains) => {
      const member = new Set(domains)
      const relevant = edges.filter((edge) => member.has(edge.a) && member.has(edge.b))
      return {
        domains: domains.toSorted(),
        classes: [...new Set(relevant.map((edge) => edge.signal))].toSorted(),
        edges: relevant,
      }
    })
    .toSorted((a, b) => b.domains.length - a.domains.length)
}

function collectEdges(signals: readonly DomainSignals[]) {
  const edges: ClusterEdge[] = []
  const byDomain = new Map(signals.map((entry) => [entry.domain, entry]))

  const connect = (signal: SignalClass, value: string, domains: readonly string[]) => {
    for (let index = 0; index < domains.length; index++)
      for (let other = index + 1; other < domains.length; other++)
        edges.push({ a: domains[index] as string, b: domains[other] as string, signal, value })
  }

  const group = (pick: (entry: DomainSignals) => readonly string[] | undefined) => {
    const buckets = new Map<string, string[]>()
    for (const entry of signals)
      for (const value of pick(entry) ?? [])
        buckets.set(value, [...(buckets.get(value) ?? []), entry.domain])
    return [...buckets.entries()].filter(([, domains]) => domains.length > 1)
  }

  for (const [value, domains] of group((entry) => (entry.favicon === undefined ? undefined : [entry.favicon])))
    connect("favicon", value, domains)
  for (const [value, domains] of group((entry) => entry.trackers))
    connect("tracker", value, domains)
  for (const [value, domains] of group((entry) => (entry.certificate === undefined ? undefined : [entry.certificate])))
    connect("certificate", value, domains)
  for (const [value, domains] of group((entry) => (entry.apk === undefined ? undefined : [entry.apk])))
    connect("apk", value, domains)
  // Judul kosong bukan sinyal. Tanpa saringan ini, dua halaman yang tidak punya <title> dianggap berbagi
  // "konten yang sama", dan pada data nyata itu menggabungkan enam domain yang tidak berhubungan.
  for (const [value, domains] of group((entry) =>
    entry.content === undefined || entry.content.trim().length < 8 ? undefined : [entry.content.trim()],
  ))
    connect("content", value, domains)
  for (const [value, domains] of group((entry) => (entry.namePattern === undefined ? undefined : [entry.namePattern])))
    connect("name-pattern", value, domains)
  for (const [value, domains] of group((entry) => entry.nameservers)) connect("nameserver", value, domains)
  for (const [value, domains] of group((entry) => (entry.ip === undefined ? undefined : [entry.ip])))
    connect("ip", value, domains)
  for (const [value, domains] of group((entry) => (entry.asn === undefined ? undefined : [entry.asn])))
    connect("asn", value, domains)

  return edges.filter((edge) => {
    // Favicon halaman parkir bukan bukti operator. Domain yang sudah mati menampilkan ikon bawaan layanan
    // parking (Sedo dan sejenisnya), dan pada data nyata tiga domain "à vendre" membentuk klaster lewat
    // ikon itu. Klaim seperti ini juga melanggar aturan mass-report domain mati/parkir.
    if (edge.signal === "favicon" && parkingFavicons.has(edge.value)) return false
    // Sinyal kuat boleh berdiri sendiri. Sinyal lemah butuh pendukung: pasangan domain yang sama harus juga
    // berbagi sinyal lain, kalau tidak ikatan itu dibuang sebelum penggabungan.
    if (!isWeak(edge.signal)) return true
    const other = byDomain.get(edge.a)
    const target = byDomain.get(edge.b)
    if (other === undefined || target === undefined) return false
    return sharesSecondSignal(other, target)
  })
}

/**
 * Favicon milik layanan domain parking, bukan milik operator.
 *
 * Nilai mmh3 ini diambil dari data nyata: `1wodyi.top`, `396club2.xyz`, dan `5e1x75i.xyz` semuanya
 * menampilkan "Ce site web est à vendre !" dengan ikon Sedo yang byte-nya identik. Membiarkannya berarti
 * setiap domain mati di daftar blokir akan tampak sebagai satu klaster.
 */
const parkingFavicons = new Set([
  "1071615550", // Sedo parking
  "-150573519", // halaman contoh TeePublic (dipakai ulang sebagai template parkir)
])

/**
 * Apakah dua domain berbagi sinyal kedua selain yang lemah.
 *
 * Hanya sinyal kuat yang dihitung. Sebelumnya NS pair dan IP bersama ikut dianggap mendukung, sehingga dua
 * domain Cloudflare dengan NS sama lolos sebagai klaster — persis yang dilarang Bagian 6.3: sinyal lemah harus
 * dikuatkan sinyal dari kelas lain, bukan oleh sinyal lemah lainnya. Diukur pada daftar blokir nyata, aturan
 * lama menggabungkan ratusan domain tanpa hubungan.
 */
function sharesSecondSignal(a: DomainSignals, b: DomainSignals) {
  const shared = (left: readonly string[] | undefined, right: readonly string[] | undefined) =>
    left !== undefined && right !== undefined && left.some((value) => right.includes(value))
  if (a.favicon !== undefined && a.favicon === b.favicon) return true
  if (shared(a.trackers, b.trackers)) return true
  if (a.certificate !== undefined && a.certificate === b.certificate) return true
  if (a.apk !== undefined && a.apk === b.apk) return true
  if (a.content !== undefined && a.content === b.content) return true
  if (a.namePattern !== undefined && a.namePattern === b.namePattern) return true
  return false
}

function isWeak(signal: SignalClass): signal is WeakSignal {
  return signal === "nameserver" || signal === "ip" || signal === "asn"
}

export type ClusterAssessment = {
  /** Kode klaster yang layak diklaim, dari yang paling tinggi. */
  readonly codes: readonly string[]
  /** Sinyal kuat yang benar-benar dipakai, untuk ditulis di dossier. */
  readonly strong: readonly SignalClass[]
  /** Sinyal lemah yang ikut, ditandai supaya dossier menyebutnya sebagai pendukung bukan dasar. */
  readonly weak: readonly SignalClass[]
  readonly domains: number
  /** Alasan klaster tidak sah, bila ada. */
  readonly problem?: string
}

/**
 * Terjemahkan klaster menjadi item_code yang benar-benar didukung buktinya.
 *
 * `KLASTER_SIG2` butuh ≥2 kelas independen dan `KLASTER_3` butuh ≥3 domain, jadi klaster dua domain yang
 * hanya berbagi favicon tidak boleh mengklaim keduanya. Ini yang membedakan klaim yang lolos audit dari
 * klaim yang dikoreksi.
 */
export function assess(clusters: readonly Cluster[]): ClusterAssessment[] {
  return clusters.map((entry) => {
    const counted = entry.classes.filter((signal) => countedSignals.has(signal))
    const strong = counted.filter((signal) => !isWeak(signal))
    const weak = counted.filter(isWeak)
    // Berapa domain yang SENDIRI berbagi ≥2 kelas sinyal. KLASTER_3 menuntut "≥3 domain dengan ≥2 kelas
    // sinyal", jadi menghitung kelas tingkat klaster saja tidak cukup: pada data nyata klaster 20 domain
    // `koko5000-*` hanya punya DUA domain yang berbagi pelacak, sisanya hanya berbagi pola nama. Memberi
    // KLASTER_3 di sana adalah klaim yang gugur saat audit.
    const perDomain = new Map<string, Set<SignalClass>>()
    for (const edge of entry.edges)
      if (countedSignals.has(edge.signal))
        for (const domain of [edge.a, edge.b])
          perDomain.set(domain, new Set([...(perDomain.get(domain) ?? []), edge.signal]))
    const multiClass = [...perDomain.values()].filter((set) => set.size >= 2).length
    const codes: string[] = []
    if (strong.length >= 1) codes.push("KLASTER_SIG1")
    if (strong.length >= 2) codes.push("KLASTER_SIG2")
    if (multiClass >= 3 && strong.length >= 2) codes.push("KLASTER_3")
    if (entry.domains.length >= 10) codes.push("KLASTER_10")
    const problem =
      strong.length === 0
        ? entry.classes.length > 0 && counted.length === 0
          ? "klaster hanya bersandar pada kemiripan konten, yang tidak termasuk sinyal klaster di Lampiran A.2"
          : "klaster hanya bersandar pada sinyal lemah (NS/IP/ASN), tidak sah menurut Bagian 6.3"
        : undefined
    return {
      codes: problem === undefined ? codes : [],
      strong,
      weak,
      domains: entry.domains.length,
      ...(problem === undefined ? {} : { problem }),
    }
  })
}

/**
 * Pola seri dari nama domain, misalnya `slot123-login`, `slot123-rtp`, `slot123-apk` menghasilkan pola
 * `slot123-*`. Ini sinyal klaster kelas "pola seri" di Lampiran A.2.
 *
 * Prefiks WAJIB memuat angka. Tanpa syarat itu, pola seperti `link-*` (435 domain), `main-*` (185), dan
 * `daftar-*` (100) terbentuk dari kata umum dan menggabungkan ratusan situs yang tidak berhubungan sama
 * sekali — klaim klaster yang jelas akan gugur saat audit, dan lebih buruk lagi terlihat seperti bukti
 * yang dikarang. Merek judol selalu membawa angka (`ultra88`, `koko5000`, `juragan999`, `toto188`),
 * sedangkan kata umum tidak.
 */
export function namePatternOf(domain: string) {
  const label = domain.split(".")[0] ?? ""
  const match = /^([a-z]{3,}[0-9]{2,})-/u.exec(label)
  return match?.[1] === undefined ? undefined : `${match[1]}-*`
}

/** Normalisasi nama domain ke eTLD+1 sederhana, supaya subdomain tidak dihitung sebagai temuan terpisah. */
export { registeredDomain } from "./domain.js"
