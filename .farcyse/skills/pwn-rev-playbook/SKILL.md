---
name: pwn-rev-playbook
description: Inventarisasi mitigasi ELF dan petakan alur fungsi dari simbol, string, dan disassembly statis soal Pwn atau Reverse.
---

# Analisis Statis Pwn dan Reverse

1. Rekam SHA-256 dan keluaran `file sample`. Pilih disassembler sesuai format, arsitektur, dan endianness. Untuk ELF, cocokkan dengan `readelf -hW sample`.
2. Periksa segmen dengan `readelf -lW sample` dan dynamic tags dengan `readelf -dW sample`. Catat izin GNU_STACK, segmen GNU_RELRO, dan tanda BIND_NOW/NOW. Kehadiran GNU_RELRO saja belum menetapkan full RELRO. Untuk PIE, bedakan executable dan shared library sebelum menafsirkan tipe DYN.
3. Gunakan `strings -a -t x sample` untuk menemukan teks diagnostik dan `readelf -sW sample` untuk inventaris simbol. Impor stack-check merupakan petunjuk canary pada sebagian kode. Offset dari strings adalah offset file. Cocokkan offset ke section sebelum mencarinya dalam disassembly.
4. Baca fungsi terkait di `objdump -d sample` atau ekspor decompiler. Mulai dari pemanggil fungsi pembaca input. Catat pemeriksaan panjang, cabang validasi, serta kondisi yang membawa alur ke pesan hasil. Pisahkan nama simbol asli dari nama yang diberikan analis.

Untuk soal identifikasi ELF, template Python berikut membaca metadata melalui pwntools tanpa menjalankan biner soal.

```python
import sys
from pwnlib.elf.elf import ELF

elf = ELF(sys.argv[1], checksec=False)
print(elf.arch, elf.bits, elf.endian)
print(elf.checksec())
```

Serahkan tabel fungsi, bukti offset atau alamat virtual, kondisi cabang, dan pemeriksaan proteksi yang bisa dibuktikan dari file. [Referensi ELF pwntools](https://docs.pwntools.com/en/stable/elf/elf.html)
