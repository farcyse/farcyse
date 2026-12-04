---
name: judol-harvest
description: Aturan dan alur kerja lomba Hackathon Berantas Web Ilegal (imphnen.dev/hackaton-anti-judol). Pakai saat mengumpulkan, menilai, atau mengekspor kandidat domain judol, pinjol, dan penipuan digital untuk lomba ini.
---

# Panen Kandidat Web Ilegal (IMPHNEN Anti-Judol)

## Apa yang sebenarnya dilombakan

Bukan lomba ngoding. Ini lomba mengumpulkan link: setiap entri yang dinilai **Valid** oleh panitia bernilai **1 poin**, dan tim dengan poin terbanyak menang. Tidak ada cek otomatis; panitia membuka dan menilai satu per satu.

Konsekuensinya: volume yang lolos verifikasi lebih berharga daripada kecanggihan tooling. Jangan bangun pipeline besar; bangun daftar kandidat yang panjang dan bersih.

## Batas keras

- Hanya pengumpulan domain dan informasi lewat jalur sah. **Jangan** login, bypass, fuzz, brute force, eksploitasi, atau menembak form/POST ke situs target. Itu melanggar aturan panitia dan hukum.
- Jangan buka situs judol di browser pribadi tanpa isolasi. Pakai `judol_probe` (GET read-only, tanpa cookie, tanpa eksekusi JS) atau `kali_tmux`.
- Pemblokiran domain adalah kewenangan Komdigi/ISP. Jangan menjanjikan situs akan mati.
- Jangan pernah menempelkan data pribadi, kredensial, atau token ke model "uncensored" pihak ketiga.

## Aturan bentuk catat (penentu duplikat)

Panitia membuang: skema `http`/`https`, awalan `www.`, huruf besar di nama domain, query setelah `?`, fragmen setelah `#`, dan garis miring di akhir.

Yang **tetap** dihitung: path, dan path **peka huruf besar-kecil**.

| Ditulis | Bentuk catat |
| --- | --- |
| `https://www.TokoBudi.id/tokobudi.id` | `tokobudi.id/tokobudi.id` |
| `tokobudi.id` | `tokobudi.id` |
| `http://TOKOBUDI.id/?utm=ig#promo` | `tokobudi.id` |
| `tokobudi.id/produk` | `tokobudi.id/produk` |
| `blog.tokobudi.id` | `blog.tokobudi.id` |

Yang lebih dulu submit memegang link itu. Submit berikutnya dari tim mana pun, termasuk timmu sendiri, langsung **Duplikat = 0 poin**. Karena itu: utamakan **path dalam, subdomain spesifik, dan halaman promo** daripada homepage yang gampang ditebak.

Entri **Ditolak** melepas link, jadi bisa disubmit ulang. Entri **Duplikat** tidak hidup lagi dengan sendirinya.

## Alur kerja

1. `judol_normalize` — cek bentuk catat dan masalah format sebelum menyentuh ledger. Ini mencegah dua entri yang sebenarnya sama.
2. `judol_harvest` — catat kandidat ke ledger lokal. Duplikat internal ditolak di sini, jadi ledger tidak pernah memuat dua bentuk catat yang sama.
3. `judol_import` — impor daftar dari berkas CSV/TSV/teks satu-per-baris, termasuk hosts-file (`0.0.0.0 contoh.com`) atau tempel langsung lewat `text`. Baris bermasalah dilaporkan dengan nomor barisnya, bukan dibuang diam-diam.
4. `judol_probe` — verifikasi satu halaman masih hidup dan ukur indikasi judol (0-100). Redirect ke bentuk catat lain dicatat sebagai alias, karena domain alternatif sering dipakai untuk menghindari pemblokiran. Tambahkan `browser=true` kalau halaman hanya berisi cangkang kosong.
5. `/judol-scan` — periksa seluruh antrean sekaligus (GET read-only, 6 permintaan paralel). `--limit N` membatasi jumlah, `--force` memeriksa ulang yang sudah punya skor, `--since 7d` memeriksa ulang yang terakhir dicek sebelum batas itu (satuan `d`, `h`, `m`, atau tanggal ISO), `--browser` memaksa semua lewat Lightpanda. Tanpa `--browser`, Lightpanda hanya dipakai untuk halaman yang GET biasa lihat sebagai cangkang kosong.
6. Submit manual lewat form panitia. Tool tidak menyubmit apa pun. Kirim dulu yang masuk daftar **siap submit**; link mati, domain parkir, blokir wilayah, dan cangkang kosong tetap 0 poin dan menghabiskan jatah submit.
7. `judol_report` — catat hasil penilaian panitia dengan status `submitted`, `valid`, `duplicate`, atau `rejected`, lalu ekspor `daftar-submit.txt`, `ringkasan.md`, dan `laporan.html`. Ekspor hanya memuat kandidat yang halamannya **aktif**; parkir, blokir wilayah, cangkang kosong, dan link mati dilaporkan terpisah supaya tidak ikut terkirim.

