/**
 * Recon dasar yang mendukung EVID_* dan ADS_*, semuanya dari permintaan publik.
 *
 * Yang diambil di sini sengaja dipisah dari `probe.ts`: `probe.ts` menilai apakah halaman itu situs judol,
 * sedangkan modul ini mengumpulkan bukti yang dipakai panitia untuk memverifikasi ulang — header, DNS, ASN,
 * registrar, favicon hash, ID pelacak, dan rantai redirect. Handbook Bagian 5.4 menyebut panitia mengambil
 * sendiri HTML mentah, header, IP/ASN, DNS, favicon, dan sertifikat, jadi yang perlu dikirim hanya yang
 * menjadi dasar klaim.
 */

import { Resolver } from "node:dns/promises"
import { connect } from "node:tls"
import { registeredDomain } from "./domain.js"

export type Fingerprint = {
  readonly url: string
  readonly finalUrl: string
  readonly status: number
  readonly server?: string
  readonly poweredBy?: string
  readonly cdn?: string
  readonly ip?: string
  readonly asn?: string
  readonly faviconHash?: string
  readonly trackers: readonly Tracker[]
  readonly redirects: readonly string[]
  /** Halaman lebih besar dari batas baca, jadi bagian akhir dokumen tidak diperiksa. */
  readonly truncated?: boolean
  readonly title?: string
  readonly generator?: string
  /**
   * Sinyal yang berasal dari template pihak ketiga yang dipakai ulang, bukan dipasang operator.
   *
   * Banyak situs judol menyalin mentah HTML sebuah toko online (TeePublic paling sering) lalu mengganti
   * judul dan teksnya. Halaman seperti itu membawa ID pelacak dan favicon milik pemilik template, sehingga
   * dua situs judol yang memakai template sama akan tampak "satu operator" padahal tidak ada hubungan apa
   * pun. Sinyal-sinyal ini harus dibuang sebelum klaster dihitung.
   */
  readonly borrowed?: readonly BorrowedSignal[]
}

/** Sinyal yang terdeteksi berasal dari template, beserta asal template itu. */
export type BorrowedSignal = {
  readonly kind: "tracker" | "favicon" | "asset"
  readonly value: string
  /** Domain pemilik template, misalnya teepublic.com. */
  readonly owner: string
  /**
   * Hanya untuk `kind: "asset"`: halaman pemilik template berhasil diambil dan diperiksa.
   *
   * Perbedaan ini menentukan boleh-tidaknya pelacak halaman dipakai. Kalau halaman pemilik terbaca dan ID
   * pelacak TIDAK ada di sana, ID itu terbukti bukan milik template — jadi milik operator dan harus
   * dipertahankan. Kalau halaman pemilik tidak terbaca (bonanza.com menjawab 403), kepemilikan ID tidak
   * terbukti sama sekali, sehingga ID tidak boleh dipakai sebagai sinyal.
   */
  readonly checked?: boolean
}

export type Tracker = {
  readonly kind: "ga" | "gtm" | "adsense" | "pixel" | "affiliate"
  readonly id: string
}

/**
 * Favicon hash mmh3, seperti yang dipakai Shodan. Banyak domain dengan hash sama biasanya satu operator, dan
 * ini sinyal klaster kelas "kuat" yang diterima handbook. Implementasi mmh3/x86-32 di bawah mengikuti
 * algoritma MurmurHash3 yang sama supaya hash-nya bisa dibandingkan dengan hasil Shodan/FOFA.
 */
export function mmh3(input: Uint8Array) {
  const c1 = 0xcc9e2d51
  const c2 = 0x1b873593
  let hash = 0
  const length = input.length
  const blocks = length >> 2
  for (let index = 0; index < blocks; index++) {
    let k =
      (input[index * 4] as number) |
      ((input[index * 4 + 1] as number) << 8) |
      ((input[index * 4 + 2] as number) << 16) |
      ((input[index * 4 + 3] as number) << 24)
    k = Math.imul(k, c1)
    k = (k << 15) | (k >>> 17)
    k = Math.imul(k, c2)
    hash ^= k
    hash = (hash << 13) | (hash >>> 19)
    hash = (Math.imul(hash, 5) + 0xe6546b64) | 0
  }
  let tail = 0
  const rest = length & 3
  if (rest >= 3) tail ^= (input[blocks * 4 + 2] as number) << 16
  if (rest >= 2) tail ^= (input[blocks * 4 + 1] as number) << 8
  if (rest >= 1) {
    tail ^= input[blocks * 4] as number
    tail = Math.imul(tail, c1)
    tail = (tail << 15) | (tail >>> 17)
    tail = Math.imul(tail, c2)
    hash ^= tail
  }
  hash ^= length
  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x85ebca6b)
  hash ^= hash >>> 13
  hash = Math.imul(hash, 0xc2b2ae35)
  hash ^= hash >>> 16
  return hash | 0
}

