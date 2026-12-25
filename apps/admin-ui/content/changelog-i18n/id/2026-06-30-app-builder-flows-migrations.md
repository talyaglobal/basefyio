---
date: 2026-06-30
slug: app-builder-flows-migrations
title: "App Builder, Alur, migrasi skema & kredensial terenkripsi"
kind: feature
version: v2.8.0
summary: Ubah spreadsheet menjadi tabel database nyata dengan App Builder baru, otomatiskan pekerjaan dengan Alur, kembangkan skema dengan migrasi terencana, dan tenang karena kredensial database proyek kini terenkripsi saat disimpan.
---

## App Builder — dari spreadsheet menjadi backend sungguhan

**App Builder** baru (sidebar kiri) mengubah file Excel/CSV menjadi model data yang berfungsi:

- Unggah spreadsheet — setiap sheet dianalisis menjadi tabel dengan tipe kolom hasil inferensi.
- Domain (CRM, inventaris, pesanan, HR…) terdeteksi, lalu peran dan navigasi bawaan diusulkan.
- Tinjau dan **setujui** model, lalu **hasilkan** tabel relasional nyata (dengan row-level security dan grant) ke proyek mana pun — tabel langsung muncul di tampilan **Data** proyek.

## Alur — otomasi pada antrean

Setiap proyek kini memiliki tab **Alur**: tentukan pemicu (manual, webhook, jadwal) dan daftar aksi berurutan (`log`, `http.request` keluar) yang berjalan secara asinkron pada worker latar belakang, dengan riwayat eksekusi lengkap. Request keluar dilindungi dari SSRF.

## Migrasi skema

Model data Anda berubah? **Sinkronkan dari Excel**, lalu **rencanakan** migrasi — basefyio membandingkan skema yang dihasilkan dengan yang baru, mengklasifikasikan setiap perubahan sebagai aman / perlu ditinjau / destruktif, lalu **menerapkannya** dalam satu transaksi (perubahan destruktif memerlukan konfirmasi eksplisit).

## Keamanan

- **Kredensial database proyek kini terenkripsi saat disimpan** (AES-256-GCM), didekripsi secara transparan saat digunakan — cara Anda terhubung tidak berubah.
- Eksekusi SQL kini memakai ulang satu koneksi pooled per proyek dan dilengkapi denylist pernyataan yang diperketat.
- Jika sesi Anda benar-benar kedaluwarsa, Anda langsung dibawa ke halaman masuk yang bersih, bukan layar yang macet.

## Hak paket

Paket kini dapat membatasi fitur per proyek, sehingga pengemasan dan batas diterapkan secara konsisten di seluruh platform.
