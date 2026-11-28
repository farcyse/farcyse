---
name: forensics-misc-playbook
description: Telusuri bukti pada file rusak, media steganografi, capture jaringan, dan sumber OSINT dengan mencatat asal setiap artefak turunan.
---

# Forensik, Steganografi, dan OSINT

## §0 Preflight

Sebelum menjalankan alat apa pun, pastikan alat itu benar-benar tersedia. Jangan menyuruh tool yang belum terpasang. Cek dengan `command -v <tool>` di `kali_tmux`, atau pakai fallback pure-Python bila alat biner tidak ada.

| Kemampuan | Host (Windows) | WSL/Linux (`kali_tmux`) | Fallback pure-Python |
| --- | --- | --- | --- |
| Deteksi tipe file | `file` | `file` | baca magic bytes dengan `open(..., "rb")` |
| Metadata EXIF | — | `exiftool` | parse header gambar secara manual |
| Carving kontainer | — | `binwalk` | cari signature (`PK`, `\x89PNG`, `\x7fELF`) lalu validasi offset/panjang |
| Parsing PCAP | — | `tshark` | `dpkt`/`scapy` bila terpasang, atau parse header pcap manual |
| Steganografi | — | `zsteg`/`steghide` | baca kanal LSB dengan `struct`/`PIL` |

## Triage Before Bruteforce

Kerjakan triage dulu sebelum bruteforce atau cracking:

1. Identifikasi tipe/format nyata: `file`, magic bytes, ukuran, struktur kontainer, metadata, dan string yang bisa dibaca.
2. Kumpulkan bukti konteks: nama file, path, timestamp, EXIF, protokol/stream, objek embedded, dan petunjuk password/format dari soal.
3. Jalankan exact-string/metadata scan cepat: `strings -a -n 6`, **scan UTF-16LE juga** (`strings -el` / `strings -a -el`), `exiftool`, `fls`, metadata PCAP, atau parser format yang relevan.
4. Untuk disk/FS forensics, cek **unallocated space / deleted entries** sebelum cracking: `mmls`, `fls -rd`, `blkls`/carve unallocated, lalu scan artefak hasil carve.
5. Untuk PNG/gambar, cek **metadata/chunk structure dulu sebelum OCR/bruteforce**: `exiftool -a -G1 -s`, `pngcheck -v`, chunk list (`IHDR/tEXt/zTXt/iTXt/eXIf/tIME`), `zsteg` bila relevan; baru OCR jika bukti visual/teks memang ada.
6. Hanya setelah triage memberi bukti format/kunci yang spesifik, pilih bruteforce yang sempit dan time-boxed. Jangan mulai dari wordlist besar tanpa indikator.

Time-box setelah exact string scan (`strings`/`grep` byte) = 0: jika scan tidak menemukan apa pun, hentikan pencarian itu segera. Jangan ulangi scan yang sama dengan tool berbeda; catat hasil negatifnya di `deadends.md`. Jangan lanjut ke bruteforce tanpa bukti format yang lebih spesifik.

1. Catat ukuran dan SHA-256 asli. Kerjakan salinan dengan nama baru. Untuk setiap turunan, simpan hash induk, offset, panjang, dan operasi yang menghasilkan file itu.
2. Bandingkan hasil `file`, magic bytes, dan struktur internal. Jika header rusak, cari pembanding dari format dan varian yang sama. Ubah hanya byte yang didukung bukti pada salinan. Catat offset dan hex sebelum/sesudah, lalu periksa struktur hingga akhir file serta checksum internal bila ada.
3. Baca metadata dengan `exiftool -a -G1 -s gambar.jpg`. Bedakan waktu kamera, waktu modifikasi, dan zona waktu yang benar-benar terekam. Untuk steganografi, periksa kanal warna/alpha dan data setelah penanda akhir format. Gunakan `binwalk gambar.jpg` untuk mencari kandidat kontainer. Validasi batas awal dan panjang dari struktur kontainer sebelum menyalin rentang byte ke file turunan.
4. Untuk PCAP, mulai dari hierarki protokol. Contoh perintah lokal untuk `kali_tmux` adalah `tshark -n -r /workspace/artifacts/rekaman.pcapng -q -z io,phs`. Setelah memilih aliran, catat nomor frame, waktu, pasangan endpoint, dan celah capture. Simpan hash objek yang diekspor beserta frame pendukungnya. [Manual TShark](https://www.wireshark.org/docs/man-pages/tshark.html)
5. Untuk OSINT, hubungkan satu klaim dengan URL publik, tanggal observasi, dan kutipan atau ciri visual yang relevan. Periksa apakah sumber kedua independen atau sekadar mengutip sumber pertama. Cantumkan konflik waktu, lokasi, atau atribusi yang masih terbuka.

Serahkan daftar artefak turunan dan rujukan yang cukup untuk menemukan kembali byte, frame, atau sumber publik yang mendukung kesimpulan.

## Flag Integrity & Stop-Rule

Pisahkan flag kandidat dari flag yang sudah `accepted`. Jangan tulis `accepted`/`verified` tanpa mengutip respons API platform yang valid; bila hanya ada kandidat Flag Harvester, tulis status kandidat beserta sumbernya. Setiap klaim teknis harus menyebut `path:line`, offset byte, atau nomor frame.

Stop-Rule: maksimal 2 percobaan gagal per sumber eksternal (host target, Google Drive, mirror). Pada kegagalan struktural, tandai `BLOCKED` + bukti lalu berhenti; jangan retry berulang. Catat setiap jalan buntu di `deadends.md` dengan format `hipotesis -> perintah -> hasil -> kesimpulan`.
