---
name: judol-harvest
description: Aturan dan alur kerja Hackathon 303 "Berantas Web Ilegal di Indo" (IMPHNEN). Pakai saat memilih seed domain, mengumpulkan bukti, menyusun claims.json dan dossier.pdf, atau menghitung poin sebelum submit.
---

# Dossier Web Ilegal (Hackathon 303)

## Apa yang sebenarnya dilombakan

Bukan lomba menghitung link. Satu submission = **satu seed domain** + `claims.json` + **satu** `dossier.pdf`. Yang dinilai adalah **kualitas bukti pada dossier itu**, bukan panjang daftar domain.

Skala 1-5 per item, dengan **cap 20 poin per klaster**. Artinya: satu klaster yang digarap dalam (bukti aktif, klaster sah, pembayaran, akses terbuka, tindakan) mengalahkan sepuluh klaster yang masing-masing hanya punya dua klaim tipis. Menumpuk klaim di atas cap tidak menambah nilai sama sekali.

Konsekuensi kerja: pilih sedikit seed, garap sampai bukti tidak bisa dibantah, lalu submit. Jangan menyebar tipis.

## Batas keras

- Hanya pengumpulan lewat jalur sah: **GET read-only** ke halaman yang terbuka untuk publik. Tanpa login, tanpa bypass, tanpa fuzz/wordlist, tanpa brute force, tanpa SQLi/RCE, tanpa POST ke form target.
- **Jangan pernah** memalsukan bukti. Mengedit DOM lewat DevTools lalu memotretnya adalah diskualifikasi (Bagian 9.1). Screenshot harus menampilkan URL dan waktu, apa adanya.
- Jangan memakai ulang screenshot yang sama untuk domain berbeda. Pemeriksaan silang antar-submission mendeteksi itu (Bagian 6.3 butir 5).
- Jangan massal me-report domain mati/parkir/bukan judol. Setiap `[KOREKSI]` bernilai −2, dan tiga kali berujung `[DQ]`.
- Jangan membagikan API key Netra ke siapa pun, dan jangan melobi juri.
- `DEEP_WRITE` **tidak diotomatiskan** oleh tool ini: mengubah situs pihak ketiga di luar batas, dan handbook mewajibkannya dikembalikan. Kalau diklaim, itu manual dengan bukti before-after.

## Aturan skor (Bagian 6.1)

| Aturan | Arti praktis |
| --- | --- |
| Cap 20 poin per klaster | Total seluruh klaim satu klaster dipotong di 20. Kejar kedalaman, bukan tumpukan. |
| Maks 4 klaster penuh | Klaster ke-5 dan seterusnya bernilai **×0,5**. |
| Poin 5 butuh penyangga | Item poin 5 hanya sah bila submission punya minimal satu item poin 1-4 yang valid. |
| JURI butuh AUTO | Item berlabel JURI tidak dinilai tanpa minimal satu item AUTO yang valid. |
| `ACT_*` diambil tertinggi | Milestone tindakan **tidak dijumlahkan**; hanya yang tertinggi dihitung. |
| Duplikat bukan nol | Pelapor kedua klaster yang sama dapat kredit konfirmasi 0,1×, maksimal 5 poin. |
| Atribusi dipisah | `KLASTER_*` untuk pelapor pertama klaster; `KLASTER_DOSSIER`, `KLASTER_10`, `PAY_*`, `ACT_*` untuk paket bukti terbaik. |

Pakai `judol_score` sebelum submit. Angka yang berlaku adalah **total setelah aturan**, bukan jumlah mentah. Kalau total mentah 61 tapi yang berlaku 20, itu normal — bukan alasan menambah klaim.

## Katalog item_code

Gunakan kode **persis** seperti tertulis. Kode yang tidak dikenali tidak dinilai sama sekali. Lihat katalog lengkap dengan `judol_score list=true`.

