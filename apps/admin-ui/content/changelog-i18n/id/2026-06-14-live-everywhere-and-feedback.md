---
date: 2026-06-14
slug: live-everywhere-and-feedback
title: "Pembaruan langsung di mana-mana, komentar masukan yang bisa diedit, dan login CLI yang lebih rapi"
kind: feature
version: v2.6.0
summary: Seluruh dashboard kini diperbarui secara real-time tanpa refresh manual, komentar dan balasan masukan bisa diedit atau dihapus, dan halaman login CLI basefyio didesain ulang dengan lebih bersih.
---

## Pembaruan langsung di seluruh dashboard

Realtime bukan lagi hanya untuk grid data. Setiap layar proyek kini menyegarkan dirinya begitu ada yang berubah — di tab mana pun yang terbuka, di perangkat mana pun:

- **Tabel** — baris dan daftar tabel diperbarui saat insert/update/delete dan perubahan skema
- **Penyimpanan** — daftar bucket dan file diperbarui saat unggah, hapus, dan perubahan bucket
- **Auth** — daftar pengguna diperbarui saat pengguna dibuat, diedit, atau dikeluarkan
- **Backup & Ekspor** — backup cloud muncul segera setelah selesai
- **Masukan** — komentar baru, editan, perubahan status, dan penghapusan langsung tampil

Buka dua tab, ubah sesuatu di salah satunya, dan lihat yang lain mengikuti — tanpa tombol refresh.

## Edit dan hapus komentar masukan

Komentar dan balasan kini bisa **diedit** dan **dihapus**:

- Penulis dapat mengedit komentarnya sendiri (tanda "diedit" ditampilkan) dan menghapusnya
- Menghapus komentar tetap mempertahankan balasannya — utasnya tetap utuh
- Setiap editan dan penghapusan dicatat di riwayat aktivitas masukan

## Login CLI yang lebih rapi

Setelah `basefyio login`, halaman konfirmasi di browser didesain ulang dengan bersih, menampilkan detail mesin, CLI, Node, dan platform Anda. Hitung mundur tutup-otomatis yang membingungkan sudah hilang — halaman cukup memberi tahu bahwa tab aman ditutup.

## Perbaikan keandalan

- **Ekspor dan pemulihan** proyek tidak lagi merusak autentikasi proyek — proyek yang dipulihkan tetap bisa login, dan ekspor selesai dengan andal
- Pemulihan berhasil pada percobaan pertama, tanpa peringatan "already exists" yang menyesatkan
