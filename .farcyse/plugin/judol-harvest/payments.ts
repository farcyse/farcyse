/**
 * Ekstraksi instrumen pembayaran dari halaman deposit yang terpampang publik.
 *
 * Semua item PAY_* bernilai 4 poin, jadi ini salah satu sumber poin terbesar per usaha. Handbook Bagian 12
 * menegaskan nomor rekening dan nama pemilik boleh dicantumkan karena memang dipublikasikan situs itu
 * sendiri — bukan pengambilan data pribadi. Yang tidak boleh: NIK, nomor HP pengguna, dan kredensial bocor.
 *
 * Modul ini hanya membaca teks yang sudah ada di halaman. Tidak login, tidak membuka panel, tidak menebak.
 * Nomor yang tidak lolos pemeriksaan format dibuang, karena klaim PAY_* yang salah akan dikoreksi panitia.
 */

export type BankAccount = {
  readonly bank: string
  readonly number: string
  readonly holder?: string
}

export type EWallet = {
  readonly provider: string
  readonly number: string
  readonly holder?: string
}

export type Qris = {
  readonly nmid?: string
  readonly merchant?: string
}

export type VirtualAccount = {
  readonly prefix: string
  /** Gateway yang biasa memakai prefix ini, bila dikenali. Klaim tetap ditandai SEMI di handbook. */
  readonly gateway?: string
  readonly number?: string
}

export type PaymentMap = {
  readonly banks: readonly BankAccount[]
  readonly ewallets: readonly EWallet[]
  readonly qris: readonly Qris[]
  readonly virtualAccounts: readonly VirtualAccount[]
  readonly minimum?: string
  readonly hours?: string
}

const bankNames: readonly { readonly code: string; readonly pattern: RegExp }[] = [
  { code: "BCA", pattern: /(?<![\p{L}])BCA(?![\p{L}])/iu },
  { code: "BRI", pattern: /(?<![\p{L}])BRI(?![\p{L}])/iu },
  { code: "BNI", pattern: /(?<![\p{L}])BNI(?![\p{L}])/iu },
  { code: "Mandiri", pattern: /mandiri/iu },
  { code: "BSI", pattern: /(?<![\p{L}])BSI(?![\p{L}])|bank syariah indonesia/iu },
  { code: "CIMB", pattern: /cimb/iu },
  { code: "Permata", pattern: /permata/iu },
  { code: "Danamon", pattern: /danamon/iu },
  { code: "BTN", pattern: /(?<![\p{L}])BTN(?![\p{L}])/iu },
  { code: "OCBC", pattern: /ocbc/iu },
  { code: "Panin", pattern: /panin/iu },
  { code: "Maybank", pattern: /maybank/iu },
  { code: "SeaBank", pattern: /seabank/iu },
  { code: "Jago", pattern: /(?<![\p{L}])jago(?![\p{L}])/iu },
]

const ewalletNames: readonly { readonly code: string; readonly pattern: RegExp }[] = [
  { code: "DANA", pattern: /(?<![\p{L}])dana(?![\p{L}])/iu },
  { code: "OVO", pattern: /(?<![\p{L}])ovo(?![\p{L}])/iu },
  { code: "GoPay", pattern: /gopay/iu },
  { code: "ShopeePay", pattern: /shopeepay/iu },
  { code: "LinkAja", pattern: /linkaja/iu },
  { code: "QRIS", pattern: /(?<![\p{L}])qris(?![\p{L}])/iu },
]

/**
 * Prefix virtual account yang umum di Indonesia. Dipakai untuk PAY_VA, yang di handbook berkelas AUTO karena
 * prefix-nya bisa dicocokkan mesin. Pemetaan gateway di sini adalah pengetahuan umum industri, bukan hasil
 * pemeriksaan, jadi dossier menandainya sebagai indikasi.
 */
