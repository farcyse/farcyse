# Judol Harvest

Plugin OpenCode/FarCyse untuk **Hackathon 303 "Berantas Web Ilegal di Indo"** (IMPHNEN).

Lomba ini bukan lomba menghitung link. Satu submission = **satu seed domain** + `claims.json` + **satu** `dossier.pdf`. Yang dinilai adalah kualitas bukti di dossier itu: skala 1–5 per item, **cap 20 poin per klaster**, maksimal 4 klaster dihitung penuh. Jadi menumpuk klaim tipis tidak menambah nilai — kedalaman yang menang.

Plugin ini menggarap satu seed domain sampai siap submit: ambil bukti identitas, validasi klaster, ekstrak instrumen pembayaran, periksa path terbuka, susun `claims.json` + `dossier.pdf`, lalu periksa kelayakannya sebelum dikirim. Semuanya read-only.

## Pasang

```sh
farcyse plugin add @farcyse/plugin-judol-harvest
```

Plugin ini membawa skill `judol-harvest` yang berisi aturan lomba lengkap: katalog `item_code`, aturan cap, sinyal klaster kuat vs lemah, dan disiplin submit.

## Yang disediakan

### Tool inti (alur dossier)

| Tool | Kegunaan |
| --- | --- |
| `judol_recon` | Header HTTP, IP (A/AAAA), ASN, NS, MX, registrar, sidik jari sertifikat TLS, favicon mmh3, ID pelacak, rantai redirect. Mengisi `EVID_ACTIVE`, `EVID_FINGERPRINT`, `ADS_*`. |
| `judol_cluster` | Kelompokkan domain memakai sinyal yang diakui handbook, lalu hitung `KLASTER_*` yang benar-benar didukung. |
| `judol_payments` | Ekstrak rekening bank, e-wallet, QRIS/NMID, dan virtual account dari halaman deposit publik (`PAY_*`, 4 poin per instrumen). |
| `judol_deep` | 18 probe GET tetap ke path terbuka: `.git`, `.env`, log, sourcemap, directory listing, backup `.sql`, phpMyAdmin, APK. |
| `judol_score` | Simulasi skor panitia: cap 20/klaster, ×0,5 untuk klaster ke-5+, poin 5 butuh penyangga, JURI butuh AUTO, `ACT_*` diambil tertinggi. |
| `judol_case` | Isi bagian yang hanya bisa diisi manusia: submission ID, tim, `found_at`, kata kunci, nomor tiket abuse, `notDone`. |
| `judol_ai` | Panggil DeepSeek Uncensored via Netra, dan catat pemakaiannya untuk `ai_used` (wajib, Bagian 4.2). |
| `judol_dossier` | Hasilkan `dossier.pdf` + `claims.json`, dengan `evidence_page` dihitung dari tata letak PDF sebenarnya. |

### Tool penyaring kandidat

| Tool | Kegunaan |
| --- | --- |
| `judol_normalize` | Normalisasi dan validasi URL memakai aturan bentuk catat panitia. |
| `judol_harvest` | Catat URL kandidat ke ledger, dengan normalisasi dan dedup. |
| `judol_import` | Impor daftar dari file teks, CSV, atau hosts-file. |
| `judol_blocklist` | Baca daftar blokir publik (TrustPositif/Komdigi, hosts-file, daftar domain). |
| `judol_probe` | Periksa satu halaman: status HTTP, judul, keadaan halaman, skor indikasi judol, bahasa. |
| `judol_report` | Tandai status, ekspor daftar kandidat dan ringkasan. |

Ledger di tool penyaring adalah alat **memilih seed**, bukan bentuk submission. Jumlah entri `valid` di ledger bukan poin lomba.

### Command

```sh
/judol-scan                 # periksa antrean: GET read-only, 6 paralel
/judol-scan --limit 50      # batasi jumlah
/judol-scan --force         # periksa ulang yang sudah punya skor
/judol-scan --since 7d      # periksa ulang yang terakhir dicek sebelum 7 hari
/judol-scan --browser       # paksa semua lewat Lightpanda
/judol-import daftar.txt    # impor dari file
```

## Dossier: kenapa nomor halaman dihitung, bukan ditebak

Panitia mencocokkan setiap `item_code` dengan `evidence_page` yang dirujuk, lalu mengambil ulang domainnya sendiri (Bagian 6.3). Nomor yang meleset satu halaman membuat klaim itu tidak terbukti.

Karena itu `judol_dossier` menyusun tata letak PDF lebih dulu, mencatat di halaman mana setiap bagian benar-benar mendarat, lalu menulis `claims.json` dari hasil itu. Karena blok `claims.json` di halaman 2 bergantung pada nomor halaman dan nomor halaman bergantung pada isi blok itu, dokumen dirender **dua kali**; `stable` bernilai `true` bila kedua lintas menghasilkan tata letak identik.

Setiap bagian bukti mencetak kode `item_code`-nya di bawah judul, sehingga pemeriksa bisa mencocokkan klaim dengan halaman tanpa menebak.

PDF ditulis oleh penulis PDF minimal di `pdf.ts` memakai font standar Helvetica/Courier. Ini menjamin **text layer** (syarat Bagian 5.2) tanpa menyematkan berkas font, dan ukurannya jauh di bawah batas 25 MB.

## Sinyal klaster: kuat vs lemah

Aturan yang paling sering menggugurkan klaim. Bagian 6.3 butir 4 menguji independensi sinyal, dan sinyal lemah tidak diterima sebagai bukti tunggal.