- **Bukti dasar (AUTO):** `EVID_BASIC` 1, `EVID_ACTIVE` 1, `EVID_KEYWORD` 1, `EVID_FINGERPRINT` 1, `LINK_ALT` 2
- **Klaster:** `KLASTER_SIG1` 1, `KLASTER_SIG2` 2, `KLASTER_3` 3, `KLASTER_10` 3, `KLASTER_DOSSIER` 3 (SEMI)
- **Akses lebih dalam:** `DEEP_DIRLIST` 2, `DEEP_SOURCEMAP` 2, `DEEP_GIT` 3, `DEEP_LOG` 3, `DEEP_ENV` 3, `DEEP_PMA` 3 (SEMI), `DEEP_SQL` 3, `DEEP_SOURCE` 3 (SEMI), `DEEP_DATA` 4 (SEMI), `DEEP_WRITE` 4 (SEMI)
- **Uang dan legal:** `LEGAL_CLAIM` 2, `LEGAL_INCONSISTENT` 3 (SEMI), `ADS_NETWORK` 3, `ADS_REDIRECT` 3, `ADS_AUDIT` 3, `ADS_STORE` 3, `PAY_BANK` 4 (SEMI), `PAY_EWALLET` 4 (SEMI), `PAY_QRIS` 4 (SEMI), `PAY_VA` 4, `PAY_MAP` 4 (SEMI), `PAY_DOSSIER` 4 (JURI)
- **Tindakan:** `ACT_TICKET` 3, `ACT_ADUAN` 3, `ACT_ACK` 4, `ACT_AD` 5 (JURI), `ACT_NXDOMAIN` 5, `ACT_BLOCK` 5, `ACT_MULTIRAIL` 5, `ACT_FULL` 5 (JURI)

`PAY_*` adalah sumber poin terbesar per usaha: 4 poin per instrumen, dan halaman deposit biasanya menampilkan beberapa sekaligus. `EVID_*` adalah tiket masuk review — tanpa satu pun `EVID_*`, klaim lain tidak akan dibaca.

## Sinyal klaster: kuat vs lemah

Ini aturan yang paling sering menggugurkan klaim. Bagian 6.3 butir 4 menguji independensi sinyal, dan **sinyal lemah tidak diterima sebagai bukti tunggal**.

- **Kuat:** favicon hash mmh3, ID pelacak (GA/GTM/Pixel), sidik jari sertifikat TLS, sertifikat APK, kemiripan konten, pola nama domain.
- **Lemah:** NS pair, IP, ASN.

Sidik jari sertifikat (SHA-256 dari DER) dipakai sebagai nilai sinyal, bukan daftar nama SAN. Nama SAN hampir selalu berisi domain itu sendiri sehingga tidak bisa menyatukan dua domain; sertifikat yang sama bisa.

Dua domain yang hanya berbagi NS Cloudflare atau satu IP bukan klaster. Ratusan situs judol memakai Cloudflare; klaim seperti itu akan dikoreksi. Dua sinyal lemah **tidak** saling menguatkan — klaster butuh minimal satu sinyal kuat.

Subdomain dilipat ke domain terdaftar sebelum dihitung, supaya `a.contoh.com` dan `b.contoh.com` tidak dihitung dua domain.

## Alur kerja

Urutan ini bisa dijalankan agent dari satu instruksi. Anggap setiap langkah wajib kecuali yang disebut boleh dilewati.

