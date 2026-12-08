# Undangan Express

Backend Express untuk frontend React di repositori `undangan`. Keduanya dideploy sebagai Web App yang terpisah. Frontend meneruskan `/api` ke backend agar cookie admin dan URL gambar lama tetap bekerja pada domain frontend.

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

`DATA_PATH` berisi `uploads/`, `guest-photos/`, dan `customer-submissions/`. Proses Node perlu izin baca dan tulis ke folder tersebut. `PUBLIC_API_URL` dibiarkan kosong agar link media dan preview dibuat melalui `/api` di domain frontend. Untuk uji di domain sementara, isi `PUBLIC_SITE_URL` dengan origin domain sementara. `CORS_ORIGINS` bersifat opsional untuk origin tambahan.

## Deploy frontend

Hubungkan repositori `undangan` ke Web App untuk domain frontend, misalnya `ciptala.com`. Gunakan preset **Other (Lainnya)** dengan **Node.js 24.x**, build command **`npm run build`**, dan entry file **`scripts/serve-hostinger.js`**. Biarkan Output directory kosong jika opsional agar entry file dan `dist` berada dalam deployment aplikasi Node yang sama. Isi `BACKEND_URL=https://api.ciptala.com` dan `VITE_API_URL=/api` di environment Web App frontend. Build Vite menghasilkan `dist`, lalu entry file menyajikannya dan meneruskan API ke backend.

Preset **Express** pada hPanel dapat menampilkan Entry file saja. Entry frontend memerlukan `dist/index.html` saat startup. Preset **Vite** dapat menyajikan frontend statis dengan `VITE_API_URL=https://api.ciptala.com/api`, tetapi rute proxy `/api` dan metadata undangan `/u/...` perlu ditangani terpisah.

Setelah deploy, cek `/api/health` dari domain frontend, login admin, dan buka satu undangan terbit.

[Panduan Web App Hostinger](https://www.hostinger.com/support/how-to-deploy-a-nodejs-website-in-hostinger/)

## Lokal

Buat database di MySQL. Set `DB_HOST`, `DB_USER`, `DB_PASSWORD`, dan `DB_NAME` sesuai koneksi lokal, lalu jalankan:

```powershell
npm.cmd ci
npm.cmd run setup
npm.cmd start
```

API lokal tersedia di `http://localhost:3001/api/health`. Untuk menguji build frontend, jalankan `npm.cmd run build` dan `npm.cmd start` dari folder `undangan`, dengan `BACKEND_URL=http://127.0.0.1:3001`. Set `PUBLIC_SITE_URL=http://localhost:4173` di terminal backend sebelum start agar origin frontend diizinkan. Untuk Vite dev, set `BACKEND_URL=http://127.0.0.1:3001` di terminal frontend dan tambahkan `http://localhost:2125` ke `CORS_ORIGINS` backend.