const trackerPatterns: readonly { readonly kind: Tracker["kind"]; readonly pattern: RegExp }[] = [
  { kind: "ga", pattern: /(?:G-[A-Z0-9]{8,12})/gu },
  { kind: "gtm", pattern: /(?:GTM-[A-Z0-9]{6,9})/gu },
  { kind: "adsense", pattern: /(?:ca-pub-[0-9]{10,20})/gu },
  { kind: "pixel", pattern: /(?:fbq\(\s*['"]init['"]\s*,\s*['"]?([0-9]{10,20}))/gu },
  // Hanya parameter afiliasi yang nilainya benar-benar ID, bukan kata biasa.
  //
  // Versi sebelumnya menerima nilai 4-40 karakter apa pun, sehingga `?ref=footer_blog` dari tautan internal
  // WordPress dan `?ref=` kosong ikut tercatat sebagai pelacak. Pada data nyata itu membuat dua blog WordPress
  // yang tidak berhubungan tampak berbagi lima "ID afiliasi" yang sama. Sekarang nilainya harus memuat angka
  // dan bukan kata yang jelas berasal dari nama bagian halaman.
  {
    kind: "affiliate",
    pattern: /(?:[?&](?:ref|aff|clickid|affid|partner)=)((?=[\w-]*\d)[\w-]{6,40})/giu,
  },
]

export function trackersIn(html: string): Tracker[] {
  const found = new Map<string, Tracker>()
  for (const entry of trackerPatterns)
    for (const match of html.matchAll(entry.pattern)) {
      const id = (match[1] ?? match[0]).trim()
      if (id.length === 0) continue
      found.set(`${entry.kind}:${id}`, { kind: entry.kind, id })
    }
  return [...found.values()]
}

/**
 * Batas baca HTML. Situs judol modern sering berupa satu halaman 2 MB dengan seluruh skrip analitik di bagian
 * akhir dokumen; batas 300 KB memotong halaman seperti itu sebelum ID pelacaknya muncul, sehingga pelacak
 * hilang tanpa jejak dan klaim ADS serta sinyal klaster ikut hilang. 8 MB cukup untuk hampir semua halaman, dan
 * `truncated` dilaporkan supaya pemotongan tidak pernah lagi diam-diam.
 */
const maxHtmlBytes = 8_000_000

export async function fingerprint(target: string, options: { readonly timeoutMs?: number } = {}): Promise<Fingerprint | { error: string }> {
  const timeoutMs = options.timeoutMs ?? 15_000
  const response = await fetch(target, {
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "User-Agent": "Mozilla/5.0 (compatible; farcyse-judol-check/1.0)", Accept: "text/html,*/*;q=0.8" },
  }).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))))
  if (response instanceof Error) return { error: response.message }

  const { text: html, truncated } = await readCapped(response, maxHtmlBytes)
  const server = response.headers.get("server") ?? undefined
  const poweredBy = response.headers.get("x-powered-by") ?? undefined
  const favicon = await faviconHashOf(response.url || target, html, timeoutMs)
  const borrowed = await borrowedSignalsIn(response.url || target, html, trackersIn(html), timeoutMs)

  return {
    url: target,
    finalUrl: response.url || target,
    status: response.status,
    ...(server === undefined ? {} : { server }),
    ...(poweredBy === undefined ? {} : { poweredBy }),
    ...(server === undefined ? {} : { cdn: cdnOf(server) }),
    ...(favicon === undefined ? {} : { faviconHash: favicon }),
    trackers: trackersIn(html),
    redirects: response.redirected ? [target, response.url] : [],
    ...(titleOf(html) === undefined ? {} : { title: titleOf(html) }),
    ...(generatorOf(html) === undefined ? {} : { generator: generatorOf(html) }),
    ...(borrowed.length === 0 ? {} : { borrowed }),
    // Halaman yang terpotong bisa kehilangan pelacak di bagian akhir dokumen. Dilaporkan supaya hasil kosong
    // tidak disalahartikan sebagai "situs ini tidak memasang pelacak".
    ...(truncated ? { truncated: true } : {}),
  }
}

