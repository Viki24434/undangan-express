# Undangan Express

Backend Express untuk frontend React di repositori `undangan`. Frontend, backend, dan aset publik punya tujuan deploy masing-masing.

| Komponen | Domain | Sumber |
| --- | --- | --- |
| Frontend | `ciptala.com` | Repositori `undangan` |
| Backend | `api.ciptala.com` | Repositori `undangan-express` |
| Aset publik | `assets.ciptala.com` | Folder atau repositori `ciptala-assets` |

## Deploy backend

1. Siapkan database MySQL di hPanel. Jika membawa data lama, impor dump dari situs PHP dan salin isi `undangan-back/data` ke direktori yang akan dipakai Node.
2. Hubungkan repositori backend ke Web App pada subdomain seperti `api.ciptala.com`. Gunakan preset **Express**, **Node.js 24.x**, root repositori, npm, dan entry file **`src/server.js`**. Backend tidak perlu build command.
3. Isi environment berikut di hPanel, lalu deploy. Cek `https://api.ciptala.com/api/health` sebelum deploy frontend.

| Environment backend | Nilai |
| --- | --- |
| `NODE_ENV` | `production` |
| `DB_HOST` | `127.0.0.1` untuk database Hostinger pada akun hosting yang sama |
| `DB_PORT` | `3306` |
| `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Kredensial database dari hPanel |
| `PUBLIC_SITE_URL` | URL **frontend**, contoh `https://ciptala.com` |
| `DATA_PATH` | Path absolut ke penyimpanan persisten, di luar `public_html` dan `hbuilds` |
| `INITIALIZE_DB` | `true` pada deploy pertama untuk menyiapkan tabel dan seed. Hapus setelah setup selesai |
| `ALLOW_ADMIN_SETUP` | `true` sementara jika perlu membuat admin baru. Akun dari database lama bisa langsung login |

`DATA_PATH` berisi `uploads/`, `guest-photos/`, dan `customer-submissions/`. Proses Node perlu izin baca dan tulis ke folder tersebut. Jika frontend memakai proxy `/api`, `PUBLIC_API_URL` boleh kosong. Jika frontend memakai Vite statis, gunakan `PUBLIC_API_URL=https://api.ciptala.com/api` agar metadata dari backend menunjuk ke URL API yang bisa dibuka. Untuk uji di domain sementara, isi `PUBLIC_SITE_URL` dengan origin domain sementara. `CORS_ORIGINS` bersifat opsional untuk origin tambahan.

## Deploy aset publik

1. Buat situs HTML terpisah untuk `assets.ciptala.com` di Hostinger.
2. Deploy isi `ciptala-assets` ke root situs aset. Pertahankan folder `assets/`, `audio/`, `downloads/`, dan file `.htaccess` di root yang sama. Gunakan [integrasi Git Hostinger](https://www.hostinger.com/support/1583302-how-to-deploy-a-git-repository-in-hostinger/) jika folder aset punya repositori sendiri.
3. Buka [contoh gambar](https://assets.ciptala.com/assets/brand/logo-symbol.png) dan [contoh audio](https://assets.ciptala.com/audio/canon-in-d.mp3) sebelum mengaktifkan pengalihan dari frontend. Halaman utama situs aset sengaja kosong.
4. Di environment frontend, set `PUBLIC_ASSET_ORIGIN=https://assets.ciptala.com`, lalu redeploy. Checkout frontend tanpa folder aset juga otomatis memakai origin tersebut sebagai default.
5. Cek URL lama seperti `https://ciptala.com/assets/brand/logo-symbol.png`. Respons `302` seharusnya menuju file yang sama di subdomain aset. Cek juga audio dan unduhan Excel.

`public/assets`, `public/audio`, dan `public/downloads` diabaikan Git frontend. Salinan lokal boleh dipakai untuk pengembangan. Untuk menambah atau memperbarui file publik, deploy perubahan dari `ciptala-assets`. Nama file dan path harus cocok dengan yang dirujuk frontend. Foto unggahan pelanggan tetap disimpan oleh backend di `DATA_PATH`.

## Deploy frontend

Untuk frontend statis, hubungkan repositori `undangan` ke Web App `ciptala.com`. Pilih preset **Vite**, **Node.js 24.x**, build command **`npm run build`**, dan output **`dist`**. Isi `VITE_API_URL=https://api.ciptala.com/api` dan `PUBLIC_ASSET_ORIGIN=https://assets.ciptala.com` di environment frontend. Setelah deploy, cek halaman utama, katalog, login admin, dan satu URL aset. Health check API ada di `https://api.ciptala.com/api/health`.

Jika perlu meneruskan `/api` dari domain frontend atau menghasilkan metadata preview link `/u/...` di server, gunakan preset **Other (Lainnya)** dengan **Node.js 24.x**, build command **`npm run build`**, dan entry file **`scripts/serve-hostinger.js`**. Biarkan Output directory kosong jika opsional. Isi `BACKEND_URL=https://api.ciptala.com`, `VITE_API_URL=/api`, dan `PUBLIC_ASSET_ORIGIN=https://assets.ciptala.com`. Entry file menyajikan `dist` dan meneruskan API ke backend. Preset **Express** dapat menampilkan Entry file saja, sementara entry frontend ini memerlukan `dist/index.html` saat startup.

Setelah deploy dengan proxy, cek `/api/health` dari domain frontend, login admin, dan buka satu undangan terbit.

[Panduan Web App Hostinger](https://www.hostinger.com/support/how-to-deploy-a-nodejs-website-in-hostinger/)

## Lokal

Buat database di MySQL. Set `DB_HOST`, `DB_USER`, `DB_PASSWORD`, dan `DB_NAME` sesuai koneksi lokal, lalu jalankan:

```powershell
npm.cmd ci
npm.cmd run setup
npm.cmd start
```

API lokal tersedia di `http://localhost:3001/api/health`. Untuk menguji build frontend, jalankan `npm.cmd run build` dan `npm.cmd start` dari folder `undangan`, dengan `BACKEND_URL=http://127.0.0.1:3001`. Set `PUBLIC_SITE_URL=http://localhost:4173` di terminal backend sebelum start agar origin frontend diizinkan. Untuk Vite dev, set `BACKEND_URL=http://127.0.0.1:3001` di terminal frontend dan tambahkan `http://localhost:2125` ke `CORS_ORIGINS` backend.