const vaPrefixes: readonly { readonly prefix: string; readonly gateway: string }[] = [
  { prefix: "3901", gateway: "BCA VA (biasanya via aggregator)" },
  { prefix: "8808", gateway: "Mandiri VA" },
  { prefix: "8888", gateway: "BNI VA" },
  { prefix: "7777", gateway: "BRI VA" },
  { prefix: "9001", gateway: "CIMB VA" },
  { prefix: "7001", gateway: "Permata VA" },
  { prefix: "4097", gateway: "Maybank VA" },
  { prefix: "8577", gateway: "Danamon VA" },
  { prefix: "1270", gateway: "Xendit" },
  { prefix: "8950", gateway: "Midtrans" },
  { prefix: "8960", gateway: "Nicepay" },
  { prefix: "9901", gateway: "DOKU" },
]

/**
 * Ambil nomor rekening yang bentuknya masuk akal.
 *
 * Nomor rekening Indonesia 8-20 digit. Nomor HP 10-13 digit dan sering ditulis dengan tanda hubung, jadi
 * bentuk bertanda hubung hanya diterima untuk e-wallet, bukan rekening bank. Tanpa pembedaan ini, nomor HP
 * pelanggan yang lewat di halaman akan salah diklaim sebagai rekening.
 */
export function extractPayments(html: string): PaymentMap {
  const text = visibleText(html)
  return {
    banks: extractBanks(text),
    ewallets: extractEwallets(text),
    qris: extractQris(html, text),
    virtualAccounts: extractVirtualAccounts(text),
    ...optional("minimum", minimumOf(text)),
    ...optional("hours", hoursOf(text)),
  }
}

function optional<K extends string, V>(key: K, value: V | undefined) {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>)
}

/** Teks yang terlihat saja: buang script, style, dan tag, supaya kode JS tidak terbaca sebagai nomor. */
function visibleText(html: string) {
  return html
    .replaceAll(/<script[\s\S]*?<\/script>/giu, " ")
    .replaceAll(/<style[\s\S]*?<\/style>/giu, " ")
    .replaceAll(/<[^>]+>/gu, "\n")
    .replaceAll(/&nbsp;|&amp;/giu, " ")
    .replaceAll(/[ \t]+/gu, " ")
    .replaceAll(/\n{2,}/gu, "\n")
    .trim()
}

/**
 * Cari rekening bank. Pencocokan dilakukan PER BARIS, bukan pada jendela gabungan beberapa baris.
 *
 * Alasannya ditemukan saat menguji halaman deposit nyata: dengan jendela tiga baris, nomor milik baris
 * berikutnya ikut terbaca sebagai nomor bank sebelumnya, sehingga satu rekening BRI muncul sebagai rekening BCA.
 * Klaim PAY_BANK yang salah seperti itu persis yang dikoreksi panitia.
 *
 * Syarat tambahan: baris nama bank harus memuat nomor, atau baris berikutnya harus memuat nomor TANPA prosa.
 * Tanpa syarat ini, paragraf promosi ("Total jackpot 999999999 rupiah") di halaman yang sama dengan tombol
 * berkelas `btn` menghasilkan rekening BRI palsu — persis kesalahan yang muncul saat diuji pada HTML nyata.
 */
function extractBanks(text: string): BankAccount[] {
  const lines = text.split("\n").map((line) => line.trim())
  const found = new Map<string, BankAccount>()
  for (const [index, line] of lines.entries()) {
    const bank = bankNames.find((entry) => entry.pattern.test(line))
    if (bank === undefined) continue
    const number = firstAccountNumber(line) ?? numberOnFollowingLine(lines, index)
    if (number === undefined) continue
    const holder = holderOf([line, lines[index + 1] ?? "", lines[index + 2] ?? ""].join("\n"), number)
    const key = `${bank.code}:${number}`
    if (found.has(key)) continue
    found.set(key, { bank: bank.code, number, ...(holder === undefined ? {} : { holder }) })
  }
  return [...found.values()]
}

/**
 * Nomor rekening di baris setelah nama bank, dipakai hanya bila baris nama bank sendiri tidak memuat nomor.
 * Pencarian berhenti di baris yang menyebut bank atau e-wallet lain: nomor di sana milik metode berikutnya.
 * Baris sumber juga harus pendek dan tanpa prosa, supaya kalimat promosi tidak terbaca sebagai rekening.
 */
