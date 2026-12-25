---
date: 2026-10-08
slug: project-costs
title: "Biaya proyek di Penagihan"
kind: feature
summary: Penagihan kini merinci periode berjalan per proyek — komputasi, penyimpanan database, penyimpanan file, egress, dan request API — dengan total berjalan dan proyeksi.
---

## Lihat biaya setiap proyek

**Penagihan → Biaya proyek** adalah bagian baru yang menunjukkan, untuk periode
penagihan saat ini, total pemakaian setiap proyek:

- **Komputasi** — setiap proyek ditempatkan pada tingkat komputasi (Micro, Small,
  Medium, Large, XL) dan ditagih per jam aktif. Proyek di infrastruktur
  bersama ditentukan ukurannya dari jejak database-nya; proyek yang dijeda berhenti
  menambah komputasi.
- **Penyimpanan database dan file** — per GB-bulan, diprorata sesuai lama
  proyek ada dalam periode tersebut.
- **Egress dan request API** — egress diukur per GB; request API dihitung
  per juta tetapi saat ini sudah termasuk dalam komputasi (tarifnya nol).

Setiap proyek dapat dibuka menjadi rinciannya, dan bagian bawah menampilkan biaya **saat ini**
dan **proyeksi** untuk periode tersebut, dengan progress bar untuk sisa hari.
**Tampilkan tarif penggunaan** mencantumkan tarif persis per jam, per GB, dan per request
di balik angka-angka itu.

Angka dihitung dengan tarif penggunaan standar. Paket tetap ditagih dengan
harga bulanan tetapnya; rincian ini menunjukkan bagaimana pemakaian di balik harga itu
terbagi di antara proyek Anda.

### Di balik layar

- Pemakaian kini diukur **per proyek** maupun per tim: request API dan
  bandwidth dikaitkan ke proyek yang disebut dalam request, ukuran database
  diukur setiap enam jam, dan penyimpanan file diukur per proyek oleh
  proses penyimpanan.
- Meteran **Ukuran Database** tingkat tim di bawah Pemakaian kini mencerminkan ukuran
  sebenarnya database Anda, bukan tetap nol.
