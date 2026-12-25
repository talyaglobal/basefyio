---
date: 2026-05-11
slug: clean-duplicates
title: Bersihkan baris duplikat dengan satu klik
kind: feature
version: v1.0.1
summary: Temukan data duplikat di tabel Anda, lihat berapa yang akan dihapus, dan bersihkan dengan satu klik.
---

Setelah impor data massal, tabel Anda bisa berisi data duplikat. Alamat email yang sama dua kali, kode produk yang sama tiga kali... Membersihkannya secara manual melelahkan sekaligus berisiko.

Kini Anda dapat menanganinya dengan tombol **Bersihkan duplikat** di Editor Tabel.

## Cara menggunakannya?

1. **Kolom mana yang diperiksa?** — Misalnya, pilih kolom `email`. Baris dengan email yang sama dianggap duplikat. Anda juga bisa memilih beberapa kolom, seperti `brand + product_code` sekaligus.

2. **Pratinjau jumlahnya dahulu** — Anda akan melihat jawaban atas "Berapa baris yang akan dihapus?" sebelum apa pun dihilangkan.

3. **Bersihkan** — Konfirmasi, dan baris duplikat dihapus. Data tertua di setiap grup dipertahankan, sisanya dihapus.

## Hal yang perlu diketahui

- **Tidak dapat dibatalkan.** Baris yang dihapus tidak bisa dipulihkan. Selalu lihat pratinjau dahulu.
- **Sangat cepat.** Selesai dalam hitungan detik meski ada jutaan baris.
- Jika ada baris yang terhubung ke tabel lain (foreign key), sistem akan memperingatkan Anda — referensi tersebut perlu diselesaikan dahulu.
