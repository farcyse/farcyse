# Distribusi FarCyse lewat npm

Rilis publik memakai `@farcyse/cli` dan paket biner platform dengan versi yang sama di npmjs.com.

## Untuk tim

Pasang Node.js dengan npm dan Bun 1.4.4 atau lebih baru. Untuk instalasi pertama, jalankan:

```sh
npm install -g @farcyse/cli
farcyse --version
```

Di direktori proyek, jalankan `farcyse init` untuk menyalin konfigurasi tim, file Docker Kali, skrip sinkronisasi CTFd, dan enam SOP CTF ke `.farcyse/skills/`. FarCyse membaca SOP dari `SKILL.md` di setiap subdirektori skill. Perintah ini juga membuat `.farcyse/inbox` dan `.farcyse/artifacts`. Jalankan lagi untuk melengkapi file yang hilang. Gunakan `farcyse init --force` jika ingin mengganti seluruh file template dengan versi dari CLI yang terpasang.

Untuk memperbarui ke rilis terbaru, jalankan:

```sh
npm install -g @farcyse/cli@latest
```

Paket publik dapat diunduh tanpa login npm. npm memilih biner yang cocok dengan platform. Launcher mengekstraknya secara lokal dan memverifikasi SHA-256. Preset bawaan bisa di-override lewat `farcyse.json` proyek.

Untuk pindah dari paket Bun lama bernama `farcyse`, jalankan `farcyse uninstall` dari instalasi lama sebelum memasang paket npm. `farcyse uninstall --dry-run` menampilkan paket dan cache yang akan dihapus. Uninstall mempertahankan sesi, konfigurasi, dan state FarCyse.

## Untuk maintainer

1. Perbarui `version` pada manifest sumber untuk rilis baru. Jalankan `bun run pack:private` dari root clone. Target default adalah `windows-x64`, `linux-x64`, `darwin-arm64`, dan `darwin-x64`. Gunakan `--targets=windows-x64,darwin-arm64` untuk memilih beberapa target atau `--host` untuk memilih target mesin build.
2. Folder paket berada di `dist/npm-public/farcyse-<versi>/`. Tarball berada di `dist/npm-public/tarballs/farcyse-<versi>/`. Jalankan smoke test dari platform yang akan dirilis.

   ```sh
   bun script/smoke-private.ts dist/npm-public/tarballs/farcyse-<versi>
   ```

   Smoke test memakai registry HTTP dan prefix npm yang diisolasi di dalam clone. Untuk menandatangani biner macOS sebelum membuat tarball final, gunakan biner yang sudah ditandatangani sebagai input `--from=<direktori-biner>`.
3. Login ke npm dengan akun yang punya izin publish di scope npm `@farcyse`. Untuk publikasi langsung dari akun interaktif, aktifkan 2FA sesuai kebijakan npm.

   ```sh
   npm login --registry=https://registry.npmjs.org/
   npm whoami --registry=https://registry.npmjs.org/
   ```

4. Publikasikan tarball platform terlebih dahulu, lalu tarball `@farcyse/cli` setelah semua biner versi yang sama tersedia. Kelima manifest memakai `publishConfig.registry` di npmjs.com dan `publishConfig.access` bernilai `public`. Contoh untuk versi 2.4.2, dari direktori tarball:

   ```sh
   npm publish ./farcyse-cli-windows-x64-2.4.2.tgz --access public
   npm publish ./farcyse-cli-linux-x64-2.4.2.tgz --access public
   npm publish ./farcyse-cli-darwin-arm64-2.4.2.tgz --access public
   npm publish ./farcyse-cli-darwin-x64-2.4.2.tgz --access public
   npm publish ./farcyse-cli-2.4.2.tgz --access public
   ```

[Rujukan paket publik dengan scope](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/)
