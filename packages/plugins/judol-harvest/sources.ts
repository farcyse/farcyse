/**
 * Sumber daftar blokir publik yang sudah dikenal, supaya tidak perlu menempel URL panjang.
 *
 * Yang paling penting: TrustPositif. Itu daftar blokir resmi Kementerian Komunikasi dan Digital (Komdigi)
 * yang dipublikasikan ulang, jadi isinya situs judol yang benar-benar menyasar Indonesia — bukan daftar
 * internasional. TLD-nya sebagian besar `.com`, `.xyz`, `.site`, dan sejenisnya, jadi menyaring `.id` justru
 * membuang 99% isi yang paling relevan.
 */
export const presets = {
  /** Daftar judol Indonesia resmi Komdigi, hanya domain. Paling relevan untuk lomba. */
  trustpositif: "https://raw.githubusercontent.com/alsyundawy/TrustPositif/main/gambling_indonesia_domainonly.txt",
  /** Versi lebih kecil dari sumber yang sama, campuran hosts-file dan domain. */
  "trustpositif-kecil": "https://raw.githubusercontent.com/alsyundawy/TrustPositif/main/alsyundawy_gambling.txt",
  /** Daftar perjudian internasional; banyak situs luar negeri, sedikit yang relevan. */
  blocklistproject: "https://blocklistproject.github.io/Lists/gambling.txt",
} as const

export type Preset = keyof typeof presets

export function presetUrl(name: string) {
  return Object.hasOwn(presets, name) ? presets[name as Preset] : undefined
}

/** Batas entri yang boleh ditulis ke ledger dalam satu impor. */
export const maxImport = 5000
