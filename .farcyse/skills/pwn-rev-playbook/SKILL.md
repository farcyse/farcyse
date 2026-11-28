---
name: pwn-rev-playbook
description: Inventarisasi mitigasi ELF dan petakan alur fungsi dari simbol, string, dan disassembly statis soal Pwn atau Reverse.
---

# Analisis Statis Pwn dan Reverse

1. Rekam SHA-256 dan keluaran `file sample`. Pilih disassembler sesuai format, arsitektur, dan endianness. Untuk ELF, cocokkan dengan `readelf -hW sample`.
2. Periksa segmen dengan `readelf -lW sample` dan dynamic tags dengan `readelf -dW sample`. Catat izin GNU_STACK, segmen GNU_RELRO, dan tanda BIND_NOW/NOW. Kehadiran GNU_RELRO saja belum menetapkan full RELRO. Untuk PIE, bedakan executable dan shared library sebelum menafsirkan tipe DYN.
3. Gunakan `strings -a -t x sample` untuk menemukan teks diagnostik dan `readelf -sW sample` untuk inventaris simbol. Impor stack-check merupakan petunjuk canary pada sebagian kode. Offset dari strings adalah offset file. Cocokkan offset ke section sebelum mencarinya dalam disassembly.
4. Baca fungsi terkait di `objdump -d sample` atau ekspor decompiler. Mulai dari pemanggil fungsi pembaca input. Catat pemeriksaan panjang, cabang validasi, serta kondisi yang membawa alur ke pesan hasil. Pisahkan nama simbol asli dari nama yang diberikan analis.

## Exit-Code-First Decoy Verification

Saat memverifikasi kandidat flag/decoy, cek **exit code dulu** sebelum mempercayai stdout/stderr atau string "success". Jalankan biner/skrip, tangkap exit status, lalu baru inspeksi output. Exit code 0 bukan bukti flag benar, tetapi exit code non-zero atau crash adalah sinyal kuat decoy/jalur salah. Jangan tandai solved hanya karena output terlihat meyakinkan.

## 0-Solve Budget Gate Before Full Inversion

Sebelum full hash/SMT/constraint inversion yang mahal, tetapkan budget gate: jika belum ada solve parsial, primitive yang teridentifikasi jelas, atau kendala yang cukup sempit, jangan commit ke inversion penuh. Mulai dari observasi murah (I/O, format, konstanta, ukuran key/state, single-step trace). Lanjut ke inversion penuh hanya bila ada bukti bahwa ruang pencarian cukup kecil atau ada oracle yang memvalidasi hipotesis. Saat mendekati batas iterasi/biaya atau 0-solve berat, berhenti dan laporkan `STATUS / BUKTI / BLOCKER / NEXT` dengan estimasi biaya/risiko.

Verifikasi biner asli dijalankan di WSL (`kali_tmux`) sebagai default, bukan di host, agar toolchain Linux tersedia.

Jika `pwntools` atau `readelf` tidak ada di host, jangan menyuruh memasangnya; pakai fallback `objdump` + `struct`. Header ELF (kelas, endianness, arsitektur) bisa dibaca langsung dari 64 byte pertama:

```python
import struct

with open("sample", "rb") as f:
    header = f.read(64)
if header[:4] != b"\x7fELF":
    raise SystemExit("not an ELF")
bits = 32 if header[4] == 1 else 64
byteorder = "<" if header[5] == 1 else ">"
machine = struct.unpack_from(byteorder + "H", header, 18)[0]
print("bits:", bits, "endian:", "little" if byteorder == "<" else "big", "machine:", machine)
```

Untuk mitigasi dan simbol tanpa `readelf`, gunakan `objdump -f sample` (header), `objdump -p sample` (program/dynamic headers), dan `objdump -t sample` (simbol).

Untuk soal identifikasi ELF saat pwntools tersedia, template berikut membaca metadata tanpa menjalankan biner soal.

```python
import sys
from pwnlib.elf.elf import ELF

elf = ELF(sys.argv[1], checksec=False)
print(elf.arch, elf.bits, elf.endian)
print(elf.checksec())
```

Serahkan tabel fungsi, bukti offset atau alamat virtual, kondisi cabang, dan pemeriksaan proteksi yang bisa dibuktikan dari file. [Referensi ELF pwntools](https://docs.pwntools.com/en/stable/elf/elf.html)

## Flag Integrity & Stop-Rule

Pisahkan flag kandidat dari flag yang sudah `accepted`. Jangan tulis `accepted`/`verified` tanpa mengutip respons API platform yang valid; bila hanya ada kandidat Flag Harvester, tulis status kandidat beserta sumbernya. Setiap klaim teknis harus menyebut offset byte atau alamat virtual.

Stop-Rule: maksimal 2 percobaan gagal per sumber eksternal (host target, Google Drive, mirror). Pada kegagalan struktural, tandai `BLOCKED` + bukti lalu berhenti; jangan retry berulang. Catat setiap jalan buntu di `deadends.md` dengan format `hipotesis -> perintah -> hasil -> kesimpulan`.
