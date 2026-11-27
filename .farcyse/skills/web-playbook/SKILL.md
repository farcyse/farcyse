---
name: web-playbook
description: Petakan endpoint dan tinjau kontrol keamanan web dari HAR, respons HTTP, serta source soal yang tersedia.
---

# Analisis Web CTF

1. Pilih satu alur pengguna di HAR. Catat nomor entri, metode, path, status, redirect, tipe konten, dan peran pengguna jika diketahui. Buang nilai token dari catatan. Bedakan header request dan response, terutama `Cookie` dan `Set-Cookie`.
2. Inventarisasi nama cookie, cakupan Domain/Path, serta atribut Secure, HttpOnly, dan SameSite. Untuk JWT bertanda tangan, baca header dan klaim secara lokal. Catat alg, iss, aud, exp, dan bukti verifikasi di sisi server. Klaim yang berhasil didekode masih merupakan pernyataan pengirim.
3. Telusuri form action, pemanggilan fetch, dan definisi route pada source yang disediakan. Susun tabel metode, path, handler, kontrol akses, dan rujukan file/baris. Tandai endpoint yang hanya terlihat dalam source agar jelas mana yang juga diamati di HAR.
4. Ikuti satu nilai masukan dari handler ke operasi yang menggunakannya. Untuk SQLi periksa parameter binding. Untuk SSTI bedakan data template dan sumber template. Untuk LFI periksa batas direktori setelah resolusi path. Untuk IDOR cari pemeriksaan kepemilikan objek. Untuk SSRF tinjau pembatasan tujuan permintaan keluar dan penanganan redirect.
5. Jika ada transkrip curl atau laporan ffuf/sqlmap dari panitia, cocokkan temuannya dengan source atau entri HAR. Respons 200 bisa berasal dari halaman fallback yang sama untuk banyak path. Catat bukti yang diperlukan sebelum menaikkan dugaan menjadi temuan.

Untuk HAR yang sudah disalin ke container, contoh inspeksi lokal lewat `kali_tmux` adalah `jq '.log.entries | group_by(.response.status) | map({status: .[0].response.status, jumlah: length})' /workspace/artifacts/rekaman.har`. Laporkan satu temuan per baris dengan lokasi bukti, kontrol yang diamati, dan tingkat kepastian.
