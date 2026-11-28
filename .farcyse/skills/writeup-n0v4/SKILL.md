---
name: writeup-n0v4
description: Susun write-up Markdown untuk panitia dari catatan tim, artefak, skrip solver lokal, serta status verifikasi flag.
---

# Write-up n0v4

Pakai judul soal sebagai heading utama. Isi keenam bagian di bawah dengan bukti tim. Hapus teks petunjuk setelah draf selesai.

## Info Soal

Cantumkan nama lomba, judul, kategori, nama tim, dan tujuan soal. Identifikasi lampiran dengan nama file dan hash jika tersedia.

## Analisis Awal

Mulai dari observasi pertama yang mengubah arah penyelidikan. Rujuk lokasi bukti, misalnya frame PCAP, offset byte, atau baris source. Pisahkan observasi tersebut dari dugaan awal tim.

## Akar Masalah

Jelaskan mengapa mekanisme soal menghasilkan gejala yang diamati. Untuk steganografi atau puzzle encoding, jelaskan cara data disimpan. Nyatakan bagian yang belum terbukti bila buktinya terbatas.

## Langkah Penyelesaian

Urutkan langkah yang benar-benar dilakukan. Untuk setiap langkah, berikan input, operasi, hasil terukur, serta alasan hasil itu menentukan langkah berikutnya. Samarkan token sesi dan data pribadi di kutipan log.

## Skrip Solver

Sertakan decoder atau skrip analisis lokal yang dipakai, versi dependensi, perintah menjalankan dari lampiran asli, dan keluaran yang relevan. Jika penyelesaian manual, sebutkan alat, versi, dan operasi yang menggantikan skrip.

## Flag

Salin flag persis termasuk kapitalisasi dan kurung. Pisahkan flag kandidat dari flag yang sudah `accepted`: jangan tulis `accepted`/`verified` tanpa mengutip respons API platform yang valid. Sebutkan bukti konfirmasi, misalnya status accepted dari panitia atau catatan verifikasi tim. Bila bukti baru berupa kandidat Flag Harvester, tulis status kandidat dan sumbernya. Tandai flag yang belum ditemukan secara eksplisit.

## Stop-Rule

Maksimal 2 percobaan gagal per sumber eksternal (host target, Google Drive, mirror). Pada kegagalan struktural, tandai `BLOCKED` + bukti lalu berhenti; jangan retry berulang. Rujuk jalan buntu yang tercatat di `deadends.md` (format `hipotesis -> perintah -> hasil -> kesimpulan`) sebagai bagian dari langkah yang benar-benar dilakukan.