## Membaca daftar blokir publik

`judol_blocklist` membaca berkas atau URL daftar berformat hosts-file (`0.0.0.0 contoh.com`) maupun satu-domain-per-baris. Pakai `preset` untuk sumber yang sudah dikenal: `trustpositif`, `trustpositif-kecil`, atau `blocklistproject`.

**Yang paling penting: TrustPositif.** Itu daftar blokir resmi Kementerian Komunikasi dan Digital (Komdigi) yang dipublikasikan ulang. Preset `trustpositif` berisi **1.571.908 domain judol yang menyasar Indonesia**, dan `trustpositif-kecil` berisi 342.400. Ini sumber paling relevan untuk lomba, jauh di atas daftar internasional.

**Jangan pakai `onlyIndonesian` untuk daftar Indonesia.** Penyaring itu hanya melihat akhiran domain, sedangkan situs judol Indonesia justru kebanyakan memakai `.com` (447.003 dari daftar TrustPositif), `.xyz`, `.site`, `.online`, dan `.shop`. Hanya 0,76% yang berakhiran `.id`. Menyaring `.id` membuang 99% isi yang paling relevan. Penyaring ini hanya berguna untuk daftar internasional yang ingin dibatasi ke domain Indonesia.

Daftar internasional (`blocklistproject`) tetap bisa dipakai, tetapi hanya 0,11% isinya berakhiran `.id` dan sebagian besar menyasar negara lain.

Format impor: kolom dikenali dari header (`url`, `domain`, `link`, `situs`, `alamat`, `website` untuk URL; `notes`, `catatan`, `keterangan`, `sumber`, `source`, `alasan`, `komentar` untuk catatan). Tanpa header, kolom pertama dianggap URL dan sisanya digabung sebagai catatan. Baris kosong dan baris berawalan `#` dilewati.

Host tanpa titik dan TLD (misalnya `baris-rusak` dari CSV salah kolom) ditolak sebagai masalah, bukan dicatat sebagai domain.

Batas **5.000 entri per impor**, karena ledger adalah satu berkas JSON; 1,57 juta entri tidak mungkin ditulis sekaligus. Naikkan `limit` bertahap, probe, submit, lalu tambah lagi.

Skor indikasi 0-100 adalah alat bantu prioritas, bukan penilaian panitia. Sinyal pendukung seperti `transaksi` dan `klaim` juga muncul di situs sah, jadi skor tanpa sinyal inti perjudian ditahan rendah. Jangan pakai skor sebagai bukti tunggal; sebutkan judul halaman dan sinyal yang cocok.

## Seberapa valid data daftar blokir itu

Ini diukur, bukan diperkirakan. Sampel acak 120 domain dari `trustpositif` (`alsyundawy_gambling.txt`, 1.571.908 entri), diperiksa dengan GET biasa:

| Hasil | Jumlah | Persentase |
| --- | --- | --- |
| Gagal DNS/koneksi | 29 | 24,2% |
| HTTP 4xx/5xx | 19 | 15,8% |
| Hidup (HTTP < 400) | 72 | 60,0% |
| — ada sinyal judol | 44 | 61,1% dari yang hidup |
| — skor ≥ 60 | 25 | 34,7% dari yang hidup |
| — teks terbaca ≥ 200 karakter | 46 | 63,9% dari yang hidup |
| — cangkang JS (teks < 200 char) | 25 | 34,7% dari yang hidup |

Artinya: **hanya sekitar 21% isi daftar itu (25 dari 120) yang langsung berguna** sebagai kandidat kuat. Sisanya mati, sudah pindah, atau bukan halaman aktif. Ini normal untuk daftar blokir — daftar itu mencatat apa yang pernah diblokir, bukan apa yang masih hidup hari ini.

### Tiga jenis halaman yang menjawab HTTP 200 tetapi bukan judol

Ini cacat yang paling mahal kalau tidak ditangani: semuanya lolos kalau yang dicek cuma status HTTP, lalu masuk `daftar-submit.txt` dan membuang jatah submit untuk 0 poin.

- **`parked`** — domain parkir. Banyak domain judol yang sudah mati diambil alih registrar; halamannya berbunyi "has expired and is parked free, courtesy of GoDaddy.com". Ini yang paling sering muncul.
- **`blocked`** — blokir wilayah, misalnya "Service is not available in your region due to distribution restrictions" atau halaman "Access Denied".
- **`empty`** — cangkang JS: HTML ada, tetapi hampir tidak ada teks yang bisa dibaca tanpa menjalankan skrip.