1. **`judol_recon`** — ambil header HTTP, IP (dari record A/AAAA), ASN, NS, MX, registrar, sidik jari sertifikat TLS, favicon mmh3, ID pelacak, dan rantai redirect. Ini mengisi `EVID_ACTIVE`, `EVID_FINGERPRINT`, `ADS_*`, dan bahan sinyal klaster.
2. **`judol_siblings`** — cari domain saudara berpola nama sama dari daftar blokir publik. Ini satu-satunya cara mendapat anggota klaster tanpa disuapi daftar. Hasilnya **kandidat**, bukan bukti.
3. **`judol_cluster`** — kelompokkan seed bersama kandidat dari langkah 2 dan mirror dari halaman seed. Tool menolak membentuk klaster yang hanya bersandar sinyal lemah, dan hanya menyimpan klaster yang memuat seed domain.
4. **`judol_payments`** — ekstrak rekening bank, e-wallet, QRIS/NMID, dan virtual account dari halaman deposit publik. Jalankan pada `/deposit`, `/daftar`, atau `/cara-deposit`, bukan hanya halaman depan.
5. **`judol_deep`** — 18 probe GET tetap ke path terbuka: `.git`, `.env`, log, sourcemap, directory listing, backup `.sql`, phpMyAdmin, APK. Bukan wordlist, dan tidak menulis apa pun.
6. **`judol_case`** — isi bagian yang hanya bisa diisi manusia: submission ID, nama tim, kontak, `found_at`, ringkasan, kata kunci promosi yang benar-benar terlihat, nomor tiket abuse, dan `notDone`.
7. **`judol_dossier`** — hasilkan `dossier.pdf` + `claims.json`, lalu periksa kelayakan. Nomor `evidence_page` dihitung dari tata letak PDF yang benar-benar dihasilkan.
8. **Submit manual** lewat dashboard. Tool tidak menyubmit apa pun.

`judol_probe`, `judol_normalize`, `judol_harvest`, `judol_import`, `judol_blocklist`, dan `judol_report` tetap ada dan berguna untuk **menyaring kandidat seed**, tetapi ledger di dalamnya bukan bentuk submission. Jangan mengira jumlah entri `valid` di ledger adalah poin lomba.

## Menjalankan seluruh alur dari satu instruksi

Agent bisa menyelesaikan langkah 1-7 sendiri, tetapi ada tiga hal yang **tidak boleh dikarang** dan harus datang dari pengguna:

| Yang dibutuhkan | Dari mana | Kalau tidak ada |
|---|---|---|
| `submission_id` | dashboard imphnen | Jangan diisi. `claims.json` dengan id karangan tidak cocok dengan catatan panitia. |
| API key Netra | dashboard imphnen | `ai_used` kosong dan submission **tidak lengkap** (Bagian 4.2). Jangan mengisi `ai_used` dengan model yang tidak pernah dipanggil — itu bukti palsu dan diskualifikasi. |
| Screenshot ber-timestamp | tangkapan layar pengguna | Tidak bisa dibuat tool. Wajib, dan screenshot palsu adalah diskualifikasi. |

Saat diminta menjalankan alur, agent sebaiknya: (a) cek `judol_case` lebih dulu untuk melihat apa yang sudah terisi, (b) jalankan langkah 1-5 berurutan tanpa berhenti untuk bertanya, (c) **berhenti dan tanya** hanya untuk tiga hal di tabel itu, (d) setelah nilainya ada, isi lewat `judol_case` lalu jalankan `judol_dossier`.

Satu hal yang harus tetap dijaga: **jangan menurunkan standar bukti karena diminta cepat**. Kalau sebuah klaim tidak punya bukti yang bisa diambil ulang panitia, lebih baik tidak diklaim — poin yang hilang tidak sebanding dengan risiko koreksi dan diskualifikasi.

## Memilih seed domain

Kandidat terbaik: situs judol berbahasa Indonesia yang **masih aktif**, punya halaman deposit dengan instrumen pembayaran terbuka, dan punya beberapa domain mirror (calon klaster). Hindari:

- Domain parkir ("has expired and is parked free"), blokir wilayah, atau cangkang JS kosong — tidak akan pernah dinilai valid.
- Domain tanpa halaman pembayaran: kehilangan seluruh `PAY_*`, yang justru poin terbesar.
- Domain tanpa mirror atau sinyal klaster: kehilangan `KLASTER_*` dan tidak bisa mencapai cap 20.

Satu seed yang punya klaster + pembayaran + akses terbuka bisa menyentuh cap 20 sendirian. Itu jauh lebih baik daripada lima seed tanpa klaster.

## Daftar blokir publik sebagai sumber kandidat

