---
date: 2026-05-21
slug: tenant-embeddings-api
title: Embeddings API — Bangun Pencarian Semantik & RAG di Aplikasi Anda Sendiri
kind: feature
version: v1.1.1
summary: Aktifkan pgvector di database proyek Anda, simpan embedding lewat REST API sederhana, dan tambahkan pencarian semantik atau RAG ke aplikasi Anda dalam hitungan menit.
---

Sampai sekarang, pencarian semantik bertenaga AI yang kami rilis terbatas pada dashboard admin basefyio sendiri — mencari riwayat SQL, skema, dan log aktivitas Anda. Anda tidak bisa memakainya untuk membangun fitur AI di aplikasi **Anda**.

Hari ini itu berubah.

## Yang baru?

Setiap proyek basefyio kini bisa mengaktifkan **pgvector** langsung di database-nya sendiri dan memakai **Embeddings REST API** baru untuk menyimpan, mencari, dan mengelola embedding vektor. Ini memberi Anda semua yang dibutuhkan untuk membangun:

- **Pencarian semantik** — Temukan konten berdasarkan makna, bukan kata kunci persis
- **RAG (Retrieval-Augmented Generation)** — Masukkan konteks relevan ke LLM sebelum ia menjawab
- **Mesin rekomendasi** — Tampilkan item, artikel, atau produk serupa
- **FAQ / basis pengetahuan bertenaga AI** — Cocokkan pertanyaan pengguna dengan jawaban terbaik

Semua ini berjalan di database PostgreSQL milik proyek Anda sendiri. Tanpa database vektor eksternal, tanpa layanan pihak ketiga, tanpa tagihan tambahan.

---

## Cara mengaktifkannya

1. Buka proyek Anda di dashboard
2. Klik **AI / Embeddings** di sidebar kiri
3. Nyalakan sakelar **pgvector** — ini membuat ekstensi `vector` dan tabel embedding di database Anda
4. (Opsional) Masukkan **API key OpenAI** per proyek, atau biarkan kosong untuk memakai key tingkat platform

Selesai. Proyek Anda kini siap menerima embedding.

---

## Menyimpan embedding

Kirim konten teks Anda ke API. basefyio menghasilkan vektor embedding secara otomatis memakai model `text-embedding-3-small` milik OpenAI.

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "content": "How do I reset my password?",
    "namespace": "faq",
    "metadata": { "category": "auth", "priority": "high" }
  }'
```

**Konsep kunci:**

- **content** — Teks yang akan di-embed (maksimal 8.000 karakter). Inilah yang diubah menjadi vektor.
- **namespace** — Pengelompokan logis (misalnya `"faq"`, `"docs"`, `"products"`). Pakai untuk mempartisi embedding Anda dan mencari dalam cakupan tertentu.
- **metadata** — Objek JSON apa pun. Disimpan bersama embedding dan dikembalikan dalam hasil pencarian. Cocok untuk memfilter, menampilkan, atau menautkan kembali ke data sumber Anda.

Konten duplikat dalam namespace yang sama otomatis dideduplikasi — mengirim teks yang sama dua kali tidak membuat catatan kedua.

### Penyimpanan batch

Simpan banyak item dalam satu panggilan:

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings/batch \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "items": [
      { "content": "How do I reset my password?", "namespace": "faq" },
      { "content": "Where can I find my invoices?", "namespace": "faq" },
      { "content": "How to enable two-factor auth?", "namespace": "faq" }
    ]
  }'
```

---

## Mencari embedding

Di sinilah ia menjadi ampuh. Cari berdasarkan **makna**, bukan kata kunci:

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings/search \
  -H "apikey: YOUR_ANON_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "forgot my password",
    "namespace": "faq",
    "limit": 5,
    "threshold": 0.5
  }'