- **Kuat:** favicon mmh3, ID pelacak, sidik jari sertifikat TLS, sertifikat APK, kemiripan konten, pola nama domain.
- **Lemah:** NS pair, IP, ASN.

Sidik jari sertifikat dipakai, bukan daftar nama SAN: nama SAN hampir selalu berisi domain itu sendiri, jadi dua domain berbeda tidak mungkin berbagi nilai itu dan sinyalnya tidak pernah menyatukan apa pun. Dua domain yang menyajikan sertifikat yang sama hampir pasti satu operator, dan panitia bisa memeriksanya dengan `openssl s_client`.

Dua domain yang hanya berbagi NS Cloudflare atau satu IP **bukan** klaster, dan dua sinyal lemah tidak saling menguatkan. `judol_cluster` menolak membentuk klaster yang tidak punya minimal satu sinyal kuat. Subdomain dilipat ke domain terdaftar sebelum dihitung.

## Kenapa ada pemeriksaan "keadaan halaman"

Banyak domain dalam daftar blokir menjawab HTTP 200 tetapi isinya bukan situs judol aktif:

| Keadaan | Arti |
| --- | --- |
| `active` | Halaman berisi konten nyata. Hanya ini yang layak jadi seed. |
| `parked` | Halaman parkir (domain dijual, GoDaddy/Afternic/Sedo). |
| `blocked` | Blokir wilayah atau access denied. |
| `empty` | Cangkang kosong; isi dirender lewat JavaScript. Bisa dibaca ulang dengan Lightpanda. |

Pada pengukuran, `svip903.com`, `008a129.com`, dan `cambodiacasinoguide.com` semuanya HTTP 200 tetapi ternyata halaman parkir. Massal me-report domain seperti ini berujung `[KOREKSI] −2` per domain.

## Lightpanda

Lightpanda dipakai untuk satu hal: halaman yang GET biasa hanya lihat sebagai cangkang kosong. Ini jalur kedua, bukan pengganti GET biasa.

Pada sampel 200 domain, 44 halaman adalah cangkang kosong menurut GET biasa, dan Lightpanda memulihkan **24 dari 44 (55%)** — 18 jadi aktif, 6 ternyata parkir/blokir, 1 tetap gagal. GET biasa sudah benar untuk 80% sisanya dengan biaya jauh lebih murah (0,3 detik vs 1,5–2,5 detik per halaman).

Lightpanda tidak punya binary Windows. Di Windows, plugin memanggil binary Linux di dalam WSL:

```sh
wsl --install -d Ubuntu
wsl -d Ubuntu -- bash -lc "mkdir -p ~/.local/bin && curl -sL -o ~/.local/bin/lightpanda https://github.com/lightpanda-io/browser/releases/download/1.0.6/lightpanda-x86_64-linux && chmod +x ~/.local/bin/lightpanda && ~/.local/bin/lightpanda version"
```

Di Linux — termasuk VPS — tidak perlu pembungkus apa pun. Plugin mencari binary di tiga tempat berurutan: `PATH`, `~/.farcyse/bin/lightpanda` (tempat FarCyse sendiri memasangnya), lalu `~/.local/bin/lightpanda`. `~/.farcyse/bin` sengaja diperiksa karena direktori itu tidak masuk `PATH` pada shell non-interaktif, sehingga `command -v lightpanda` saja akan melewatkannya.

```sh
farcyse doctor        # baris Lightpanda menunjukkan path yang dipakai
```

Kalau Lightpanda tidak tersedia, scan otomatis jatuh ke GET biasa dan memberi tahu — tidak gagal diam-diam. `FARCYSE_LIGHTPANDA_BIN` menunjuk path tertentu dan melewati pencarian; `FARCYSE_LIGHTPANDA` mengganti seluruh pembungkus perintah (misalnya `docker run -i --rm lightpanda/browser`).

Telemetry Lightpanda dimatikan otomatis (`LIGHTPANDA_DISABLE_TELEMETRY=true`), karena alamat yang diperiksa tidak boleh bocor ke pihak ketiga.

## Batas keras

- Hanya GET read-only. Tanpa login, tanpa POST ke target, tanpa fuzz/wordlist, tanpa brute force, tanpa bypass, tanpa SQLi/RCE.
- `DEEP_WRITE` **tidak diotomatiskan**: mengubah situs pihak ketiga di luar batas, dan handbook mewajibkannya dikembalikan. Klaim itu hanya manual, dengan bukti before-after.
- Tidak ada submit otomatis ke dashboard lomba. Submit tetap manual oleh manusia.
- Tidak ada crawler yang menembak situs judol. Yang diperiksa hanya URL yang sudah ada di daftar atau seed yang dipilih.
- AI tidak menentukan skor. `judol_ai` mencatat setiap panggilan supaya `ai_used` jujur; verifikasi tetap manual.

## Status data

Skor `0-100` dan skor bahasa `0-1` **tidak dipakai sebagai gerbang keputusan**. Keduanya hanya untuk mengurutkan dan memberi label. Gerbang satu-satunya adalah `kind === "active"`, dan keputusan akhir tetap verifikasi manual.

Pada pengukuran, skor bahasa tidak dapat diandalkan sebagai gerbang: judol Indonesia asli `pokeremas99.com` hanya mendapat 0,1 karena teksnya pendek. Ambang 0,2 akan membuangnya.