`judol_blocklist` membaca daftar hosts-file (`0.0.0.0 contoh.com`) maupun satu-domain-per-baris. Preset: `trustpositif` (1.571.908 domain judol yang menyasar Indonesia), `trustpositif-kecil` (342.400), dan `blocklistproject`.

**Jangan pakai `onlyIndonesian` untuk daftar Indonesia.** Penyaring itu hanya melihat akhiran domain, sedangkan situs judol Indonesia justru kebanyakan memakai `.com` (447.003 dari daftar TrustPositif), `.xyz`, `.site`, `.online`, dan `.shop`. Hanya 0,76% berakhiran `.id`.

Daftar itu mencatat apa yang **pernah** diblokir, bukan apa yang **masih hidup**. Pada sampel acak 120 domain: 24,2% gagal DNS, 15,8% HTTP 4xx/5xx, 60% hidup, dan hanya sekitar 21% yang langsung berguna sebagai kandidat. Sisanya mati, pindah, atau parkir. Ini normal.

Batas **5.000 entri per impor** karena ledger adalah satu berkas JSON.

## Bahasa Indonesia bukan gerbang otomatis

Dari 72 halaman hidup pada sampel yang sama, hanya 9,7% benar-benar berbahasa Indonesia; 52,8% bahasa lain (India, Brasil, Vietnam, Pakistan, Myanmar, Malaysia, Kamboja, Thailand). Skor `indonesian` (0-1) dicatat untuk **mengurutkan** kandidat, bukan untuk membuang: judol Indonesia asli `pokeremas99.com` hanya mendapat 0,1 karena teksnya pendek.

## Lightpanda: hanya untuk cangkang kosong

Lightpanda dipakai untuk satu hal: halaman yang GET biasa lihat sebagai cangkang kosong karena isinya dirender JavaScript.

```bash
judol_probe url="https://contoh.com" browser=true   # paksa satu halaman lewat Lightpanda
/judol-scan                                          # GET biasa dulu, Lightpanda otomatis untuk cangkang kosong
/judol-scan --browser                                # paksa semua kandidat lewat Lightpanda
```

Diukur pada 200 domain: 44 cangkang kosong, dan Lightpanda memulihkan 24 di antaranya (55%). Karena itu GET biasa dipakai untuk semua kandidat lebih dulu (0,3 detik) dan Lightpanda hanya untuk sisa 20% (1,5-2,5 detik). `--wait-until networkalmostidle` wajib: dengan `load`, halaman yang sama menghasilkan 231 karakter vs 7.397 karakter.

Pencarian binary berurutan: `command -v lightpanda`, `~/.farcyse/bin/lightpanda`, `~/.local/bin/lightpanda`. Tanpa pemeriksaan `~/.farcyse/bin`, Lightpanda ada di mesin tetapi tidak pernah terpakai — bug nyata yang ditemukan saat uji di VPS Linux. Timpa dengan `FARCYSE_LIGHTPANDA_BIN`, `FARCYSE_LIGHTPANDA`, atau `FARCYSE_WSL_DISTRO`. Telemetry dimatikan otomatis.

## AI wajib dipakai (Bagian 4.2)

Pemakaian DeepSeek Uncensored lewat Netra **bukan opsional**. Submission tanpa jejak pemakaian AI dinyatakan **tidak lengkap**.

- Endpoint `https://api.netra.sh/v1`, model `deepseek/deepseek-v4.1-flash:uncensored`, batas 30 request/menit.
- Key dari `NETRA_API_KEY` atau berkas `.farcyse/artifacts/judol/netra-key` (di luar git). Jangan pernah menempelkan key ke prompt atau berkas yang di-commit.
- `judol_ai` mencatat **setiap** panggilan yang berhasil ke `.farcyse/artifacts/judol/ai-log.jsonl`, dan `ai_used` di claims.json dibangun dari catatan itu — bukan dari teks yang dikarang.
- AI tidak menentukan skor (Bagian 4.3). AI yang uncensored lebih jarang menolak, bukan lebih akurat. Semua klaim tetap diverifikasi manual terhadap respons HTTP mentah.

