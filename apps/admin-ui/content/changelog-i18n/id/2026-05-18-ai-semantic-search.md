---
date: 2026-05-18
slug: ai-semantic-search
title: Pencarian Berbasis AI, RAG, dan Saran Pintar
kind: feature
version: v1.1.0
summary: Kini Anda dapat mencari riwayat SQL, skema tabel, dan aktivitas proyek menggunakan bahasa sehari-hari. Asisten AI benar-benar memahami proyek Anda.
---

Sampai sekarang, saat mencari di riwayat SQL, Anda harus mengingat persis apa yang pernah Anda tulis. Salah mengeja nama tabel — tidak ada hasil yang muncul.

Sekarang tidak lagi.

## Apa yang berubah?

Tiga fitur besar diluncurkan bersamaan. Semuanya saling terhubung dan bekerja diam-diam di latar belakang.

---

### 1. Pencarian Semantik

Kini Anda dapat mencari query SQL, skema tabel, dan aktivitas proyek **berdasarkan makna**.

Ketik "recent records in users table" — hasilnya `SELECT * FROM users ORDER BY created_at DESC`. Pencarian ini tidak mencari kecocokan kata persis; ia memahami maksud Anda.

**Apa saja yang bisa dicari?**

- Semua query SQL yang pernah Anda jalankan
- Struktur tabel proyek Anda (setiap tabel diindeks sebagai satu potongan)
- Riwayat aktivitas proyek
- Riwayat masukan dan masalah

Semuanya diindeks otomatis di latar belakang. Anda tinggal mencari.

---

### 2. RAG — Asisten AI Kini Benar-Benar Mengenal Proyek Anda

Saat Anda mengajukan pertanyaan di AI Chat, sistem kini otomatis menemukan konteks yang relevan dari proyek Anda dan memberikannya ke AI.

Sebelumnya, asisten AI akan mengajukan pertanyaan umum tentang skema Anda atau memberi contoh generik. Kini ia bisa mengatakan hal seperti:

> “Anda sebelumnya menjalankan query ini pada tabel `orders`: `SELECT status, COUNT(*) FROM orders GROUP BY status` — berdasarkan pola ini, saya menyarankan...”

Anda tidak perlu melakukan apa pun. AI otomatis mengambil konteks dari riwayat dan skema Anda.

**Bagaimana cara kerjanya?**

Anda mengetik pertanyaan → sistem mencari konten yang paling relevan (skema tabel Anda, query terbaru, pola error) → memberikannya ke AI sebagai konteks → AI menggunakan konteks itu untuk menjawab.

Seluruh proses ini selesai dalam 300-500ms. Anda tidak akan merasakannya, tetapi kualitas jawabannya meningkat secara signifikan.

---

### 3. Saran Query Pintar

Setelah menjalankan query di editor SQL, Anda akan mulai melihat "Query serupa".

- **Query serupa dari proyek yang sama** — Jika Anda pernah menulis sesuatu yang mirip, query itu akan muncul
- **Pola dari proyek lain di tim Anda** — Jika proyek lain memiliki struktur tabel serupa dan pernah ditulis query serupa, Anda bisa melihat pola tersebut

Semuanya berjalan dengan cosine similarity — pencocokan berdasarkan "ini terlihat mirip", bukan kecocokan kata persis.

---

## Untuk yang penasaran secara teknis

Semua fitur ini dibangun di atas **pgvector**. Di dalam database PostgreSQL Anda, tanpa layanan terpisah atau dependensi pihak ketiga berbayar.

- Model embedding: `text-embedding-3-small` (OpenAI)
- Jenis indeks: HNSW (cosine distance, m=16)
- Strategi pencarian: hibrida semantik + kata kunci (pg_trgm), digabungkan dengan Reciprocal Rank Fusion
- Batas token harian: dapat dikonfigurasi (bawaan 1M token/hari)

Semuanya menggunakan API key OpenAI Anda. Tanpa biaya tambahan.

---

## Untuk saat ini

Pengindeksan berjalan otomatis — mulai hari ini, setiap query SQL yang Anda jalankan dan setiap tabel yang Anda buat diindeks secara otomatis.

Untuk data yang sudah ada, Anda dapat menjalankan backfill:

```bash
npm run embeddings:backfill:dry   # preview how much data exists first
npm run embeddings:backfill       # run it
```

Untuk menonaktifkannya, cukup satu variabel env:

```
EMBEDDING_ENABLED=false
```

Semua tetap berjalan normal, hanya fitur AI yang dinonaktifkan.