Hanya `active` yang masuk daftar submit. Pembedaan ini diuji pada domain nyata: `svip903.com`, `008a129.com`, dan `cambodiacasinoguide.com` semuanya HTTP 200 tetapi parkir, dan sekarang ditolak.

### Bahasa Indonesia bukan gerbang

Daftar ini berlabel "gambling Indonesia", tetapi isinya multi-negara. Dari 72 halaman hidup pada sampel yang sama:

| Relevansi | Jumlah | Persentase |
| --- | --- | --- |
| Indonesia (kata fungsi ID + istilah judi) | 7 | 9,7% |
| Mungkin Melayu | 3 | 4,2% |
| Bukan Indonesia/Melayu | 38 | 52,8% |
| Kosong/tanpa teks | 24 | 33,3% |

Penanda negara lain yang muncul: India (16), Brasil (16), Vietnam (8), lalu Pakistan, Myanmar, Bangladesh, Malaysia, Kamboja, dan Thailand. Judul yang benar-benar terbaca antara lain "777 slots Pakistan players", "mega188 မြန်မာ", dan "SLOTS33 - Trusted Online Casino Malaysia".

Karena itu skor bahasa (`indonesian`, 0-1) dicatat per entri tetapi **tidak dipakai sebagai gerbang**. Diukur pada sampel, sebarannya bimodal dan tidak dapat diandalkan: judol Indonesia asli `pokeremas99.com` hanya mendapat 0,1 karena teksnya pendek. Ambang 0,2 akan membuangnya. Skor ini dipakai untuk **mengurutkan** (Indonesia naik ke atas) dan **memberi label**, sementara keputusan akhir tetap verifikasi manual.

### Lightpanda: browser khusus agent

Lightpanda dipakai untuk satu hal: halaman yang GET biasa hanya lihat sebagai cangkang kosong, karena isinya dirender lewat JavaScript. Ini jalur kedua, bukan pengganti GET biasa.

```bash
judol_probe url="https://contoh.com" browser=true   # paksa satu halaman lewat Lightpanda
/judol-scan                                          # GET biasa dulu, Lightpanda otomatis untuk cangkang kosong
/judol-scan --browser                                # paksa semua kandidat lewat Lightpanda
```

**Kenapa bukan browser untuk semua halaman.** Diukur pada sampel 200 domain: 44 halaman adalah cangkang kosong menurut GET biasa. Lightpanda memulihkan **24 dari 44** (55%): 18 jadi halaman aktif, 6 ternyata parkir/blokir, 1 tetap gagal. Artinya Lightpanda memang bekerja, tetapi GET biasa sudah benar untuk 80% sisanya dengan biaya jauh lebih murah (0,3 detik vs 1,5-2,5 detik per halaman). Karena itu Lightpanda hanya dipanggil untuk cangkang kosong, kecuali `--browser` memaksa.

**Kenapa `--wait-until networkalmostidle`.** Default Lightpanda adalah `load`, yang terlalu awal untuk situs JS. Pada pengukuran, halaman yang sama menghasilkan 231 karakter teks dengan `load` dan 7.397 karakter dengan `networkalmostidle`. Sebelum ini, hasilnya juga tidak deterministik: domain yang sama bisa terbaca 70 lalu 100 pada putaran berbeda. Setelah `networkalmostidle`, tiga putaran berturut-turut memberi hasil identik.

**Batasan yang harus bang tahu.** Lightpanda memulihkan halaman, tetapi isinya kebanyakan bukan sasaran lomba. Dari 18 halaman aktif yang dipulihkan, **0 berbahasa Indonesia** dan hanya 4 yang skornya ≥60. Yang muncul justru situs Thailand, Vietnam, Cina, dan Australia. Jadi Lightpanda menambah kandidat, bukan menambah poin Indonesia.

**Pemasangan.** Lightpanda tidak punya binary Windows. Di Windows, modul ini memanggil binary Linux di dalam WSL:

```bash
wsl --install -d Ubuntu
wsl -d Ubuntu -- bash -lc "mkdir -p ~/.local/bin && curl -sL -o ~/.local/bin/lightpanda https://github.com/lightpanda-io/browser/releases/download/1.0.6/lightpanda-x86_64-linux && chmod +x ~/.local/bin/lightpanda && ~/.local/bin/lightpanda version"
```

Path binary dicari sekali per proses, berurutan: `command -v lightpanda`, `~/.farcyse/bin/lightpanda`, lalu `~/.local/bin/lightpanda`. `~/.farcyse/bin` adalah tempat FarCyse sendiri memasangnya dan tidak masuk `PATH` pada shell non-interaktif, jadi tanpa pemeriksaan itu Lightpanda ada tetapi tidak pernah terpakai — persis bug yang ditemukan saat uji di VPS Linux. Kalau tidak ditemukan, `browserAvailable()` mengembalikan false dan scan otomatis jatuh ke GET biasa — tidak gagal, tetapi juga tidak diam-diam mengaku sudah memakai browser.

