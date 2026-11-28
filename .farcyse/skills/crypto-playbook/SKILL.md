---
name: crypto-playbook
description: Kenali representasi data puzzle kriptografi, audit parameter RSA/AES/XOR/PRNG, dan verifikasi hasil solver lokal.
---

# Analisis Kriptografi CTF

1. Simpan input asli. Catat alfabet, padding, dan panjang sebelum serta sesudah setiap transformasi. Uji hipotesis hex atau Base64 dengan decoder ketat dan encode ulang menggunakan konvensi soal. Hasil yang tampak seperti teks merupakan petunjuk awal.
2. Inventarisasi parameter yang benar-benar diketahui. Untuk RSA, catat panjang bit modulus, eksponen, urutan byte, serta skema padding dari source. Untuk AES, pisahkan mode, kunci, IV/nonce, ciphertext, associated data, dan tag. Periksa panjang serta penggunaan ulang nonce pada kunci yang sama.
3. Untuk XOR dengan kunci yang disediakan, catat panjang kunci, posisi awal, dan apakah indeks kunci direset setiap record. Uji decoder dengan pasangan byte yang diketahui. Untuk PRNG, catat implementasi, versi, seed yang diberikan, dan urutan pengambilan sampel. Bandingkan beberapa keluaran berturut-turut dengan fixture.
4. Tulis solver sebagai fungsi atas byte. Uji satu fixture kecil dengan hasil referensi sebelum memakai input soal. Simpan perintah reproduksi dan hasil uji. Gunakan pemeriksaan integritas dari format soal bila tersedia.

Contoh fungsi PyCryptodome untuk soal AES-GCM yang menyediakan kunci dan tag 16 byte. Semua argumen berupa byte. Salah satu perubahan pada ciphertext, tag, atau associated data harus membuat verifikasi gagal.

```python
from Crypto.Cipher import AES

def buka_gcm(key, nonce, ciphertext, tag, aad=b""):
    cipher = AES.new(key, AES.MODE_GCM, nonce=nonce)
    cipher.update(aad)
    return cipher.decrypt_and_verify(ciphertext, tag)
```

Catat hasil verifikasi sebelum menafsirkan plaintext sebagai UTF-8 atau flag. [Dokumentasi PyCryptodome](https://www.pycryptodome.org/)

## Flag Integrity & Stop-Rule

Pisahkan flag kandidat dari flag yang sudah `accepted`. Jangan tulis `accepted`/`verified` tanpa mengutip respons API platform yang valid; bila hanya ada kandidat Flag Harvester, tulis status kandidat beserta sumbernya. Setiap klaim teknis harus menyebut `path:line` atau hasil solver yang terukur.

Stop-Rule: maksimal 2 percobaan gagal per sumber eksternal (host target, Google Drive, mirror). Pada kegagalan struktural, tandai `BLOCKED` + bukti lalu berhenti; jangan retry berulang. Catat setiap jalan buntu di `deadends.md` dengan format `hipotesis -> perintah -> hasil -> kesimpulan`.