/**
 * Host infrastruktur yang lazim dirujuk puluhan kali oleh halaman mana pun: CDN, font, analytics, dan
 * penyingkat tautan. Ini bukan pemilik template, dan pada data nyata `static.cloudflareinsights.com` (20
 * rujukan) serta `bit.ly` (362 rujukan) sempat dituduh sebagai template.
 */
const infraHosts = new Set([
  "cloudflareinsights.com",
  "cloudflare.com",
  "googletagmanager.com",
  "google-analytics.com",
  "googlesyndication.com",
  "google.com",
  "gstatic.com",
  "googleapis.com",
  "jsdelivr.net",
  "cdnjs.cloudflare.com",
  "unpkg.com",
  "bootstrapcdn.com",
  "fontawesome.com",
  "cloudfront.net",
  "amazonaws.com",
  "bit.ly",
  "tinyurl.com",
  "t.co",
  "gravatar.com",
  "imgur.com",
  "youtube.com",
  "facebook.net",
  "jquery.com",
  // CDN gambar dan media: rujukannya banyak, tetapi tidak pernah menjadi pemilik template.
  "pinimg.com",
  "fbcdn.net",
  "cdninstagram.com",
  "akamaihd.net",
  "cloudinary.com",
  "imgix.net",
])

/**
 * Situs judol sering menyalin mentah HTML toko online lalu mengganti judulnya. Halaman hasil salinan masih
 * membawa ID pelacak, favicon, dan aset milik pemilik template — pada `agb77.org`, ketiga ID pelacak yang
 * terlihat (GTM-KL7BC3L, GTM-MVDRFFD, UA-39467830-1) ternyata milik teepublic.com, dan 482 rujukan ke
 * teepublic ada di HTML-nya.
 *
 * Sinyal itu berbahaya untuk klaster: delapan situs judol yang memakai template yang sama akan tampak
 * "satu operator" padahal hanya template-nya yang sama. Karena itu asalnya dideteksi di sini dan sinyalnya
 * dibuang sebelum pengelompokan, bukan dibiarkan lolos lalu gugur saat audit.
 *
 * Dua hal yang membuat deteksi ini tidak menuduh sembarangan:
 *   1. Host infrastruktur (CDN, analytics, penyingkat) dan mirror merek sendiri tidak dianggap pemilik
 *      template. Tanpa saringan ini, `koko5000-ax.com` dianggap menyalin
 *      `akses-resmi-terbaru-koko5000.pages.dev` — mirror merek itu sendiri — lalu seluruh pelacak aslinya
 *      dibuang dan klaster sah hilang.
 *   2. ID pelacak tidak langsung dianggap pinjaman. Halaman pemilik template benar-benar diambil, dan hanya
 *      ID yang muncul di sana yang ditandai pinjaman. Sebelumnya semua pelacak dibuang begitu ada satu host
 *      pihak ketiga, sehingga operator yang memasang GTM sendiri ikut kehilangan buktinya.
 */
