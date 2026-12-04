/**
 * Penulis PDF minimal: halaman, teks, dan kotak, memakai font standar PDF (Helvetica/Courier).
 *
 * Kenapa ditulis sendiri, bukan memakai pustaka: dossier wajib punya text layer (Handbook Bagian 5.2), dan
 * font standar PDF selalu menghasilkan teks yang bisa dicari serta disalin tanpa menyematkan berkas font.
 * Satu dependensi baru untuk satu berkas keluaran tidak sepadan, terutama karena plugin ini dipasang lewat
 * npm ke mesin peserta lain.
 *
 * Seluruh teks disaring ke ASCII lebih dulu. Alasannya bukan kemalasan: string PDF ditulis sebagai literal
 * `(...)` dengan encoding WinAnsi, sehingga karakter di luar Latin-1 akan tampil sebagai sampah. Menyaring di
 * satu tempat membuat keluaran selalu sah, dan dossier tetap terbaca mesin penilai.
 */

export const pageWidth = 595.28
export const pageHeight = 841.89

export type Font = "regular" | "bold" | "mono"

export type Color = readonly [number, number, number]

export type Item =
  | {
      readonly kind: "text"
      readonly x: number
      readonly y: number
      readonly size: number
      readonly font: Font
      readonly text: string
      readonly color?: Color
    }
  | {
      readonly kind: "rect"
      readonly x: number
      readonly y: number
      readonly width: number
      readonly height: number
      readonly fill?: Color
      readonly stroke?: Color
    }

/**
 * Lebar Helvetica per karakter untuk kode ASCII 32-126, dalam satuan 1/1000 em. Dipakai untuk membungkus
 * baris; tanpa tabel ini teks akan melewati margin dan terpotong di tepi halaman.
 */
const helvetica = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
  722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
  556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
  260, 334, 584,
]

export function measure(font: Font, size: number, text: string) {
  if (font === "mono") return text.length * size * 0.6
  // Huruf tebal sedikit lebih lebar; dilebihkan 4% supaya pembungkusan tidak pernah terlalu optimistis.
  const boldness = font === "bold" ? 1.04 : 1
  return [...text].reduce((sum, char) => {
    const code = char.codePointAt(0) ?? 32
    const width = code >= 32 && code <= 126 ? (helvetica[code - 32] as number) : 556
    return sum + width * size * boldness
  }, 0) / 1000
}

/**
 * Saring teks ke ASCII. Karakter tipografis dipetakan ke padanan ASCII-nya supaya tanda hubung panjang dan
 * tanda kutip keriting tidak berubah menjadi tanda tanya.
 */
export function ascii(value: string) {
  return value
    .replaceAll(/[\u2018\u2019\u201a\u201b]/gu, "'")
    .replaceAll(/[\u201c\u201d\u201e\u201f]/gu, '"')
    .replaceAll(/[\u2013\u2014\u2015]/gu, "-")
    .replaceAll(/[\u2026]/gu, "...")
    .replaceAll(/[\u00b7\u2022]/gu, "-")
    .replaceAll(/[\u2192]/gu, "->")
    .replaceAll(/[\u2190]/gu, "<-")
    .replaceAll(/[\u2265]/gu, ">=")
    .replaceAll(/[\u2264]/gu, "<=")
    .replaceAll(/[\u00d7]/gu, "x")
    .replaceAll(/[\u00a0]/gu, " ")
    .replaceAll(/[^\u0009\u000a\u0020-\u007e]/gu, "?")
}

/** Bungkus teks ke lebar maksimum. Kata yang lebih panjang dari satu baris dipotong paksa (URL panjang). */
export function wrap(font: Font, size: number, text: string, maxWidth: number): string[] {
  const lines: string[] = []
  for (const paragraph of ascii(text).split("\n")) {
    const words = paragraph.split(/\s+/u).filter((word) => word.length > 0)
    if (words.length === 0) {
      lines.push("")
      continue
    }
    let current = ""
    for (const word of words) {
      const candidate = current.length === 0 ? word : `${current} ${word}`
      if (measure(font, size, candidate) <= maxWidth) {
        current = candidate
        continue
      }
      if (current.length > 0) lines.push(current)
      if (measure(font, size, word) <= maxWidth) {
        current = word
        continue
      }
      // Kata tunggal yang terlalu panjang: potong per karakter sampai muat.
      let rest = word
      while (measure(font, size, rest) > maxWidth && rest.length > 1) {
        const fits = [...rest].reduce((count, char) => {
          const next = rest.slice(0, count + char.length)
          return measure(font, size, next) <= maxWidth ? count + char.length : count
        }, 0)
        const cut = Math.max(1, fits)
        lines.push(rest.slice(0, cut))
        rest = rest.slice(cut)
      }
      current = rest
    }
    if (current.length > 0) lines.push(current)
  }
  return lines
}

