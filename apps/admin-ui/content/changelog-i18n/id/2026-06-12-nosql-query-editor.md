---
date: 2026-06-12
slug: nosql-query-editor
title: "Editor Query untuk Proyek NoSQL — Query JS & Aggregation Pipeline"
kind: feature
version: v2.3.0
summary: Proyek NoSQL mendapat editor query lengkap. Tulis query JS bergaya SDK terhadap entitas dan koleksi, serta jalankan aggregation pipeline bergaya MongoDB pada engine yang mendukungnya — semuanya dari dashboard.
---

## Mode query JS

Proyek NoSQL kini menampilkan editor **Query** sebagai pengganti editor SQL. Tulis query persis seperti dengan SDK:

```js
collection('orders')
  .find({ status: 'paid', total: { $gte: 100 } })
  .sort({ _createdAt: -1 })
  .limit(50)
```

- Berfungsi terhadap **entitas Data Engine** maupun **koleksi NoSQL** — editor menentukan targetnya secara otomatis
- Operator filter lengkap: `$eq $ne $gt $gte $lt $lte $in $nin $contains $containsAny $exists $regex $iregex $like $ilike` ditambah `$and / $or / $not`
- Method berantai `.sort()`, `.limit()`, `.skip()`, `.select()`, `.count()`
- Query **diurai, tidak pernah dievaluasi** — tata bahasa tertutup dengan error baris/kolom yang presisi, tanpa eksekusi kode
- Editor multi-tab dengan ganti nama, query tersimpan, tampilan hasil tabel/JSON, salin Markdown/JSON, dan ekspor Excel

## Mode agregasi

Pada data engine yang mendukung pipeline, editor mendapat toggle mode **Aggregation**:

```json
[
  { "$match": { "status": "active" } },
  { "$group": { "_id": "customer.city", "orders": { "$count": null }, "revenue": { "$sum": "total" } } },
  { "$sort": { "revenue": -1 } },
  { "$limit": 10 }
]
```

- Tahap: `$match $project $unwind $group $sort $limit $skip`
- Akumulator: `$count $sum $avg $min $max`
- Pipeline divalidasi di sisi server; tahap berbahaya (`$lookup`, `$out`, `$merge`, `$function`, `$where`) diblokir
- Setiap pipeline otomatis dibatasi pada proyek Anda — isolasi tenant diterapkan di sisi server

Toggle mode muncul otomatis saat data engine proyek melaporkan dukungan pipeline — tanpa konfigurasi.

## Dukungan engine MongoDB

Data Engine mendapat **penyedia MongoDB** (`DATA_ENGINE_PROVIDER=mongodb`):

- Eksekusi aggregation pipeline native — engine pertama dengan dukungan penuh mode Aggregation
- Model amplop dokumen dan isolasi tenant yang sama dengan engine lainnya
- Driver `mongodb` adalah dependensi opsional — deployment yang tidak memakainya tidak perlu apa pun yang baru

## Query tersimpan

Query tersimpan kini mengingat dialeknya — membuka kembali sebuah agregasi memulihkan mode Aggregation dengan entitas target yang sudah terpilih.