async function borrowedSignalsIn(pageUrl: string, html: string, trackers: readonly Tracker[], timeoutMs: number) {
  // Rujukan dihitung per host penuh, bukan per domain terdaftar. Ini penting untuk mirror merek yang
  // di-host di platform bersama: `akses-resmi-terbaru-koko5000.pages.dev` adalah mirror merek itu sendiri,
  // tetapi setelah dilipat ke domain terdaftar ia menjadi `pages.dev` dan nama mereknya hilang — sehingga
  // seluruh pelacak asli operator ikut dibuang. Subdomain tetap dilipat untuk host lain supaya
  // `static.teepublic.com` dan `assets.teepublic.com` dihitung sebagai satu pemilik template.
  const hosts = new Map<string, number>()
  for (const match of html.toLowerCase().matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/g)) {
    const full = (match[1] as string).replace(/^www\./u, "")
    hosts.set(full, (hosts.get(full) ?? 0) + 1)
  }
  const own = registeredDomain(new URL(pageUrl).hostname.replace(/^www\./u, ""))
  // Nama merek: `koko5000-ax.com` -> `koko5000`. Host lain yang memuat nama itu adalah mirror merek yang
  // sama, bukan pemilik template.
  const brand = (own.split(".")[0] ?? "").split("-")[0] ?? ""
  // Namespace XML/SVG muncul puluhan kali di setiap halaman yang memuat ikon inline. Itu bukan template,
  // dan pada uji pertama `w3.org` sempat dilaporkan sebagai pemilik template.
  const namespace = new Set(["w3.org", "purl.org", "schema.org", "xmlns.com", "ogp.me"])

  // Kumpulkan per domain terdaftar, dengan syarat setiap host penuh yang menyumbang lolos saringan.
  const byRegistered = new Map<string, number>()
  for (const [full, count] of hosts) {
    const registered = registeredDomain(full)
    const isOwn = registered === own
    const isBrandMirror = brand.length >= 4 && full.includes(brand)
    if (isOwn || isBrandMirror || namespace.has(registered) || infraHosts.has(registered)) continue
    byRegistered.set(registered, (byRegistered.get(registered) ?? 0) + count)
  }

  const templateHosts = [...byRegistered.entries()]
    .filter(([, count]) => count >= 20)
    .toSorted((a, b) => b[1] - a[1])

  // Lapisan ketiga: ID milik SITUS LAIN yang tersalin bersama bundel JavaScript-nya.
  //
  // Halaman judol menyalin HTML toko, dan toko-toko besar memilih properti GA4 lewat fungsi yang memetakan
  // domain ke ID. Fungsi itu ikut tersalin apa adanya, sehingga ID milik jaringan toko asal muncul di halaman
  // judol. ID seperti ini TIDAK ada di halaman pemilik template, jadi pemeriksaan template di bawah
  // meloloskannya — padahal jelas bukan milik operator judol.
  //
  // Contoh nyata di `koko5000-ax.com`:
  //   if (domain === "www.jewson.co.uk") { return "G-JJGBBN191Z"; }
  //
  // Pemeriksaan ini sengaja berjalan SEBELUM cabang "tidak ada host template", karena halaman seperti
  // koko5000 tidak punya host template besar (rujukan terbesarnya ke mirror merek sendiri) namun tetap
  // membawa bundel toko yang tersalin.
  const borrowedSelectors = [...propertySelectorOwners(html, own)].flatMap(([id, owner]) => {
    const tracker = trackers.find((entry) => entry.id === id)
    return tracker === undefined ? [] : [{ kind: "tracker" as const, value: `${tracker.kind}:${tracker.id}`, owner }]
  })
  if (templateHosts.length === 0) return borrowedSelectors

  // Buktikan pelacak mana yang benar-benar milik pemilik template, bukan menebak.
  //
  // Kalau halaman pemilik tidak bisa diambil (bonanza.com menjawab 403), kepemilikan pelacak TIDAK terbukti
  // dan tidak ada yang boleh ditandai. Sebelumnya semua pelacak dibiarkan lolos, sehingga empat domain yang
  // menyalin bonanza.com tampak berbagi tiga ID milik Bonanza dan mendapat sinyal klaster palsu. Lebih baik
  // kehilangan sinyal yang sah daripada mengklaim sinyal yang tidak bisa dipertahankan saat audit.
  const templateHost = templateHosts[0]![0]
  const ownerHtml = await ownerPageHtml(templateHost, timeoutMs)
  // `checked` menandai bahwa halaman pemilik benar-benar terbaca. Tanpa tanda ini, "tidak ada pelacak yang
  // ditandai" tidak bisa dibedakan dari "halaman pemilik tidak bisa diperiksa", dan dua keadaan itu
  // membutuhkan perlakuan yang berlawanan.
  const assetSignals: BorrowedSignal[] = [
    ...borrowedSelectors,
    ...templateHosts.map(([host, count]) => ({
      kind: "asset" as const,
      value: `${count} rujukan ke ${host}`,
      owner: host,
      checked: host === templateHost && ownerHtml !== undefined,
    })),
  ]
  if (ownerHtml === undefined) return assetSignals
  for (const tracker of trackers)
    if (ownerHtml.includes(tracker.id))
      assetSignals.push({ kind: "tracker", value: `${tracker.kind}:${tracker.id}`, owner: templateHost })

  // Tambahkan sisa ID pemilih properti yang belum tercatat lewat pemeriksaan template.
  for (const entry of borrowedSelectors)
    if (!assetSignals.some((existing) => existing.kind === "tracker" && existing.value === entry.value))
      assetSignals.push(entry)

  return assetSignals
}

