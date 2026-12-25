---
date: 2026-10-26
slug: organizations-docs-status
title: Organisasi, situs dokumentasi tersendiri, dan halaman status dengan riwayat bulanan
kind: feature
version: v2.9.1
summary: Tim kini menjadi organisasi dengan halamannya sendiri dan izin per peran, dokumentasi pindah ke docs.basefyio.com, dan status.basefyio.com menampilkan setiap komponen beserta pemeriksaannya, catatan bulan demi bulan, dan email insiden yang bisa Anda langgani.
---

## Organisasi

Tim Anda kini menjadi **organisasi**: punya alamat publik di bawah `/dashboard/org/…`, jenis (perusahaan, startup, agensi, pendidikan, nirlaba, open source, pribadi), deskripsi, situs web dan logo, serta halaman Ringkasan, Proyek, Anggota, Penagihan, dan Pengaturan sendiri. Tautan Tim dan Penagihan lama tetap berfungsi dan diteruskan ke sana. Admin dan anggota mendapat **izin per peran** (membuat, menghapus, memulihkan, dan memindahkan proyek; mengundang dan mengeluarkan anggota; integrasi; penagihan; mereset kata sandi database) yang diatur pemilik di halaman Anggota. **Anggota mana pun dapat mengaktifkan proyek nonaktif** lagi, bukan hanya pembuatnya.

## Dokumentasi

Dokumentasi kini berada di **https://docs.basefyio.com** dengan panduan yang sama (Data Engine, Connect, Realtime, Autentikasi, Penyimpanan, API, SDK, CLI, Keamanan & RLS, Self-hosting). Setiap alamat `basefyio.com/docs/…` lama diteruskan secara permanen, dan menu Docs di dashboard mengarah ke situs baru.

## Halaman status

**https://status.basefyio.com** kini menjadi halaman status itu sendiri. Halaman ini menampilkan enam komponen yang diperiksa (API, dashboard, auth, endpoint database, penyimpanan, realtime) beserta apa yang diuji tiap pemeriksaan, satu kotak per hari yang bisa disorot, ketersediaan bulan ini dibanding targetnya, dan navigator bulan: setiap bulan dicatat saat berakhir dan disimpan. Penyiapan proyek, backup, penagihan, situs web, dan pengiriman email juga muncul, dengan status yang diberikan oleh insiden terbuka. **Berlangganan pembaruan** mengirimi Anda satu email saat insiden dibuka, berubah, atau teratasi (konfirmasi alamatnya dahulu; setiap email punya tautan berhenti berlangganan), dan **Laporkan masalah** langsung menghubungi dukungan. Halaman penagihan Anda menampilkan ketersediaan bulan ini untuk indikator yang dicakup.

## Juga

- Response API kini membawa header `RateLimit-Limit`, `RateLimit-Remaining`, dan `RateLimit-Reset` agar klien bisa mengatur lajunya; untuk saat ini batas hanya diamati, belum diterapkan.
- Role database read-only yang hilang pada proyek yang dibuat setelah 2026-10-20 telah dikembalikan secara otomatis.
- Versi platform dilaporkan di `GET /api/health` dan ditampilkan di bagian bawah sidebar dashboard.