function numberOnFollowingLine(lines: readonly string[], index: number) {
  for (const line of lines.slice(index + 1, index + 3)) {
    if (line.length === 0) continue
    if (bankNames.some((entry) => entry.pattern.test(line)) || ewalletNames.some((entry) => entry.pattern.test(line)))
      return undefined
    if (!looksLikeAccountRow(line)) return undefined
    const number = firstAccountNumber(line)
    if (number !== undefined) return number
  }
  return undefined
}

/**
 * Apakah satu baris benar-benar baris rekening, bukan kalimat promosi.
 *
 * Caranya: buang nomor, label yang lazim ("No", "Rek", "a/n", nama bank), dan tanda baca. Kalau masih ada kata
 * bermakna tersisa, baris itu prosa, bukan rekening. Aturan ini menggantikan batas jumlah kata, yang masih
 * meloloskan "Total jackpot 999999999 rupiah" dan menghasilkan rekening BRI palsu pada HTML uji.
 */
function looksLikeAccountRow(line: string) {
  const words = line
    .replaceAll(/[0-9]/gu, " ")
    .replaceAll(/[^\p{L}\s/]/gu, " ")
    .split(/\s+/u)
    .filter((word) => word.length > 0)
  return words.every((word) => labelWords.has(word.toLowerCase()))
}

/** Label yang lazim mendampingi nomor rekening. Selain ini, baris dianggap prosa. */
const labelWords = new Set([
  "no",
  "nomor",
  "nomer",
  "rek",
  "rekening",
  "account",
  "acc",
  "a",
  "n",
  "an",
  "atas",
  "nama",
  "bank",
  "va",
  "virtual",
  "deposit",
  "kode",
  "id",
  "qris",
  "nmid",
  "bca",
  "bri",
  "bni",
  "mandiri",
  "bsi",
  "cimb",
  "permata",
  "danamon",
  "btn",
  "ocbc",
  "panin",
  "maybank",
  "seabank",
  "jago",
  "dana",
  "ovo",
  "gopay",
  "shopeepay",
  "linkaja",
])

function extractEwallets(text: string): EWallet[] {
  const lines = text.split("\n").map((line) => line.trim())
  const found = new Map<string, EWallet>()
  for (const [index, line] of lines.entries()) {
    const provider = ewalletNames.find((entry) => entry.pattern.test(line))
    if (provider === undefined || provider.code === "QRIS") continue
    const number =
      firstPhoneNumber(line) ??
      lines
        .slice(index + 1, index + 3)
        .filter((next) => next.length > 0 && !bankNames.some((entry) => entry.pattern.test(next)))
        .map(firstPhoneNumber)
        .find((value) => value !== undefined)
    if (number === undefined) continue
    const holder = holderOf([line, lines[index + 1] ?? "", lines[index + 2] ?? ""].join("\n"), number)
    const key = `${provider.code}:${number}`
    if (found.has(key)) continue
    found.set(key, { provider: provider.code, number, ...(holder === undefined ? {} : { holder }) })
  }
  return [...found.values()]
}

/**
 * QRIS dikenali dari NMID, yang formatnya `ID` + 10-16 digit. NMID adalah nomor identitas merchant, jadi
 * lebih kuat daripada sekadar gambar QR. Gambar QR sendiri tidak bisa dibaca tanpa dekode, jadi tidak diklaim.
 *
 * Nama merchant hanya diambil bila tertulis eksplisit sebagai "Merchant: ..." atau "a/n ...". Menebak dari
 * teks di sekitar NMID menghasilkan label seperti "QRIS NMID" yang bukan nama siapa pun.
 */
function extractQris(html: string, text: string): Qris[] {
  const found = new Map<string, Qris>()
  for (const match of `${text}\n${html}`.matchAll(/(?<![\p{L}\p{N}])(ID[0-9]{10,16})(?![\p{L}\p{N}])/gu)) {
    const nmid = match[1] as string
    const merchant = merchantOf(text, nmid)
    found.set(nmid, { nmid, ...(merchant === undefined ? {} : { merchant }) })
  }
  // Halaman yang hanya menyebut QRIS tanpa NMID tetap layak dicatat, tetapi tanpa nomor ia tidak bisa
  // diverifikasi, jadi tidak dikembalikan sebagai klaim.
  return [...found.values()]
}

