---
date: 2026-06-02
slug: performance-and-observability
title: CLI Lebih Cepat, Penyiapan yang Tangguh & Dashboard Observabilitas Lengkap
kind: improvement
version: v1.2.1
summary: Startup CLI hampir instan berkat code splitting, pembuatan realm Keycloak dicoba ulang otomatis, dan panel Manajemen kini mencakup Google Search Console, Google Analytics, pendapatan Stripe, serta laporan email yang dapat dikonfigurasi.
---

## Performa CLI

Setiap perintah `bf` kini mulai dalam waktu kurang dari 80ms berkat lazy loading modul dan code splitting. Browser terbuka secara paralel dengan import modul selama `bf login`, sehingga keluaran terlihat lebih cepat.

## Ketangguhan Keycloak

Pembuatan proyek kini memeriksa kesehatan Keycloak sebelum menyiapkan database. Jika Keycloak mengalami gangguan sesaat, pembuatan realm dicoba ulang hingga 3 kali dengan exponential backoff. Pesan error kini menyertakan akar penyebab sebenarnya, bukan pesan generik "Failed to provision authentication realm".

## Observabilitas Manajemen

Panel Manajemen mendapat empat tab baru:

- **Search Console** — klik, impresi, CTR, posisi rata-rata, query teratas, halaman teratas, rincian perangkat & negara
- **Analytics (GA4)** — sesi, pengguna, tayangan halaman, bounce rate, durasi rata-rata, halaman teratas, sumber trafik, grafik perangkat & negara
- **Stripe** — pendapatan (bersih/kotor/biaya), MRR, langganan aktif, tagihan kartu terbaru, tagihan dengan tautan PDF
- **Laporan Email** — atur ringkasan otomatis harian/mingguan/bulanan/tahunan dengan konten pilihan (pengguna, proyek, tim, search console, analytics, stripe)

## Dashboard

- Tampilan "Semua Tim" di header dan semua halaman
- Badge jumlah proyek per anggota di halaman Tim
- Kartu statistik glassmorphism di semua dashboard