export type PdfInfo = {
  readonly title: string
  readonly author?: string
  readonly subject?: string
}

/** Susun berkas PDF dari halaman-halaman yang sudah berisi item berkoordinat dari kiri-atas. */
export function buildPdf(pages: readonly (readonly Item[])[], info: PdfInfo) {
  const objects: string[] = []
  const fontRegular = 3
  const fontBold = 4
  const fontMono = 5
  // Halaman mulai dari nomor 6. Nomor objek halaman n: aliran isi = 6 + n*2, objek halaman = 6 + n*2 + 1.
  // Objek Info diletakkan SETELAH semua halaman supaya nomornya tidak pernah bertabrakan dengan halaman.
  const firstPage = 6
  const infoId = firstPage + pages.length * 2

  // Halaman n memakai dua objek: aliran isi lalu objek halaman.
  const pageIds = pages.map((_, index) => firstPage + index * 2 + 1)
  const kids = pageIds.map((id) => `${id} 0 R`).join(" ")

  objects[0] = "<< /Type /Catalog /Pages 2 0 R >>"
  objects[1] = `<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>`
  objects[2] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"
  objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>"
  objects[infoId - 1] =
    `<< /Title (${escape(info.title)}) /Producer (farcyse judol-harvest)${info.author === undefined ? "" : ` /Author (${escape(info.author)})`}${info.subject === undefined ? "" : ` /Subject (${escape(info.subject)})`} >>`

  for (const [index, items] of pages.entries()) {
    const content = renderItems(items)
    // Aliran isi = objek nomor `firstPage + index*2`, objek halaman = nomor berikutnya. `/Contents` harus
    // menunjuk nomor aliran isi, bukan nomor halaman: selisih satu di sini membuat pembaca PDF melihat
    // halaman tanpa teks sama sekali.
    objects[firstPage + index * 2 - 1] = `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`
    objects[firstPage + index * 2] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${round(pageWidth)} ${round(pageHeight)}] /Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R /F3 ${fontMono} 0 R >> >> /Contents ${firstPage + index * 2} 0 R >>`
  }

  const header = "%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n"
  const offsets: number[] = []
  let body = ""
  for (const [index, object] of objects.entries()) {
    if (object === undefined) continue
    offsets[index] = Buffer.byteLength(header, "latin1") + Buffer.byteLength(body, "latin1")
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xrefOffset = Buffer.byteLength(header, "latin1") + Buffer.byteLength(body, "latin1")
  const total = objects.length
  const xref = [
    "xref",
    `0 ${total + 1}`,
    "0000000000 65535 f ",
    ...Array.from({ length: total }, (_, index) => {
      const offset = offsets[index] ?? 0
      return `${offset.toString().padStart(10, "0")} 00000 n `
    }),
    "trailer",
    `<< /Size ${total + 1} /Root 1 0 R /Info ${infoId} 0 R >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF",
    "",
  ].join("\n")
  return Buffer.from(header + body + xref, "latin1")
}

function renderItems(items: readonly Item[]) {
  return items
    .map((item) => {
      if (item.kind === "rect") {
        const operators: string[] = ["q"]
        if (item.fill !== undefined) operators.push(`${item.fill.join(" ")} rg`)
        if (item.stroke !== undefined) operators.push(`${item.stroke.join(" ")} RG`)
        // Koordinat masukan dari kiri-atas; PDF memakai kiri-bawah.
        operators.push(`${round(item.x)} ${round(pageHeight - item.y - item.height)} ${round(item.width)} ${round(item.height)} re`)
        if (item.fill !== undefined) operators.push("f")
        if (item.stroke !== undefined) operators.push("S")
        operators.push("Q")
        return operators.join(" ")
      }
      const font = item.font === "mono" ? "F3" : item.font === "bold" ? "F2" : "F1"
      const color = item.color === undefined ? "" : `${item.color.join(" ")} rg `
      return `BT ${color}/${font} ${round(item.size)} Tf 1 0 0 1 ${round(item.x)} ${round(pageHeight - item.y - item.size)} Tm (${escape(item.text)}) Tj ET`
    })
    .join("\n")
}

function escape(value: string) {
  return ascii(value).replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)").replaceAll("\r", "")
}

function round(value: number) {
  return Math.round(value * 100) / 100
}
