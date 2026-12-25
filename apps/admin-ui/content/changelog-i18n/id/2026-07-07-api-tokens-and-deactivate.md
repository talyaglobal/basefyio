---
date: 2026-07-07
slug: api-tokens-and-deactivate
title: "API Token, Nonaktifkan proyek, halaman Realtime khusus & Auth yang lebih tangguh"
kind: feature
version: v2.9.0
summary: Buat API token dengan cakupan terbatas agar agen dan skrip dapat mengendalikan akun Anda lewat API, nonaktifkan proyek untuk membebaskan slot paket tanpa kehilangan data, kelola realtime dari halamannya sendiri, dan pulihkan realm auth yang rusak dengan satu klik.
---

## API Token — biarkan agen Anda mengendalikan akun

**Akun → API Token** adalah halaman baru untuk membuat **personal access token dengan cakupan terbatas**
(`bf_pat_…`) yang memungkinkan agen atau skrip bertindak atas nama Anda lewat
REST API — tanpa perlu login ke dashboard.

- **Cakupan yang terperinci.** Berikan hanya yang dibutuhkan token: `projects:read`,
  `sql:run`, `storage:write`, `realtime:write`, `auth:read`, dan lainnya, dikelompokkan
  menurut sumber daya dengan *pilih semua* sekali klik.
- **Ditampilkan sekali.** Secret hanya ditampilkan satu kali saat dibuat, setelah itu hanya
  awalannya yang disimpan — kami menyimpan hash SHA-256, tidak pernah tokennya.
- **Siklus hidup lengkap.** Ganti token untuk merotasi secret-nya, atau cabut untuk langsung
  memutus akses agen. Atur tanggal kedaluwarsa opsional untuk otomasi berumur pendek.

Permukaan pertama yang mendukung token adalah **realtime binding** — agen yang memegang
token dengan `realtime:write` dapat menyalakan atau mematikan realtime untuk tabel mana pun di
proyek Anda. Lebih banyak endpoint akan menerima token seiring waktu.

Panduan penggunaan lengkap ada di dokumentasi pada bagian **API Tokens**.

## Nonaktifkan proyek — bebaskan slot tanpa menghapus data

Butuh ruang untuk proyek baru tetapi belum siap menghapus yang lama? **Nonaktifkan** saja.

- **Dibekukan, bukan hilang.** Proyek nonaktif tidak bisa digunakan, tetapi data,
  auth, dan penyimpanannya tetap utuh.
- **Di luar kuota paket Anda.** Proyek nonaktif **tidak dihitung** dalam
  batas proyek paket Anda, sehingga slot yang bebas langsung tersedia untuk
  proyek baru.
- **Aktifkan kembali sekali klik.** Kembalikan kapan saja — pengaktifan ulang hanya perlu
  slot proyek kosong. Jika sudah mencapai batas, kami memberi tahu Anda untuk upgrade, atau
  menghapus atau menonaktifkan proyek lain terlebih dahulu.
- **Retensi 14 hari.** Jika dibiarkan nonaktif, proyek dihapus permanen setelah
  14 hari. Temukan proyek nonaktif di bagian **Nonaktif** pada sidebar proyek,
  tepat di bawah Sampah.

Proyek aktif kini memakai badge status **teal** baru; yang nonaktif menampilkan
badge **abu-abu** netral sehingga mudah dibedakan sekilas.

## Halaman Realtime khusus

Realtime dipindahkan dari Pengaturan ke **halaman proyeknya sendiri**, sehingga pengelolaan
tabel dan koleksi mana yang menyiarkan event perubahan berada di depan — dan
kini bisa diotomasi lewat API token dan service key proyek.

## Autentikasi yang lebih tangguh

- **Perbaikan realm sekali klik.** Jika backend auth sebuah proyek berada dalam kondisi buruk,
  halaman Auth kini menampilkan error yang jelas dengan tombol **Perbaiki autentikasi**
  yang menyiapkan realm baru dan mengarahkan ulang proyek — tanpa perlu tiket
  dukungan.
- **Error yang rapi.** Panggilan auth ke backend yang tidak terjangkau kini mengembalikan
  502 yang bersih, bukan 500 yang membingungkan, sehingga dashboard tetap responsif.