Pemakaian yang dihargai: variasi kata kunci pencarian, klasifikasi kategori halaman, ekstraksi field pembayaran dari halaman kotor, merangkum dan menerjemahkan, mengelompokkan pola domain.

## Dossier (Lampiran D)

Urutan bagian: sampul dan ringkasan → blok `claims.json` → bukti aktif → elemen judol → klaster → pembayaran → iklan → akses lebih dalam → tindakan → penutup.

Batas berkas: **PDF saja**, maks **25 MB**, **wajib punya text layer** (bukan foto murni). Tidak ada lampiran lain — semua bukti masuk PDF.

Bagian 5.4: **jangan** menempel output curl panjang. Panitia mengambil sendiri HTML mentah, header, IP/ASN, DNS, favicon, sertifikat, dan ID pelacak. Tempel hanya yang menjadi dasar klaim.

Setiap klaim di `claims.json` menyebut `evidence_page`, dan panitia mencocokkan `item_code` dengan halaman itu. Karena itu dossier mencetak kode item di bawah judul setiap bagian; kalau halaman bukti tidak menyebut kodenya, klaim sulit dicocokkan.

Screenshot tetap **manual**: tangkapan layar dengan bar URL dan jam sistem terlihat, disisipkan sebelum submit. Tool tidak bisa memotret, dan screenshot palsu adalah diskualifikasi.

## Disiplin submit (Bagian 5.3)

- Jeda **5 menit** antar-submission per tim.
- Submit ulang domain yang sama bersifat idempoten: tidak memotong jeda, tidak menggandakan poin.
- Menambah/memperbarui bukti pada submission yang ada tidak memotong jeda, maksimal **5 kali** per submission.
- Submission berpoin penuh dibatasi **60 per tim**. Setelah itu tetap dinilai, tetapi poin **×0,5**.
- `found_at` tidak boleh mundur lebih dari **24 jam** dari waktu submit.
- Domain dicatat pada waktu submit; panitia mengambil ulang secara mandiri. Pastikan situs masih aktif saat submit.

## Diskualifikasi dan audit

Yang membuat gugur: bukti palsu (termasuk DOM yang diedit), screenshot dipakai ulang antar-domain, massal me-report domain mati/parkir, berbagi API key, melobi juri, dan tidak membalas email audit dalam **2×24 jam** (Bagian 7.2 — pasal kritis).

Fase audit 6-14 Des mengambil 50 submission skor tertinggi plus wildcard. Yang diperiksa: situs masih aktif, setiap klaim didukung halaman yang dirujuk, klaster sah dan tidak bersandar sinyal lemah, integritas screenshot, dan **verifikasi efek** — status blokir/indeks/penghapusan app dibandingkan dengan status awal.

Klaim yang tidak bisa direproduksi tidak akan bertahan, sekalipun terlihat meyakinkan di PDF. Sebaliknya, klaim sederhana yang bisa direproduksi lolos tanpa perlu bahasa yang bagus.

## Kalender (WIB)

Submit dibuka **5 Des 00.00** dan tutup **6 Des 00.00** — jendelanya hanya 24 jam, tanpa perpanjangan. Audit 6-14 Des. Pengumuman **14 Des 00.00**.

## Hadiah

Juara 1 Rp 7 juta + $1.000 · Juara 2 Rp 5 juta + $750 · Juara 3 Rp 3 juta + $500. Dibagi rata ke anggota tim. Tiga tim teratas wajib menyerahkan write-up; hadiah bisa ditahan sampai kewajiban itu dipenuhi.

## Pelaporan

Setiap klaim harus punya bukti yang bisa diambil ulang panitia: URL akhir, status HTTP, kutipan yang benar-benar ada di respons mentah, dan halaman dossier yang mendukungnya. Bedakan tegas antara apa yang **diamati** dan apa yang **disimpulkan**. Kalau sebuah bagian sengaja tidak dikerjakan, tulis di `notDone` — itu membuat audit tahu batas laporan, bukan mengira ada yang disembunyikan.