/**
 * ID pelacak yang dipilih lewat perbandingan domain situs lain.
 *
 * Menangkap pola pemilih properti yang lazim di bundel analytics toko besar:
 *
 *   if (domain === "www.jewson.co.uk") { return "G-JJGBBN191Z"; }
 *
 * Hanya host yang BUKAN milik halaman ini yang dipakai, supaya operator yang memilih ID-nya sendiri
 * berdasarkan domainnya sendiri tidak ikut tertuduh.
 */
function propertySelectorOwners(html: string, own: string) {
  const found = new Map<string, string>()
  const pattern = /if\s*\(\s*domain\s*===?\s*["']([^"']+)["']\s*\)\s*\{?\s*return\s*["'](G-[A-Z0-9]+)["']/gu
  for (const match of html.matchAll(pattern)) {
    const host = (match[1] as string).replace(/^www\./u, "")
    if (registeredDomain(host) === own) continue
    found.set(match[2] as string, host)
  }
  return found
}

/**
 * Apakah pelacak halaman ini TIDAK boleh dipakai sebagai sinyal karena kepemilikannya tidak terbukti.
 *
 * Tiga keadaan, dan hanya satu yang membuang pelacak:
 *   1. Tanpa tuduhan template: pelacak dipakai apa adanya.
 *   2. Halaman pemilik template terbaca, dan ID pelacak TIDAK ada di sana: ID itu terbukti bukan milik
 *      template, jadi milik operator. Pelacak DIPERTAHANKAN — ini justru bukti terkuat, karena ID yang sama
 *      muncul di dua template berbeda tanpa ada di halaman pemiliknya (`G-404GXE7LR3`).
 *   3. Halaman pemilik template tidak terbaca (bonanza.com menjawab 403): kepemilikan ID tidak terbukti sama
 *      sekali, sehingga pelacak dibuang. Tanpa ini, empat domain yang menyalin bonanza.com tampak berbagi tiga
 *      ID milik Bonanza dan mendapat sinyal klaster palsu.
 */
export function templateUnverified(borrowed: readonly BorrowedSignal[] | undefined) {
  if (borrowed === undefined) return false
  const checked = borrowed.some((entry) => entry.kind === "asset" && entry.checked === true)
  const hasAsset = borrowed.some((entry) => entry.kind === "asset")
  return hasAsset && !checked
}

/** Halaman beranda pemilik template, di-cache supaya satu klaster tidak mengambil host yang sama berulang. */
const ownerPages = new Map<string, string | undefined>()

async function ownerPageHtml(host: string, timeoutMs: number) {
  if (ownerPages.has(host)) return ownerPages.get(host)
  const html = await fetch(`https://${host}/`, {
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "User-Agent": "Mozilla/5.0 (compatible; farcyse-judol-check/1.0)" },
  })
    .then((response) => (response.ok ? readCapped(response, maxHtmlBytes).then((result) => result.text) : undefined))
    .catch(() => undefined)
  ownerPages.set(host, html)
  return html
}

function cdnOf(server: string) {
  const value = server.toLowerCase()
  if (value.includes("cloudflare")) return "Cloudflare"
  if (value.includes("akamai")) return "Akamai"
  if (value.includes("cloudfront")) return "CloudFront"
  if (value.includes("sucuri")) return "Sucuri"
  if (value.includes("imperva") || value.includes("incapsula")) return "Imperva"
  if (value.includes("fastly")) return "Fastly"
  return undefined
}

function titleOf(html: string) {
  return /<title[^>]*>([^<]{0,200})/iu.exec(html)?.[1]?.trim()
}

function generatorOf(html: string) {
  return /<meta[^>]+name=["']generator["'][^>]+content=["']([^"']{1,80})["']/iu.exec(html)?.[1]?.trim()
}

/**
 * Hash favicon. Kalau halaman menyebut ikonnya sendiri, ambil dari situ; kalau tidak, coba `/favicon.ico`.
 * Gagal mengambil ikon bukan kegagalan: hasilnya hanya `undefined`, dan klaster tetap bisa dibentuk dari
 * sinyal lain.
 */
async function faviconHashOf(pageUrl: string, html: string, timeoutMs: number) {
  const declared =
    /<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]+href=["']([^"']+)["']/iu.exec(html)?.[1] ??
    /<link[^>]+href=["']([^"']+)["'][^>]+rel=["'][^"']*icon[^"']*["']/iu.exec(html)?.[1]
  const candidates = [
    ...(declared === undefined ? [] : [new URL(declared, pageUrl).toString()]),
    new URL("/favicon.ico", pageUrl).toString(),
  ]
  for (const candidate of [...new Set(candidates)]) {
    const response = await fetch(candidate, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; farcyse-judol-check/1.0)" },
    }).catch(() => undefined)
    if (response === undefined || !response.ok) continue
    const bytes = new Uint8Array(await response.arrayBuffer().catch(() => new ArrayBuffer(0)))
    if (bytes.byteLength === 0) continue
    // Shodan menghitung mmh3 atas base64 ikon dengan newline di akhir, bukan byte mentah. Memakai bentuk yang
    // sama membuat hash bisa dibandingkan langsung dengan hasil Shodan.
    return String(mmh3(new TextEncoder().encode(`${Buffer.from(bytes).toString("base64")}\n`)))
  }
  return undefined
}

async function readCapped(response: Response, limit: number) {
  if (response.body === null) return { text: "", truncated: false }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value === undefined) continue
    chunks.push(Buffer.from(value))
    total += value.byteLength
    if (total >= limit) {
      await reader.cancel().catch(() => {})
      return { text: new TextDecoder().decode(Buffer.concat(chunks)), truncated: true }
    }
  }
  return { text: new TextDecoder().decode(Buffer.concat(chunks)), truncated: false }
}

