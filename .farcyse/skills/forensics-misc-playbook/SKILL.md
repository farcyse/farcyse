---
name: forensics-misc-playbook
description: Telusuri bukti pada file rusak, media steganografi, capture jaringan, dan sumber OSINT dengan mencatat asal setiap artefak turunan.
---

# Forensik, Steganografi, dan OSINT

1. Catat ukuran dan SHA-256 asli. Kerjakan salinan dengan nama baru. Untuk setiap turunan, simpan hash induk, offset, panjang, dan operasi yang menghasilkan file itu.
2. Bandingkan hasil `file`, magic bytes, dan struktur internal. Jika header rusak, cari pembanding dari format dan varian yang sama. Ubah hanya byte yang didukung bukti pada salinan. Catat offset dan hex sebelum/sesudah, lalu periksa struktur hingga akhir file serta checksum internal bila ada.
3. Baca metadata dengan `exiftool -a -G1 -s gambar.jpg`. Bedakan waktu kamera, waktu modifikasi, dan zona waktu yang benar-benar terekam. Untuk steganografi, periksa kanal warna/alpha dan data setelah penanda akhir format. Gunakan `binwalk gambar.jpg` untuk mencari kandidat kontainer. Validasi batas awal dan panjang dari struktur kontainer sebelum menyalin rentang byte ke file turunan.
4. Untuk PCAP, mulai dari hierarki protokol. Contoh perintah lokal untuk `kali_tmux` adalah `tshark -n -r /workspace/artifacts/rekaman.pcapng -q -z io,phs`. Setelah memilih aliran, catat nomor frame, waktu, pasangan endpoint, dan celah capture. Simpan hash objek yang diekspor beserta frame pendukungnya. [Manual TShark](https://www.wireshark.org/docs/man-pages/tshark.html)
5. Untuk OSINT, hubungkan satu klaim dengan URL publik, tanggal observasi, dan kutipan atau ciri visual yang relevan. Periksa apakah sumber kedua independen atau sekadar mengutip sumber pertama. Cantumkan konflik waktu, lokasi, atau atribusi yang masih terbuka.

Serahkan daftar artefak turunan dan rujukan yang cukup untuk menemukan kembali byte, frame, atau sumber publik yang mendukung kesimpulan.
