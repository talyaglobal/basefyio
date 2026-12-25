---
date: 2026-06-29
slug: auth-session-management
title: "Manajemen autentikasi & sesi lengkap — konsol Pengguna yang utuh"
kind: feature
version: v2.7.0
summary: Autentikasi proyek kini menjadi konsol identitas lengkap — daftar Pengguna yang lebih kaya dengan panel detail per pengguna, sesi aktif seluruh realm dengan pencabutan sekali klik, manajemen MFA, kebijakan brute-force dan kata sandi yang dapat dikonfigurasi, nomor telepon, serta IP klien asli dengan geolokasi.
---

## Konsol identitas sungguhan untuk setiap proyek

**Autentikasi** proyek berkembang dari daftar pengguna sederhana menjadi konsol identitas lengkap — manajemen sesi dan pengguna seperti yang Anda harapkan dari penyedia auth hosted. Semuanya ada di layar **Autentikasi** proyek Anda, dengan tab baru di samping **Pengguna**, **Pengaturan**, **Penyedia**, dan **Email** yang sudah ada.

## Pengguna — daftar lebih kaya + panel detail per pengguna

Tabel **Pengguna** kini menampilkan semuanya sekilas:

- **UID yang bisa disalin** — ambil ID pengguna mana pun dengan satu klik
- Nomor **telepon**
- Status **email terkonfirmasi**
- Tanggal **dibuat** dan status akun

Klik baris mana pun untuk membuka **panel detail** berisi gambaran lengkap satu pengguna:

- UID pengguna, status konfirmasi email, telepon & verifikasi telepon, status
- Waktu **dibuat** dan **terakhir masuk**
- **Jumlah sesi aktif** dan **penyedia masuk** pengguna (email + identitas OAuth tertaut seperti Google atau GitHub)
- Aksi sekali klik: **Edit**, **Atur kata sandi**, **Kirim pemulihan kata sandi**, **Kirim email verifikasi**, **Wajibkan pendaftaran MFA**, dan **Hapus pengguna**
- **Daftar sesi** milik pengguna dengan **Cabut** per sesi dan **Logout dari semua sesi**

## Sesi — lihat dan kendalikan siapa yang sedang masuk

Tab **Sesi** baru mencantumkan **setiap sesi aktif dari semua pengguna** di proyek, menampilkan pengguna, alamat IP, **lokasi**, klien yang digunakan, serta waktu mulai / akses terakhir. Anda dapat **mencabut sesi mana pun** seketika.

Agar benar-benar berguna:

- **IP klien asli** — masuk dan daftar lewat SDK kini meneruskan IP asli pengguna akhir ke server auth, sehingga sesi mencatat alamat klien sebenarnya, bukan alamat layanan internal.
- **Geolokasi** — setiap sesi diberi anotasi **Kota, Negara** (sebaik mungkin) yang diturunkan dari IP-nya (alamat privat ditampilkan sebagai `internal`). Sesi baru yang dibuat setelah rilis ini akan menampilkan IP dan lokasi asli.

## MFA — manajemen autentikasi multi-faktor

Tab **MFA** baru mencantumkan setiap pengguna dengan faktor terdaftar (aplikasi autentikator / kunci keamanan), menampilkan jenis faktor dan tanggal pendaftaran. Dari sini Anda dapat:

- **Hapus faktor** untuk mereset MFA pengguna (mereka mendaftar ulang pada login berikutnya)
- **Wajibkan pendaftaran MFA** untuk pengguna mana pun dari panel detailnya — mereka akan diminta menyiapkan autentikator saat masuk berikutnya

## Kebijakan — perlindungan brute-force & aturan kata sandi

Tab **Kebijakan** baru menulis kebijakan keamanan langsung ke proyek Anda:

- **Brute-force / penguncian** — aktifkan perlindungan dan atur jumlah maksimum gagal login, kenaikan waktu tunggu, waktu tunggu maksimum, dan penguncian permanen
- **Kebijakan kata sandi** — panjang minimum, kelas karakter wajib (huruf besar, huruf kecil, angka, karakter khusus), **riwayat kata sandi** (berapa kata sandi sebelumnya yang diingat), dan **masa berlaku** dalam hari

## Kenyamanan

- Panel detail pengguna kini terbuka sebagai overlay yang benar, berlapis tepat di atas navigasi atas.

Buka **Autentikasi → Sesi** di proyek mana pun, masuk dari perangkat lain, dan lihat sesi tersebut — beserta lokasinya — muncul. Lalu coba **Cabut** atau **Logout dari semua sesi**.
