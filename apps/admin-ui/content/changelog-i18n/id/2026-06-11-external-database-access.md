---
date: 2026-06-11
slug: external-database-access
title: "Akses Database Eksternal — Terhubung dengan pgAdmin, DBeaver & Lainnya"
kind: feature
version: v2.2.0
summary: Database proyek Anda kini dapat diakses dari klien SQL eksternal apa pun. Gunakan pgAdmin, DBeaver, DataGrip, TablePlus, atau psql untuk menelusuri, melakukan query, dan mengelola data secara langsung.
---

## Terhubung dari mana saja

Setiap proyek basefyio kini menyediakan databasenya lewat endpoint connection pooler eksternal. Artinya, Anda bisa memakai alat database favorit — tidak perlu lewat dashboard basefyio untuk setiap query.

**Alat yang didukung:**

- **pgAdmin** — admin visual lengkap untuk database Anda
- **DBeaver** — alat database universal (gratis & open source)
- **DataGrip** — IDE database dari JetBrains
- **TablePlus** — klien database modern dan ringan
- **psql** — terhubung dari terminal Anda
- **Klien SQL apa pun** yang memakai protokol PostgreSQL wire

---

## Cara terhubung

1. Buka proyek Anda di dashboard basefyio
2. Buka **Koneksi** di sidebar
3. Salin isian **Host**, **Port**, **Database**, **User**, dan **Password**
4. Tempel ke klien database Anda

Atau salin **URI Koneksi** lengkap dan tempel langsung — sebagian besar alat mendukung impor URI.

---

## Peningkatan halaman Koneksi

Halaman Koneksi kini mencakup:

- Panduan sambung cepat **Alat Eksternal** dengan instruksi langkah demi langkah untuk pgAdmin dan DBeaver
- **Hostname eksternal yang benar** — string koneksi kini menampilkan endpoint publik, bukan alamat internal
- **Manajemen kata sandi** — buat atau atur kata sandi database kustom langsung dari dashboard

---

## Dokumentasi baru

Panduan khusus **[Akses Database Eksternal](/docs/connect)** kini tersedia di dokumentasi, mencakup:

- Menemukan kredensial Anda
- Terhubung dari pgAdmin, DBeaver, DataGrip, TablePlus, dan terminal
- Menggunakan string koneksi dengan ORM Prisma dan Drizzle
- Perilaku connection pooling
- Praktik keamanan terbaik