/**
 * DNS lewat resolver sistem, bukan DNS-over-HTTPS.
 *
 * Versi pertama memakai dns.google dan cloudflare-dns.com. Diuji dari sandbox lomba, kedua host itu tidak bisa
 * di-resolve sama sekali (`getaddrinfo ENOTFOUND`), sehingga setiap pemeriksaan mengembalikan A/NS/MX kosong dan
 * EVID_ACTIVE kehilangan IP, ASN, dan nameserver tanpa satu pun pesan kesalahan. Resolver sistem sendiri bekerja
 * (`example.com` ter-resolve), jadi modul `dns` Node dipakai langsung: tanpa dependensi, tanpa layanan pihak
 * ketiga yang bisa mati.
 *
 * AAAA ikut diambil karena banyak situs judol duduk di belakang Cloudflare dan hanya punya alamat IPv6 di
 * sebagian jaringan. Tanpa AAAA, domain seperti itu tampak tidak punya IP sama sekali.
 */
export type DnsFacts = {
  readonly a: readonly string[]
  readonly aaaa: readonly string[]
  readonly ns: readonly string[]
  readonly mx: readonly string[]
  readonly cname?: string
}

export async function dnsFacts(domain: string, timeoutMs = 10_000): Promise<DnsFacts> {
  const resolver = new Resolver({ timeout: Math.min(timeoutMs, 8_000), tries: 2 })
  const ask = <T>(run: () => Promise<T[]>) => run().catch(() => [] as T[])
  const [a, aaaa, ns, mx, cname] = await Promise.all([
    ask(() => resolver.resolve4(domain)),
    ask(() => resolver.resolve6(domain)),
    ask(() => resolver.resolveNs(domain)),
    ask(() => resolver.resolveMx(domain)),
    ask(() => resolver.resolveCname(domain)),
  ])
  return {
    a,
    aaaa,
    ns,
    mx: mx.map((entry) => entry.exchange.replace(/\.$/u, "")),
    ...(cname[0] === undefined ? {} : { cname: cname[0] }),
  }
}

