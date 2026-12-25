---
date: 2026-06-12
slug: in-app-confirm-dialogs
title: "Dialog Konfirmasi yang Lebih Rapi di Seluruh Dashboard"
kind: improvement
version: v2.4.1
summary: Popup confirm() bawaan browser sudah hilang. Setiap aksi destruktif — menghapus bucket, baris, dokumen, proyek, query tersimpan, pengguna — kini meminta konfirmasi lewat dialog dalam aplikasi yang sesuai dengan tema Anda.
---

## Konfirmasi dalam aplikasi di mana-mana

Semua aksi destruktif di seluruh dashboard kini memakai dialog konfirmasi yang konsisten dan mengikuti tema, bukan popup bawaan browser:

- **Penyimpanan** — menghapus bucket dan file
- **Editor Tabel** — menghapus baris, drop tabel, pembersihan duplikat
- **Koleksi** — menghapus dokumen dan koleksi
- **Editor query** — menghapus query tersimpan
- **Auth** — mengeluarkan pengguna proyek
- **Proyek** — alur sampah, pemulihan, dan hapus permanen
- **Tim** — mengeluarkan anggota, membatalkan undangan, memutus integrasi
- **Manajemen & Masukan** — aksi moderasi

Konfirmasi destruktif dibedakan secara visual (aksen merah), bisa ditutup lewat keyboard, dan tampil benar dalam mode gelap — tidak ada lagi popup bergaya sistem operasi yang mengganggu alur kerja.
