---
date: 2026-06-09
slug: dashboard-realtime-and-ux
title: "Dashboard Real-time, Desain Ulang Editor Tabel & Peningkatan UX"
kind: improvement
version: v2.1.0
summary: Semua halaman dashboard kini diperbarui secara real-time tanpa refresh halaman. Editor Tabel memiliki tata letak lebih bersih dengan ruang layar lebih luas untuk data. Ditambah notifikasi changelog baru, modal impor yang lebih pintar, dan perbaikan kenyamanan.
---

## Real-time di mana-mana

Seluruh dashboard kini langsung mencerminkan perubahan tanpa perlu me-refresh halaman.

- **Folder & Tag** kini disiarkan lewat event real-time. Membuat, mengganti nama, atau menghapus folder atau tag langsung terlihat oleh semua anggota tim.
- **Dashboard Utama** otomatis memperbarui jumlah proyek, daftar anggota, dan statistik saat ada aktivitas tim apa pun.
- **Penagihan, Pengaturan Tim, dan semua halaman lainnya** tetap sinkron lewat sistem event real-time bersama.

---

## Desain ulang Editor Tabel

Editor Tabel mendapat perombakan tata letak untuk memaksimalkan area data:

- Judul "Editor Tabel" yang berdiri sendiri dihapus untuk menghemat ruang vertikal.
- Tombol aksi (Impor Data, Bersihkan Duplikat, Tabel Baru) kini menyatu dengan bilah tab, tersusun ringkas di samping tab tabel yang terbuka.
- Area grid data kini lebih tinggi dan lebih menonjol.

---

## Popup notifikasi changelog

Popup "Yang Baru" muncul di pojok kanan bawah halaman dashboard mana pun saat entri changelog baru diterbitkan.

- Klik popup untuk membaca entri changelog lengkap.
- Tutup dengan tombol X dan popup tidak akan muncul lagi untuk entri tersebut.
- Popup otomatis tersembunyi saat impor sedang berjalan agar tidak menutupi.

---

## Stabilitas modal impor

Modal impor Supabase tidak lagi bisa tertutup secara tidak sengaja saat impor berlangsung:

- Mengklik di luar modal atau menekan Escape saat mengimpor tidak lagi menutupnya.
- Tombol minimalkan (−) tetap tersedia jika Anda sengaja ingin menjalankan impor di latar belakang.

---

## Koleksi NoSQL

basefyio kini menyertakan penyimpanan dokumen NoSQL lengkap yang dibangun di atas PostgreSQL JSONB — tanpa database eksternal.

- **Editor Koleksi**: UI khusus baru di setiap proyek untuk membuat koleksi, menyisipkan dokumen JSON, melakukan query dengan filter, dan mengelola indeks — semuanya dari dashboard.
- **Operasi CRUD**: Sisipkan satu atau banyak dokumen, pembaruan sebagian (merge) atau penggantian penuh, hapus berdasarkan ID atau filter.
- **Query**: Filter dokumen dengan sintaks JSON (mis. `{"status":"active"}`), urutkan berdasarkan field apa pun, ambil field tertentu, dan paginasi hasil.
- **Manajemen indeks**: Buat indeks pada field dokumen langsung dari UI agar query lebih cepat.
- **REST API publik**: Setiap operasi koleksi tersedia lewat REST API publik di `/rest/v1/collections/...` dengan autentikasi API key dan dukungan Row-Level Security.
- **Pencatatan aktivitas**: Semua operasi koleksi (buat, drop, sisip, perbarui, hapus) dicatat ke aliran aktivitas proyek.

---

## Peningkatan lainnya

- **Perlindungan tim bawaan**: Tim pribadi (bawaan) Anda tidak lagi bisa dihapus dari UI. Ganti nama tetap bisa.
- **Pintasan konfirmasi hapus**: Mengklik nama proyek yang ditebalkan di dialog konfirmasi hapus kini otomatis mengisi kotak isian, bukan menyalin ke clipboard.
- **Penghitung sampah**: Bagian Sampah di sidebar selalu menampilkan jumlah item, meski kosong.
- **Sampah Semua Tim**: Melihat proyek yang dihapus kini berfungsi dengan benar saat "Semua Tim" dipilih.
