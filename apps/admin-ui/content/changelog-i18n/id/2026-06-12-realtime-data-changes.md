---
date: 2026-06-12
slug: realtime-data-changes
title: "Realtime — Event INSERT/UPDATE/DELETE Langsung untuk Aplikasi Anda"
kind: feature
version: v2.4.0
summary: Realtime sudah hadir. Aktifkan per tabel atau koleksi, lalu berlangganan dari aplikasi Anda dengan bf.realtime.subscribe() — setiap insert, update, dan delete langsung didorong ke klien yang terhubung.
---

## Berlangganan perubahan data

Aplikasi Anda kini bisa mendengarkan perubahan database secara langsung:

```ts
const sub = bf.realtime.subscribe(
  { table: 'orders', event: 'INSERT' },
  (change) => console.log('new order:', change.new),
);
```

Berfungsi untuk **tabel** relasional dan **koleksi** NoSQL, dengan filter opsional berdasarkan jenis perubahan (`INSERT`, `UPDATE`, `DELETE`, atau `*`). SDK menyambung ulang otomatis; `EventSource` biasa juga bisa dipakai jika Anda tidak menggunakan SDK.

## Diaktifkan per entitas

Secara bawaan tidak ada yang disiarkan. Aktifkan realtime per tabel/koleksi dari **Pengaturan → Realtime** di proyek Anda — model publikasi eksplisit yang sama dengan yang dipakai Supabase. Event perubahan membawa data baris lengkap, jadi mengaktifkan sebuah entitas berarti Anda setuju menyiarkan barisnya kepada pemegang API key.

## Apa yang memicu event

- Penulisan REST API (`/api/rest/v1/{table}`)
- Penulisan SDK (`bf.from(...)`, koleksi, dokumen)
- Editan di editor tabel dan koleksi pada dashboard

SQL mentah dari editor SQL tidak disiarkan pada versi ini (event dihasilkan di lapisan API).

## Dokumentasi

Panduan lengkap: [basefyio.com/docs/realtime](https://basefyio.com/docs/realtime)