/**
 * ASN dan nama pemilik IP lewat Team Cymru (TXT DNS), bukan RDAP.
 *
 * RDAP dipakai versi pertama dan hasilnya menyesatkan: untuk IPv6 ia mengembalikan handle jaringan seperti
 * `NET6-2606-4700-1`, dan untuk IPv4 sebuah rentang seperti `188.114.96.0 - 188.114.99.255` — bukan nomor AS.
 * Menampilkan itu sebagai "ASN" di dossier adalah klaim yang salah. Cymru menjawab nomor AS sungguhan beserta
 * nama pemiliknya lewat DNS biasa, dan `AS13335` adalah bentuk yang dipakai handbook serta bisa dicek panitia.
 */
export async function asnFacts(ip: string, timeoutMs = 8_000) {
  const resolver = new Resolver({ timeout: Math.min(timeoutMs, 8_000), tries: 2 })
  const query = ip.includes(":") ? `${ipv6Nibbles(ip)}.origin6.asn.cymru.com` : `${ipv4Reversed(ip)}.origin.asn.cymru.com`
  const answer = await resolver
    .resolveTxt(query)
    .then((records) => records[0]?.join("") ?? "")
    .catch(() => "")
  // Bentuk jawaban: "13335 | 188.114.96.0/24 | US | ripencc | 2012-09-07"
  const asn = /^(\d{1,10})\s*\|/u.exec(answer)?.[1]
  if (asn === undefined) return undefined
  const owner = await resolver
    .resolveTxt(`AS${asn}.asn.cymru.com`)
    .then((records) => records[0]?.join("").split("|")[4]?.trim())
    .catch(() => undefined)
  return { asn: `AS${asn}`, ...(owner === undefined || owner.length === 0 ? {} : { name: owner }) }
}

function ipv4Reversed(ip: string) {
  return ip.split(".").reverse().join(".")
}

/** IPv6 diperluas ke delapan grup 4 digit lalu dibalik per nibble, sesuai format yang diminta Cymru. */
function ipv6Nibbles(ip: string) {
  const [head, tail = ""] = ip.split("::")
  const left = head.split(":").filter((group) => group.length > 0)
  const right = tail.split(":").filter((group) => group.length > 0)
  const groups = [...left, ...Array.from({ length: 8 - left.length - right.length }, () => "0"), ...right]
  return [...groups.map((group) => group.padStart(4, "0")).join("")].reverse().join(".")
}

/**
 * Registrar dari RDAP domain. Handbook menyebut registrar punya kewenangan suspend, jadi nama dan abuse
 * contact-nya berguna untuk ACT_TICKET dan dossier.
 */
export async function registrarOf(domain: string, timeoutMs = 10_000) {
  const response = await fetch(`https://rdap.org/domain/${encodeURIComponent(domain)}`, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: "application/rdap+json" },
  }).catch(() => undefined)
  if (response === undefined || !response.ok) return undefined
  const payload: unknown = await response.json().catch(() => undefined)
  if (typeof payload !== "object" || payload === null) return undefined
  const record = payload as { entities?: unknown; events?: unknown }
  const entities = Array.isArray(record.entities) ? record.entities : []
  const registrar = entities.flatMap((entity) => {
    if (typeof entity !== "object" || entity === null) return []
    const typed = entity as { roles?: unknown; vcardArray?: unknown }
    if (!Array.isArray(typed.roles) || !typed.roles.includes("registrar")) return []
    return [vcardName(typed.vcardArray)].filter((value): value is string => value !== undefined)
  })[0]
  const created = Array.isArray(record.events)
    ? record.events.flatMap((event) => {
        if (typeof event !== "object" || event === null) return []
        const typed = event as { eventAction?: unknown; eventDate?: unknown }
        return typed.eventAction === "registration" && typeof typed.eventDate === "string" ? [typed.eventDate] : []
      })[0]
    : undefined
  return registrar === undefined && created === undefined ? undefined : { registrar, created }
}

function vcardName(vcard: unknown) {
  if (!Array.isArray(vcard) || vcard.length < 2 || !Array.isArray(vcard[1])) return undefined
  const entries = vcard[1] as unknown[]
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry[0] !== "fn") continue
    const value = entry[3]
    if (typeof value === "string" && value.trim().length > 0) return value.trim()
  }
  return undefined
}