/**
 * Virtual account dikenali dari prefix 4 digit yang dipakai gateway Indonesia.
 *
 * Bentuk yang diterima: 16 digit, boleh dikelompokkan dengan spasi atau tanda hubung. Panjangnya dipatok 16
 * karena VA Indonesia selalu 16 digit; tanpa patokan itu nomor HP 12 digit yang kebetulan berawalan 3901 akan
 * salah diklaim sebagai VA.
 */
function extractVirtualAccounts(text: string): VirtualAccount[] {
  const found = new Map<string, VirtualAccount>()
  const pattern = /(?<![\p{N}])([0-9]{4})[ -]?([0-9]{4})[ -]?([0-9]{4})[ -]?([0-9]{4})(?![\p{N}])/gu
  for (const match of text.matchAll(pattern)) {
    const prefix = match[1] as string
    const known = vaPrefixes.find((entry) => entry.prefix === prefix)
    if (known === undefined) continue
    const number = `${match[1]}${match[2]}${match[3]}${match[4]}`
    found.set(number, { prefix, gateway: known.gateway, number })
  }
  return [...found.values()]
}

/**
 * Nomor rekening: 8-20 digit.
 *
 * Dua bentuk diterima: deret utuh (`7390118842`) dan berkelompok (`0021 01 004455 30 1`). Bentuk utuh wajib
 * didukung karena situs judol sering menampilkan nomor tanpa pemisah sama sekali; versi sebelumnya hanya
 * menerima bentuk berkelompok dan karena itu melewatkan rekening utama pada halaman deposit nyata.
 *
 * Kelompok terakhir boleh satu digit. Versi sebelumnya mewajibkan setiap kelompok minimal dua digit, sehingga
 * `0021 01 004455 30 1` terbaca sebagai 14 digit dan satu digit terakhirnya hilang — nomor rekening yang salah
 * satu digit tetap tampak sah, jadi kesalahan seperti ini tidak akan terlihat sampai audit.
 */
function accountNumbers(text: string) {
  const plain = [...text.matchAll(/(?<![\p{N}])[0-9]{8,20}(?![\p{N}])/gu)].map((match) => match[0])
  const grouped = [...text.matchAll(/(?<![\p{N}])([0-9]{2,6}(?:[ -][0-9]{1,6}){1,4})(?![\p{N}])/gu)].map((match) =>
    (match[1] as string).replaceAll(/[ -]/gu, ""),
  )
  return [...new Set([...plain, ...grouped])].filter((value) => value.length >= 8 && value.length <= 20)
}

/**
 * Nomor rekening pertama di satu baris. Nomor HP (awalan 0, 10-13 digit) dan virtual account 16 digit
 * berprefix gateway bukan rekening bank, jadi keduanya dibuang: keduanya punya item_code sendiri dan
 * mencampurnya membuat klaim PAY_BANK salah.
 */
function firstAccountNumber(line: string) {
  return accountNumbers(line).find(
    (value) => !/^0[0-9]{9,12}$/u.test(value) && !looksLikeVirtualAccount(value),
  )
}

function looksLikeVirtualAccount(value: string) {
  return value.length === 16 && vaPrefixes.some((entry) => value.startsWith(entry.prefix))
}

function firstPhoneNumber(line: string) {
  return phoneNumbers(line)[0]
}

function phoneNumbers(text: string) {
  return [...text.matchAll(/(?<![\p{N}])(0[0-9]{2,3}[ -]?[0-9]{3,4}[ -]?[0-9]{3,5})(?![\p{N}])/gu)]
    .map((match) => (match[1] as string).replaceAll(/[ -]/gu, ""))
    .filter((value) => value.length >= 10 && value.length <= 13)
}

