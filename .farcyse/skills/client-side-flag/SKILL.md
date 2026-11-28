---
name: client-side-flag
description: Ekstrak flag dari soal JavaScript/web-game: baca bundle, temukan pola enkripsi, jalankan ulang logika decrypt secara lokal, dan verifikasi terhadap regex flag.
---

# Client-side Flag CTF

Soal web-game atau single-page app sering menyimpan logika decrypt flag di bundle JavaScript sisi klien. Tujuannya: ambil bundle, temukan jalur decrypt, dan jalankan ulang secara lokal tanpa menebak.

1. Simpan bundle asli dan catat lokasinya. Unduh aset statis (`app.js`, `main.js`, chunk yang di-muat `import()`) lewat browser atau salin dari lampiran. Simpan juga `index.html` dan service worker bila ada, karena kunci bisa tertanam di sana.
2. Grep pola penyimpanan dan kripto pada bundle. Pisahkan pola yang benar-benar ada dari dugaan:
   - `ENCRYPTED_FLAG`, `encryptedFlag`, `ciphertext` — data flag terenkripsi.
   - `AES.decrypt`, `CryptoJS.AES.decrypt`, `crypto.subtle.decrypt` — pemanggilan dekripsi.
   - `atob`, `btoa`, `base64` — encoding lapisan.
   - `crypto.subtle.importKey`, `deriveBits`, `PBKDF2`, `digest` — derivasi kunci WebCrypto.
   - `Salted__` — ciphertext OpenSSL (EVP_BytesToKey, biasanya AES-256-CBC dari `openssl enc`).
3. Telusuri state/stage. Banyak soal memecah kunci atau flag ke beberapa level yang dibuka berurutan. Ekstrak objek konfigurasi, array level, atau variabel `stage` dengan menjalankan modul dalam Node VM (`vm.runInNewContext`) alih-alih mengeksekusi di browser. Sandbox `window`, `document`, dan `localStorage` dengan stub yang mencatat akses.
4. Uji derivasi kunci umum secara lokal: `SHA256(password)`, `MD5(password)`, `PBKDF2(password, salt, iterasi)`, dan `EVP_BytesToKey` (turunan MD5) ketika ciphertext diawali `Salted__`. Cocokkan panjang kunci/IV dengan mode (AES-128 vs AES-256) sebelum mendekripsi.
5. Dekripsi sesuai jalur yang ditemukan:
   - OpenSSL (`Salted__` + EVP_BytesToKey): ekstrak salt 8 byte, turunkan kunci+IV, dekripsi AES-256-CBC.
   - WebCrypto (`crypto.subtle`): salin algoritma persis (`AES-CBC`, `AES-GCM`, `AES-CTR`), IV/nonce, dan associated data; jangan mengubah urutan byte.
   - CryptoJS: samakan opsi `mode`, `padding`, dan format kunci (`WordArray`/`enc.Utf8`/`enc.Hex`).
6. Verifikasi hasil terhadap regex flag lomba (mis. `CTF\{[^}]+\}`). Catat plaintext perantara sebelum menafsirkan sebagai UTF-8 atau flag. Simpan skrip solver, perintah reproduksi, dan output terukur.

Contoh dekripsi OpenSSL (`Salted__` + EVP_BytesToKey) dengan PyCryptodome:

```python
from Crypto.Hash import MD5
from Crypto.Cipher import AES

def evp_bytes_to_key(password: bytes, salt: bytes, key_len=32, iv_len=16):
    d = b""
    out = b""
    while len(out) < key_len + iv_len:
        d = MD5.new(d + password + salt).digest()
        out += d
    return out[:key_len], out[key_len:key_len + iv_len]

def buka_openssl(data: bytes, password: str):
    assert data[:8] == b"Salted__"
    key, iv = evp_bytes_to_key(password.encode(), data[8:16])
    return AES.new(key, AES.MODE_CBC, iv).decrypt(data[16:])
```

## Flag Integrity & Stop-Rule

Pisahkan flag kandidat dari flag yang sudah `accepted`. Jangan tulis `accepted`/`verified` tanpa mengutip respons API platform yang valid; bila hanya ada kandidat Flag Harvester, tulis status kandidat beserta sumbernya. Setiap klaim teknis harus menyebut `path:line` pada bundle atau output solver yang terukur.

Stop-Rule: maksimal 2 percobaan gagal per sumber eksternal (host target, Google Drive, mirror). Pada kegagalan struktural, tandai `BLOCKED` + bukti lalu berhenti; jangan retry berulang. Catat setiap jalan buntu di `deadends.md` dengan format `hipotesis -> perintah -> hasil -> kesimpulan`.
