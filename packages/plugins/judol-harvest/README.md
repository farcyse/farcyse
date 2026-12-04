# Judol Harvest

Plugin OpenCode/FarCyse untuk lomba **Hackathon Berantas Web Ilegal** ([imphnen.dev/hackaton-anti-judol](https://imphnen.dev/hackaton-anti-judol)).

Lomba ini bukan lomba ngoding. Setiap entri yang dinilai **Valid** panitia bernilai **1 poin**, dinilai manual, dan duplikat dihitung dari **bentuk catat** yang dinormalisasi. Jadi yang menentukan menang adalah panjang dan kebersihan daftar kandidat, bukan kerumitan pipeline.

Plugin ini membantu tiga hal: menormalkan URL sesuai aturan panitia, mengumpulkan kandidat dari daftar blokir publik, dan memeriksa apakah kandidat masih hidup — semuanya read-only.

## Pasang

```sh
farcyse plugin add @farcyse/plugin-judol-harvest
```

Plugin ini membawa skill `judol-harvest` yang berisi aturan lomba dan tabel bentuk catat, jadi aturan ikut terpasang bersama plugin.

## Yang disediakan

### Tool

| Tool | Kegunaan |
| --- | --- |
| `judol_normalize` | Normalisasi dan validasi URL memakai aturan bentuk catat panitia. Deteksi duplikat terhadap ledger lokal. |
| `judol_harvest` | Catat URL kandidat ke ledger, dengan normalisasi dan dedup. |
| `judol_import` | Impor daftar dari file teks, CSV, atau hosts-file. |
| `judol_blocklist` | Baca daftar blokir publik (TrustPositif/Komdigi, hosts-file, daftar domain). |
| `judol_probe` | Periksa satu halaman: status HTTP, judul, keadaan halaman, skor indikasi judol, bahasa. |
| `judol_report` | Tandai status, ekspor `daftar-submit.txt`, ringkasan, dan `laporan.html`. |

### Command

```sh
/judol-scan                 # periksa antrean: GET read-only, 6 paralel
/judol-scan --limit 50      # batasi jumlah
/judol-scan --force         # periksa ulang yang sudah punya skor
/judol-scan --since 7d      # periksa ulang yang terakhir dicek sebelum 7 hari
/judol-scan --browser       # paksa semua lewat Lightpanda
/judol-import daftar.txt    # impor dari file
```

## Kenapa ada pemeriksaan "keadaan halaman"

Pengukuran nyata pada sampel daftar blokir publik menunjukkan banyak domain menjawab HTTP 200 tetapi isinya bukan situs judol aktif:

| Keadaan | Arti |
| --- | --- |
| `active` | Halaman berisi konten nyata. Hanya ini yang layak submit. |
| `parked` | Halaman parkir (domain dijual, GoDaddy/Afternic/Sedo). 0 poin. |
| `blocked` | Blokir wilayah atau access denied. 0 poin. |
| `empty` | Cangkang kosong; isi dirender lewat JavaScript. Bisa dibaca ulang dengan Lightpanda. |

Tanpa pembedaan ini, daftar submit akan penuh link 0 poin dan menghabiskan jatah submit. Pada pengukuran, `svip903.com`, `008a129.com`, dan `cambodiacasinoguide.com` semuanya HTTP 200 tetapi ternyata halaman parkir.

## Lightpanda

Lightpanda dipakai untuk satu hal: halaman yang GET biasa hanya lihat sebagai cangkang kosong. Ini jalur kedua, bukan pengganti GET biasa.

Pada sampel 200 domain, 44 halaman adalah cangkang kosong menurut GET biasa, dan Lightpanda memulihkan **24 dari 44 (55%)** — 18 jadi aktif, 6 ternyata parkir/blokir, 1 tetap gagal. GET biasa sudah benar untuk 80% sisanya dengan biaya jauh lebih murah (0,3 detik vs 1,5–2,5 detik per halaman). Karena itu Lightpanda hanya dipanggil untuk cangkang kosong, kecuali `--browser` memaksa.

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

- Hanya GET read-only. Tanpa login, tanpa POST, tanpa fuzz, tanpa brute force, tanpa bypass, tanpa eksploitasi.
- Tidak ada submit otomatis ke form lomba. Submit tetap manual oleh manusia.
- Tidak ada crawler yang menembak situs judol. Yang diperiksa hanya URL yang sudah ada di daftar.
- Skor indikasi hanyalah alat bantu prioritas, bukan penilaian panitia.

## Status data

Skor `0-100` dan skor bahasa `0-1` **tidak dipakai sebagai gerbang keputusan**. Keduanya hanya untuk mengurutkan dan memberi label. Gerbang satu-satunya adalah `kind === "active"`, dan keputusan akhir tetap verifikasi manual.

Pada pengukuran, skor bahasa tidak dapat diandalkan sebagai gerbang: judol Indonesia asli `pokeremas99.com` hanya mendapat 0,1 karena teksnya pendek. Ambang 0,2 akan membuangnya.