Untuk menimpa perintahnya (Docker, path lain, atau Linux asli):

```bash
FARCYSE_LIGHTPANDA_BIN="/usr/local/bin/lightpanda"  # path binary saja, lewati pencarian
FARCYSE_LIGHTPANDA="docker run -i --rm lightpanda/browser"  # seluruh perintah
FARCYSE_WSL_DISTRO="Debian"                        # hanya nama distro WSL
```

Telemetry Lightpanda dimatikan otomatis (`LIGHTPANDA_DISABLE_TELEMETRY=true`), karena alamat yang diperiksa tidak boleh bocor ke pihak ketiga.

### Kesimpulan soal browser

Untuk lomba ini, urutan yang benar: GET biasa dulu untuk semua kandidat, Lightpanda hanya untuk yang cangkang kosong. Itu memberi semua yang bisa diberikan browser tanpa membayar 5-8x biaya waktu untuk halaman yang sudah terbaca.

Satu kerugian yang tetap ada: situs judol yang menyembunyikan kata kunci sampai interaksi pengguna (klik, isi form) tetap tidak terbaca oleh keduanya. Untuk kasus itu, buka manual di browser terisolasi saat verifikasi.

## Menjalankan tanpa command manual

`runner.ts` menjalankan alur yang sama tanpa model dan tanpa slash-command:

```
bun .farcyse/plugin/judol-harvest/runner.ts --status
bun .farcyse/plugin/judol-harvest/runner.ts --preset trustpositif --limit 500 --probe 100
```

Ini jalur yang dipakai automation. Automation bertipe `code` tidak bisa memanggil tool plugin karena tool ini memakai `codemode: false`, dan automation bertipe `prompt` membakar satu panggilan model setiap kali jalan. Runner ini tidak memakai model sama sekali, jadi jadwal per jam tidak menambah biaya token dan tidak berisiko agent mengarang tindakan.

Batas keras tetap sama: hanya GET read-only, tanpa submit otomatis, tanpa login atau bypass. Runner berhenti di penyiapan `daftar-submit.txt` dan `laporan.html`; submit tetap manual oleh manusia.


## Status dan poin

| Status | Arti | Poin |
| --- | --- | --- |
| `candidate` | belum disubmit | 0 |
| `submitted` | menunggu penilaian panitia | belum |
| `valid` | diterima panitia | +1 |
| `duplicate` | sudah dipegang entri lain | 0 |
| `rejected` | ditolak, link dilepas | 0 |

Hanya `valid` yang dihitung. Jangan laporkan poin dari entri yang masih `submitted`.

## Kalender (WIB)

Pendaftaran tutup **Jum 4 Des 00.00**. Submit dibuka **Min 6 Des 00.00** dan tutup **Sen 7 Des 00.00** — jendelanya hanya 24 jam. Verifikasi 7-14 Des. Pemenang **Sen 14 Des 00.00**.

Karena jendela submit hanya 24 jam, kumpulkan dan validasi kandidat **sebelum** 6 Des. Setelah 4 Des tidak bisa membentuk tim baru.

## Hadiah

Juara 1 Rp 7 juta + $1.000 · Juara 2 Rp 5 juta + $750 · Juara 3 Rp 3 juta + $500. Dibagi rata ke anggota tim. Tiga tim teratas wajib menyerahkan write-up; hadiah bisa ditahan sampai kewajiban itu dipenuhi.

## Kualitas kandidat

Indikasi kuat: istilah taruhan (slot, togel, kasino, bandar, jackpot), promo (gacor, maxwin, rtp, scatter, link alternatif), transaksi (withdraw, minimal deposit, qris), nama provider (pragmatic, pg soft, habanero), dan TLD murah (`xyz`, `top`, `vip`, `cc`, `icu`, `sbs`).

Indikasi lemah bukan berarti aman: situs sering menghindari kata kunci di halaman depan. Kalau ragu, catat sebagai `candidate` dengan catatan alasannya, jangan buang.

Keadaan halaman lebih menentukan daripada skor. Halaman `parked`, `blocked`, dan `empty` tidak akan pernah dinilai Valid, sekalipun skornya tinggi.

## Pelaporan

Setiap klaim harus punya bukti: URL akhir, status HTTP, judul halaman, dan sinyal yang cocok. Jangan menulis "valid" atau "diblokir" tanpa menyebut sumbernya. Bedakan tegas antara apa yang diamati dan apa yang disimpulkan.
