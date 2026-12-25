---
date: 2026-06-12
slug: daily-auto-backups
title: "Auto-Backup Harian dengan Retensi 7 Hari"
kind: feature
version: v2.3.1
summary: Setiap proyek aktif kini di-backup otomatis sekali sehari. Backup 7 hari terakhir disimpan; yang lebih lama dibersihkan otomatis sehingga penyimpanan tidak membengkak.
---

## Backup harian otomatis

Setiap proyek aktif kini mendapat **backup harian pukul 03:00 UTC** — tanpa perlu pengaturan:

- **Database** — dump SQL lengkap database proyek Anda
- **Auth** — konfigurasi realm dan pengguna
- **Konfigurasi proyek** — metadata dan pengaturan

File penyimpanan tidak diduplikasi ke dalam backup: file sudah berada di object storage, dan risiko kehilangan utama yang dilindungi backup adalah database.

## Retensi 7 hari

Auto-backup disimpan selama **7 hari**, lalu dihapus otomatis. Ekspor manual tetap memiliki masa berlaku 24 jam seperti sebelumnya. Penyimpanan Anda tetap terbatas — sekitar 7 backup per proyek kapan pun.

## Pulihkan dari dashboard

Auto-backup muncul di **Backup & Ekspor → Backup Cloud** bersama ekspor manual, ditandai dengan badge **Auto**. Pemulihan bekerja dengan cara yang sama:

- Pulihkan **ke proyek yang ada** (timpa), atau
- Pulihkan **sebagai proyek baru**

Setiap proses backup dan pembersihan dicatat di log aktivitas proyek.
