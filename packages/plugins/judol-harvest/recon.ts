/**
 * Recon dasar yang mendukung EVID_* dan ADS_*, semuanya dari permintaan publik.
 *
 * Yang diambil di sini sengaja dipisah dari `probe.ts`: `probe.ts` menilai apakah halaman itu situs judol,
 * sedangkan modul ini mengumpulkan bukti yang dipakai panitia untuk memverifikasi ulang — header, DNS, ASN,
 * registrar, favicon hash, ID pelacak, dan rantai redirect. Handbook Bagian 5.4 menyebut panitia mengambil
 * sendiri HTML mentah, header, IP/ASN, DNS, favicon, dan sertifikat, jadi yang perlu dikirim hanya yang
 * menjadi dasar klaim.
 */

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
  readonly title?: string
  readonly generator?: string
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
  { kind: "affiliate", pattern: /(?:[?&](?:ref|aff|clickid|affid|partner)=([\w-]{4,40}))/giu },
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

export async function fingerprint(target: string, options: { readonly timeoutMs?: number } = {}): Promise<Fingerprint | { error: string }> {
  const timeoutMs = options.timeoutMs ?? 15_000
  const response = await fetch(target, {
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "User-Agent": "Mozilla/5.0 (compatible; farcyse-judol-check/1.0)", Accept: "text/html,*/*;q=0.8" },
  }).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))))
  if (response instanceof Error) return { error: response.message }

  const html = await readCapped(response, 300_000)
  const server = response.headers.get("server") ?? undefined
  const poweredBy = response.headers.get("x-powered-by") ?? undefined
  const favicon = await faviconHashOf(response.url || target, html, timeoutMs)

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
  }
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
  if (response.body === null) return ""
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
      break
    }
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

/**
 * DNS dan ASN lewat DNS-over-HTTPS publik. Dipakai karena `fetch` tidak bisa query record, dan DoH tidak
 * memerlukan dependensi. Keduanya sumber terbuka yang disebut handbook Bagian 8 butir 2.
 */
export type DnsFacts = {
  readonly a: readonly string[]
  readonly ns: readonly string[]
  readonly mx: readonly string[]
  readonly cname?: string
}

export async function dnsFacts(domain: string, timeoutMs = 10_000): Promise<DnsFacts> {
  const query = async (type: string) => {
    const url = `https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=${type}`
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) }).catch(() => undefined)
    if (response === undefined || !response.ok) return []
    const payload: unknown = await response.json().catch(() => undefined)
    if (typeof payload !== "object" || payload === null) return []
    const answers = (payload as { Answer?: unknown }).Answer
    if (!Array.isArray(answers)) return []
    return answers.flatMap((answer) => {
      if (typeof answer !== "object" || answer === null) return []
      const data = (answer as { data?: unknown }).data
      return typeof data === "string" ? [data.replace(/\.$/u, "")] : []
    })
  }
  const [a, ns, mx, cname] = await Promise.all([query("A"), query("NS"), query("MX"), query("CNAME")])
  return { a, ns, mx, ...(cname[0] === undefined ? {} : { cname: cname[0] }) }
}

/**
 * ASN dan organisasi pemilik IP, lewat RDAP publik. Dipakai untuk EVID_ACTIVE ("header, IP, ASN").
 */
export async function asnFacts(ip: string, timeoutMs = 10_000) {
  const response = await fetch(`https://rdap.org/ip/${encodeURIComponent(ip)}`, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: "application/rdap+json" },
  }).catch(() => undefined)
  if (response === undefined || !response.ok) return undefined
  const payload: unknown = await response.json().catch(() => undefined)
  if (typeof payload !== "object" || payload === null) return undefined
  const record = payload as { handle?: unknown; name?: unknown; startAutnum?: unknown }
  const handle = typeof record.handle === "string" ? record.handle : undefined
  const name = typeof record.name === "string" ? record.name : undefined
  return handle === undefined && name === undefined ? undefined : { asn: handle, name }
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
 * Nama di SAN sertifikat, lewat crt.sh. Handbook Bagian 8 butir 4 menyebut SAN sertifikat sebagai sinyal
 * klaster, dan satu sertifikat yang memuat beberapa domain adalah bukti kuat bahwa operatornya sama: sertifikat
 * tidak bisa dipakai domain lain tanpa sengaja.
 *
 * crt.sh sering lambat dan kadang membalas 502. Kegagalan di sini bukan kegagalan tool: hasilnya kosong, dan
 * klaster tetap bisa dibentuk dari sinyal lain. Batas 20 detik dipilih karena query `%.domain` memaksa
 * pemindaian seluruh log transparansi.
 */
export async function certificateNames(domain: string, timeoutMs = 20_000) {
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
  // Wildcard dibuang: `*.slot123.xyz` tidak membuktikan apa pun tentang domain lain, dan menyamakan wildcard
  // dari penerbit berbeda akan menggabungkan klaster yang sebenarnya terpisah.
  return [...new Set(names.map((name) => name.trim().toLowerCase()).filter((name) => name.length > 0 && !name.startsWith("*.")))]
}