```

Query `"forgot my password"` cocok dengan `"How do I reset my password?"` meski tidak ada kata yang persis sama. Sistem memahami keduanya berarti hal yang sama.

**Response:**

```json
[
  {
    "id": "a1b2c3d4-...",
    "namespace": "faq",
    "content": "How do I reset my password?",
    "metadata": { "category": "auth", "priority": "high" },
    "distance": 0.18,
    "score": 0.82
  }
]
```

- **score** — 0 hingga 1, makin tinggi makin mirip
- **distance** — Jarak kosinus, makin rendah makin mirip
- **threshold** — Hanya kembalikan hasil yang lebih dekat dari jarak ini (bawaan 0,5)

### Mencari dari browser

Pencarian tersedia dengan **anon key**, sehingga Anda bisa memanggilnya langsung dari frontend — tanpa perlu bolak-balik ke server. Akses tulis (simpan/hapus) memerlukan **service key** atau token pengguna terautentikasi.

---

## Membangun RAG dengan API ini

Alur RAG (Retrieval-Augmented Generation) yang umum terlihat seperti ini:

1. **Pengguna mengajukan pertanyaan** di obrolan atau kotak pencarian aplikasi Anda
2. **Backend Anda memanggil endpoint pencarian** dengan pertanyaan pengguna
3. **Hasil teratas kembali** — inilah potongan konten paling relevan
4. **Anda meneruskan hasil itu ke LLM** (misalnya GPT-4, Claude) sebagai konteks bersama pertanyaan
5. **LLM menghasilkan jawaban** yang berpijak pada data Anda yang sebenarnya

```js
// Step 1: Search for relevant context
const searchRes = await fetch('/rest/v1/embeddings/search', {
  method: 'POST',
  headers: { 'apikey': ANON_KEY, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: userQuestion, namespace: 'docs', limit: 5 }),
});
const results = await searchRes.json();

// Step 2: Build the prompt with context
const context = results.map(r => r.content).join('\n\n');
const prompt = `Answer the question based on the following context:

${context}

Question: ${userQuestion}`;

// Step 3: Send to your LLM of choice
const answer = await callYourLLM(prompt);
```

Itulah seluruh pipeline RAG. Tiga panggilan API, tanpa infrastruktur yang perlu dikelola.

---

## Menghapus embedding

Hapus embedding tertentu berdasarkan ID:

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "ids": ["a1b2c3d4-...", "e5f6g7h8-..."] }'
```

Atau bersihkan seluruh namespace (memerlukan service key):

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings/namespace \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "namespace": "old-docs" }'
```

---

## Autentikasi & kontrol akses

| Aksi | anon key | authenticated (JWT) | service key |
|--------|----------|-------------------|-------------|
| Cari | Ya | Ya | Ya |
| Simpan | Tidak | Ya | Ya |
| Hapus berdasarkan ID | Tidak | Ya | Ya |
| Hapus namespace | Tidak | Tidak | Ya |
| Cek status | Ya | Ya | Ya |

Pakai **anon key** untuk akses read-only dari browser. Pakai **service key** untuk operasi backend yang menulis atau menghapus data.

---

## Detail teknis

- **Model embedding:** `text-embedding-3-small` (OpenAI) — 1536 dimensi
- **Jenis indeks:** HNSW (jarak kosinus, m=16, ef_construction=64) — pencarian di bawah 10 ms
- **Penyimpanan:** database PostgreSQL milik proyek Anda sendiri, tanpa layanan eksternal
- **Deduplikasi:** hash konten SHA-256 per namespace — teks yang sama tidak pernah di-embed dua kali
- **Namespace:** partisi logis dalam satu proyek. Pakai untuk memisahkan FAQ, dokumen, produk, dan sebagainya.
- **Metadata:** kolom JSONB dengan indeks GIN — bisa di-query pada rilis mendatang

---

## API key per proyek

Setiap proyek secara opsional bisa punya API key OpenAI sendiri. Jika tidak disetel, key tingkat platform dipakai. Ini berguna saat:

- Proyek yang berbeda milik pelanggan atau entitas penagihan yang berbeda
- Anda ingin melacak biaya OpenAI per proyek
- Sebuah proyek memerlukan API key tingkat lebih tinggi dengan rate limit lebih baik

Setel dari halaman **AI / Embeddings** di pengaturan proyek Anda, atau lewat admin API:

```bash
curl -X POST https://your-api.basefyio.com/projects/YOUR_PROJECT_ID/embeddings/api-key \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{ "apiKey": "sk-..." }'
```

---

## Menonaktifkan

Jika Anda perlu mematikan embedding untuk sebuah proyek, matikan sakelar di halaman **AI / Embeddings**. Tabel dan data dipertahankan — tidak ada yang dihapus. Panggilan API akan mengembalikan error sampai Anda mengaktifkannya lagi.

Tidak perlu deploy ulang. Tidak ada data yang hilang.
