/**
 * Utilitas nama domain yang dipakai `recon.ts` dan `cluster.ts`.
 *
 * Ditaruh di modul sendiri karena `cluster.ts` mengimpor `recon.ts`; kalau `recon.ts` mengimpor balik
 * `cluster.ts`, keduanya menjadi siklus impor. Fungsi ini tidak bergantung pada apa pun, jadi modul netral
 * adalah tempat yang benar.
 */

/** Normalisasi nama domain ke eTLD+1 sederhana, supaya subdomain tidak dihitung sebagai temuan terpisah. */
export function registeredDomain(host: string) {
  const labels = host.toLowerCase().replace(/^www\./u, "").split(".")
  if (labels.length <= 2) return labels.join(".")
  // Dua label terakhir cukup untuk TLD umum; daftar suffix berlapis (co.id, ac.id) ditangani di sini karena
  // perpustakaan PSL penuh terlalu berat untuk satu kebutuhan ini.
  const twoLevel = new Set(["co", "ac", "or", "go", "web", "my", "sch"])
  const tail = labels.at(-2) ?? ""
  const take = twoLevel.has(tail) ? 3 : 2
  return labels.slice(-take).join(".")
}