/**
 * Identitas sertifikat TLS yang benar-benar disajikan situs.
 *
 * Handbook Bagian 8 butir 4 menyebut sertifikat sebagai sinyal klaster. Versi pertama mengambil daftar nama dari
 * crt.sh, dan itu keliru dalam dua hal:
 *
 * 1. Nilainya adalah nama di bawah domain itu sendiri (`*.slot123.xyz`, `slot123.xyz`). Dua domain berbeda tidak
 *    mungkin berbagi nilai seperti itu, sehingga sinyal `certificate` tidak pernah bisa menyatukan apa pun.
 * 2. crt.sh diuji dari sandbox: untuk `daftarvoctoto.com` ia mengembalikan `[]`, dan untuk `example.com` ia
 *    timeout. Sinyal klaster tidak boleh bergantung pada layanan yang tidak menjawab.
 *
 * Yang dipakai sekarang adalah sidik jari sertifikat (SHA-256 dari DER) ditambah penerbitnya, dibaca langsung
 * dari koneksi TLS. Dua domain yang menyajikan sertifikat yang sama hampir pasti satu operator, dan panitia bisa
 * memeriksanya sendiri dengan `openssl s_client`. Nama SAN tetap dikembalikan untuk dossier, tetapi tidak dipakai
 * sebagai nilai klaster karena isinya hampir selalu domain itu sendiri.
 *
 * crt.sh tetap dicoba sebagai cadangan bila koneksi TLS gagal, karena daftar sertifikat lama bisa memuat domain
 * lain milik operator yang sama.
 */
export type CertificateFacts = {
  /** SHA-256 sidik jari sertifikat; dipakai sebagai nilai sinyal klaster. */
  readonly fingerprint?: string
  readonly issuer?: string
  /** Nama di SAN, untuk dossier. Tidak dipakai sebagai nilai klaster. */
  readonly names: readonly string[]
  readonly source: "tls" | "crt.sh" | "none"
}

export async function certificateFacts(domain: string, timeoutMs = 15_000): Promise<CertificateFacts> {
  const presented = await presentedCertificate(domain, timeoutMs)
  if (presented !== undefined) return presented
  return { names: await namesFromCrtSh(domain, timeoutMs), source: "none" }
}

function presentedCertificate(hostname: string, timeoutMs: number) {
  return new Promise<CertificateFacts | undefined>((resolve) => {
    const socket = connect({ host: hostname, port: 443, servername: hostname, timeout: timeoutMs }, () => {
      const certificate = socket.getPeerCertificate()
      socket.end()
      const san: string = certificate.subjectaltname ?? ""
      // Wildcard dibuang dari daftar nama: `*.slot123.xyz` tidak membuktikan apa pun tentang domain lain.
      const names = san
        .split(",")
        .map((part: string) => part.trim())
        .filter((part: string) => part.startsWith("DNS:"))
        .map((part: string) => part.slice(4).toLowerCase())
        .filter((name: string) => !name.startsWith("*."))
      resolve({
        ...(certificate.fingerprint256 === undefined ? {} : { fingerprint: certificate.fingerprint256 }),
        ...(certificate.issuer?.O === undefined ? {} : { issuer: certificate.issuer.O }),
        names,
        source: "tls",
      })
    })
    socket.on("error", () => resolve(undefined))
    socket.on("timeout", () => {
      socket.destroy()
      resolve(undefined)
    })
  })
}

async function namesFromCrtSh(domain: string, timeoutMs: number) {
  const url = `https://crt.sh/?q=${encodeURIComponent(`%.${domain}`)}&output=json&exclude=expired`
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) }).catch(() => undefined)
  if (response === undefined || !response.ok) return []
  const payload: unknown = await response.json().catch(() => undefined)
  if (!Array.isArray(payload)) return []
  const names = payload.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return []
    const value = (entry as { name_value?: unknown }).name_value
    return typeof value === "string" ? value.split("\n") : []
  })
  return [...new Set(names.map((name) => name.trim().toLowerCase()).filter((name) => name.length > 0 && !name.startsWith("*.")))]
}