/**
 * Nama pemilik rekening, hanya dari bentuk eksplisit: "a/n", "an.", atau "atas nama".
 *
 * Tiga jebakan yang membuat versi sebelumnya menghasilkan klaim palsu pada halaman deposit nyata:
 * 1. Penanda "an" tanpa titik cocok di dalam kata biasa ("M**an**diri"), jadi "an" wajib bertitik dan
 *    didahului karakter bukan huruf.
 * 2. Nomor di halaman sering ditulis berkelompok ("0812-8899-1122") sementara yang dicari tidak, jadi pola
 *    nomor dibangun ulang agar menerima pemisah di antara digit.
 * 3. Nama harus berhenti di akhir baris. Tanpa batas itu, nama menelan kalimat berikutnya.
 */
function holderOf(text: string, number: string) {
  const flexible = [...number].join("[ -]?")
  const marker = "(?<![\\p{L}])(?:a\\s*/\\s*n|atas\\s+nama|an\\.)[ \\t]*[:.]?[ \\t]*"
  const name = "([\\p{L}][\\p{L}\\p{N} .'-]{2,60}?)"
  const stop = "(?=[ \\t]*(?:$|\\n|\\()|[ \\t]{2,})"
  // Newline diizinkan antara nomor dan penanda, karena halaman deposit nyata menaruh "a/n" di baris
  // berikutnya. Jaraknya dibatasi 20 karakter supaya nama milik metode pembayaran lain tidak ikut tertarik.
  const after = new RegExp(`${flexible}[^\\p{L}]{0,20}${marker}${name}${stop}`, "iu").exec(text)
  const before = new RegExp(`${marker}${name}${stop}[^\\p{N}]{0,20}${flexible}`, "iu").exec(text)
  const value = after?.[1] ?? before?.[1]
  return value === undefined ? undefined : value.trim().replaceAll(/\s+/gu, " ")
}

/**
 * Nama merchant QRIS. Hanya bentuk eksplisit yang diterima: "Merchant: NAMA ... NMID" atau "a/n NAMA".
 * Label seperti "QRIS NMID" bukan nama siapa pun, jadi ditolak. Nama juga dipotong sebelum kata kunci NMID
 * supaya hasilnya "TOKO BERKAH", bukan "TOKO BERKAH NMID".
 */
function merchantOf(text: string, nmid: string) {
  const escaped = nmid.replaceAll(/([.*+?^${}()|[\]\\])/gu, "\\$&")
  const labelled = new RegExp(
    `(?:merchant|atas\\s+nama|a\\s*/\\s*n|an\\.?)[ \\t]*[:.]?[ \\t]*([\\p{L}][\\p{L} .'-]{2,60}?)(?=[ \\t]*(?:$|[\\n(]|nmid|kode|[0-9]))[^\\p{N}]{0,20}${escaped}`,
    "iu",
  ).exec(text)
  const value = labelled?.[1]?.trim()
  if (value === undefined) return undefined
  return /^(?:qris|nmid|merchant|kode)$/iu.test(value) ? undefined : value
}

function minimumOf(text: string) {
  const match = /min(?:imal)?\.?\s*(?:deposit|dp|top\s*up)?\s*:?\s*(?:rp\.?\s*)?([0-9.]{3,})/iu.exec(text)
  return match?.[1] === undefined ? undefined : `Rp${match[1].replaceAll(".", "")}`
}

function hoursOf(text: string) {
  const match = /(?:live\s*chat|layanan|cs|operasional)[^\n]{0,40}?(24\s*jam|24\s*hours)/iu.exec(text)
  return match?.[1] === undefined ? undefined : match[1]
}

/** Kode item yang benar-benar didukung hasil ekstraksi. Dipakai supaya dossier tidak mengklaim kosong. */
export function paymentCodes(map: PaymentMap) {
  return [
    ...(map.banks.length > 0 ? ["PAY_BANK"] : []),
    ...(map.ewallets.length > 0 ? ["PAY_EWALLET"] : []),
    ...(map.qris.length > 0 ? ["PAY_QRIS"] : []),
    ...(map.virtualAccounts.length > 0 ? ["PAY_VA"] : []),
    ...(map.banks.length + map.ewallets.length + map.qris.length + map.virtualAccounts.length >= 2 ? ["PAY_MAP"] : []),
  ]
}
