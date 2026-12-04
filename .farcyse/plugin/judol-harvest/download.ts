/**
 * Unduh daftar teks dengan batas ukuran.
 *
 * Daftar blokir publik bisa mencapai belasan megabita; tanpa batas, satu unduhan bisa menghabiskan memori
 * selama proses plugin hidup. Batas 32 MB cukup untuk daftar terbesar yang lazim dipakai.
 */
export async function download(url: string, limit = 32 * 1024 * 1024): Promise<string | undefined> {
  if (!URL.canParse(url)) return undefined
  const protocol = new URL(url).protocol
  if (protocol !== "https:" && protocol !== "http:") return undefined
  const response = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(60_000),
    headers: { "User-Agent": "farcyse-judol-blocklist/1.0", Accept: "text/plain,*/*;q=0.8" },
  }).catch(() => undefined)
  if (response === undefined || !response.ok || response.body === null) return undefined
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
