---
name: web-playbook
description: Petakan endpoint dan tinjau kontrol keamanan web dari HAR, respons HTTP, serta source soal yang tersedia.
---

# Analisis Web CTF

## §0 Platform Recon

Sebelum menguji endpoint, ekstrak `API_BASE` dari bundle JavaScript yang dimuat halaman target. Cari pola seperti `https://<host>/api/v1`, literal `"/api"`, atau `baseURL` pada definisi fetch/axios. Bedakan error aplikasi dari error edge/CDN:

- `app-404`: aplikasi sendiri mengembalikan 404 untuk route tak dikenal (body khas aplikasi).
- `edge-403`: CDN/edge memblokir akses (body pendek, header `server`/`x-served-by` khas CDN).
- `edge-429`: rate-limit di edge (`Retry-After` ada, body standar edge).
- `edge-400`: permintaan ditolak edge sebelum mencapai aplikasi.

Stop-rule edge: jika edge CDN menormalkan framing respons (semua kesalahan jadi satu halaman yang sama), jangan habiskan waktu membedakan kode status. Laporkan bahwa respons dinormalisasi edge lalu beralih ke pendekatan lain, dan catat temuan itu di `deadends.md`.

1. Pilih satu alur pengguna di HAR. Catat nomor entri, metode, path, status, redirect, tipe konten, dan peran pengguna jika diketahui. Buang nilai token dari catatan. Bedakan header request dan response, terutama `Cookie` dan `Set-Cookie`.
2. Inventarisasi nama cookie, cakupan Domain/Path, serta atribut Secure, HttpOnly, dan SameSite. Untuk JWT bertanda tangan, baca header dan klaim secara lokal. Catat alg, iss, aud, exp, dan bukti verifikasi di sisi server. Klaim yang berhasil didekode masih merupakan pernyataan pengirim.
3. Telusuri form action, pemanggilan fetch, dan definisi route pada source yang disediakan. Susun tabel metode, path, handler, kontrol akses, dan rujukan file/baris. Tandai endpoint yang hanya terlihat dalam source agar jelas mana yang juga diamati di HAR.
4. Ikuti satu nilai masukan dari handler ke operasi yang menggunakannya. Untuk SQLi periksa parameter binding. Untuk SSTI bedakan data template dan sumber template. Untuk LFI periksa batas direktori setelah resolusi path. Untuk IDOR cari pemeriksaan kepemilikan objek. Untuk SSRF tinjau pembatasan tujuan permintaan keluar dan penanganan redirect.
5. Jika ada transkrip curl atau laporan ffuf/sqlmap dari panitia, cocokkan temuannya dengan source atau entri HAR. Respons 200 bisa berasal dari halaman fallback yang sama untuk banyak path. Catat bukti yang diperlukan sebelum menaikkan dugaan menjadi temuan.

Untuk HAR yang sudah disalin ke container, contoh inspeksi lokal lewat `kali_tmux` adalah `jq '.log.entries | group_by(.response.status) | map({status: .[0].response.status, jumlah: length})' /workspace/artifacts/rekaman.har`. Laporkan satu temuan per baris dengan lokasi bukti, kontrol yang diamati, dan tingkat kepastian.

## Flag Integrity & Stop-Rule

Pisahkan flag kandidat dari flag yang sudah `accepted`. Jangan tulis `accepted`/`verified` tanpa mengutip respons API platform yang valid; bila hanya ada kandidat Flag Harvester, tulis status kandidat beserta sumbernya. Setiap klaim teknis harus menyebut `path:line` atau nomor entri HAR.

Stop-Rule: maksimal 2 percobaan gagal per sumber eksternal (host target, Google Drive, mirror). Pada kegagalan struktural, tandai `BLOCKED` + bukti lalu berhenti; jangan retry berulang. Catat setiap jalan buntu di `deadends.md` dengan format `hipotesis -> perintah -> hasil -> kesimpulan`.
