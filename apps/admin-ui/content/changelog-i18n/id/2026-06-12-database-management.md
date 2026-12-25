---
date: 2026-06-12
slug: database-management
title: "Manajemen Database — Indeks, Trigger, Fungsi, Ekstensi & RPC"
kind: feature
version: v2.5.0
summary: Tab Database baru menghadirkan manajemen database Postgres lengkap. Buat indeks untuk query cepat pada jutaan baris, kelola trigger, aktifkan ekstensi seperti pg_trgm dan vector, dan tulis fungsi Postgres yang langsung bisa dipanggil sebagai API lewat /rpc.
---

## Tab Database baru

Setiap proyek kini memiliki bagian **Database** di sidebar dengan empat pengelola:

### Indeks
Percepat query pada tabel besar tanpa menulis DDL. Pilih tabel, pilih kolom, pilih metode (btree, hash, GIN, GiST, BRIN), opsional unik — selesai. Indeks yang ada menampilkan ukuran dan definisi lengkapnya; hapus dengan satu klik.

### Trigger
Buat trigger `BEFORE`/`AFTER` pada `INSERT`/`UPDATE`/`DELETE`, terhubung ke fungsi database Anda. Aktifkan/nonaktifkan dengan toggle — tanpa SQL.

### Fungsi → API instan (RPC)
Tulis fungsi Postgres dan fungsi itu langsung bisa dipanggil sebagai endpoint HTTP:

```sql
CREATE FUNCTION top_customers(min_total numeric)
RETURNS SETOF customers LANGUAGE sql AS $$
  SELECT * FROM customers WHERE total >= min_total ORDER BY total DESC LIMIT 10;
$$;
```

```ts
const rows = await bf.rpc('top_customers', { min_total: 1000 });
// or: POST /api/rest/v1/rpc/top_customers  { "min_total": 1000 }
```

Panggilan RPC berjalan di bawah role row-level-security milik pemanggil, persis seperti data API lainnya — API kustom kecil Anda, tanpa server untuk di-deploy.

### Ekstensi
Aktifkan ekstensi PostgreSQL pilihan dengan toggle: `pg_trgm` (pencarian teks fuzzy cepat), `vector` (embedding), `uuid-ossp`, `pgcrypto`, `citext`, `unaccent`, `ltree`, dan lainnya. Cocok untuk membuat pencarian jutaan baris cepat tanpa menyusun ulang data.

Semua operasi dicatat di log aktivitas proyek.
