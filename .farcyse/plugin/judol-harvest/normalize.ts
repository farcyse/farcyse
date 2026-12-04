// Aturan bentuk catat panitia Hackathon Berantas Web Ilegal (imphnen.dev/hackaton-anti-judol).
// Yang dibuang saat dicatat: skema http/https, awalan www., huruf besar di nama domain,
// query setelah ?, fragmen setelah #, dan garis miring di akhir.
// Path TETAP dihitung dan peka huruf besar-kecil.
export const maxLength = 300

const schemePattern = /^[a-z][a-z0-9+.-]*:\/\//iu
const httpPattern = /^https?:\/\//iu
const ipv4Pattern = /^\d{1,3}(?:\.\d{1,3}){3}$/u

export type Inspection = {
  readonly key?: string
  /** Menghalangi submit: entri dengan masalah ini hampir pasti ditolak panitia. */
  readonly problems: readonly string[]
  /** Tidak menghalangi, tetapi sebaiknya dirapikan sebelum submit. */
  readonly warnings: readonly string[]
}

export function canonicalKey(input: string): string | undefined {
  const parsed = parse(input)
  if (!parsed) return undefined
  const host = parsed.hostname.toLowerCase().replace(/^www\./u, "")
  const route = parsed.pathname.replace(/\/+$/u, "")
  return route ? `${host}${route}` : host
}

/** Bentuk URL yang dikirim ke form panitia: selalu berskema, tanpa query dan fragmen. */
export function submissionUrl(input: string): string | undefined {
  const key = canonicalKey(input)
  return key === undefined ? undefined : `https://${key}`
}

export function inspectUrl(input: string): Inspection {
  const trimmed = input.trim()
  if (trimmed.length === 0) return { problems: ["kosong"], warnings: [] }
  const problems: string[] = []
  const warnings: string[] = []
  if (trimmed.length > maxLength) problems.push(`lebih dari ${maxLength} karakter (${trimmed.length})`)
  // Panitia menerima "satu link atau domain", jadi domain tanpa skema tetap sah.
  if (!httpPattern.test(trimmed) && schemePattern.test(trimmed)) problems.push("skema harus http atau https")
  if (!schemePattern.test(trimmed)) warnings.push("tanpa skema; akan dicatat sebagai https://")
  const parsed = parse(trimmed)
  if (!parsed) return { problems: [...problems, "bukan URL yang bisa diurai"], warnings }
  if (parsed.port.length > 0) problems.push("tidak boleh memakai port")
  if (parsed.username.length > 0 || parsed.password.length > 0) problems.push("tidak boleh memuat user/password")
  const host = parsed.hostname.toLowerCase()
  if (host === "localhost" || host.endsWith(".localhost") || host.startsWith("[") || ipv4Pattern.test(host))
    problems.push("bukan alamat IP atau localhost")
  if (!isDomain(host)) problems.push("bukan nama domain yang sah (butuh titik dan TLD)")
  if (parsed.search.length > 0) warnings.push("query dibuang saat dicatat")
  if (parsed.hash.length > 0) warnings.push("fragmen dibuang saat dicatat")
  const key = canonicalKey(trimmed)
  if (key === undefined) problems.push("domain tidak terbaca")
  return { key, problems, warnings }
}

function parse(input: string) {
  const withScheme = schemePattern.test(input) ? input : `https://${input}`
  if (!URL.canParse(withScheme)) return undefined
  const parsed = new URL(withScheme)
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : undefined
}

// Panitia menilai link yang bisa dibuka. Host tanpa titik (misalnya "baris-rusak" dari CSV salah kolom)
// bukan domain dan hampir pasti ditolak, jadi lebih baik ditolak di sini daripada menghabiskan kuota submit.
function isDomain(host: string) {
  const labels = host.split(".")
  if (labels.length < 2) return false
  const tld = labels.at(-1) ?? ""
  return /^[a-z]{2,}$/u.test(tld) && labels.every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(label))
}
