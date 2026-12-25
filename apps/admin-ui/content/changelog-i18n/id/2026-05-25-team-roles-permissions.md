---
date: 2026-05-25
slug: team-roles-permissions
title: Peran Tim & Kontrol Izin yang Rinci
kind: feature
version: v1.2.0
summary: Tim kini memiliki tiga peran — Owner, Admin, dan Member — dengan matriks izin yang sepenuhnya bisa disesuaikan. Setiap pemilik tim bisa mengatur persis apa yang boleh dilakukan Admin dan Member.
---

Mengelola tim dulunya serba semua atau tidak sama sekali. Anda adalah Owner dengan kendali penuh, atau Member yang bisa melakukan hampir segalanya kecuali mengelola tim itu sendiri. Itu menimbulkan masalah nyata: Anda tidak bisa mendelegasikan tanggung jawab tanpa memberikan akses terlalu banyak.

Hari ini itu berubah.

## Yang baru?

### Tiga peran, bukan dua

Setiap tim kini memiliki tiga peran yang berbeda:

- **Owner** — Kendali penuh. Satu-satunya yang bisa menghapus tim, mengalihkan kepemilikan, atau mengubah izin peran.
- **Admin** — Anggota tepercaya yang bisa mengelola operasi sehari-hari: mengundang orang, menghubungkan integrasi, membuat dan menghapus proyek.
- **Member** — Bisa bekerja di dalam proyek tetapi secara bawaan tidak punya akses administratif.

Untuk mengubah peran anggota, klik dropdown peran di samping namanya di Pengaturan Tim.

---

### Matriks izin per tim

Inilah kekuatan sebenarnya. Setiap Owner tim mendapat panel **Role Permissions** di Pengaturan Tim — sebuah tabel tempat Anda bisa menyalakan atau mematikan persis apa yang boleh dilakukan setiap peran.

Izin dikelompokkan dalam tiga kategori:

**Team Settings**
- Ganti nama tim
- Undang & undang ulang anggota
- Keluarkan anggota
- Kelola integrasi (GitHub, Vercel)

**Projects**
- Buat proyek
- Hapus proyek
- Pulihkan proyek terhapus
- Pindahkan proyek antar tim

**Billing**
- Lihat penagihan & tagihan
- Kelola paket & pembayaran

Setiap izin bisa dinyalakan atau dimatikan secara terpisah untuk peran Admin dan Member. Owner selalu punya akses penuh — kolom itu terkunci.

Setelah melakukan perubahan, tekan **Save Changes** di kanan bawah. Tidak ada yang disimpan sampai Anda mengonfirmasi secara tegas.

---

### Bawaan yang masuk akal

Saat Anda membuat tim baru atau memperbarui ke versi ini, bawaannya adalah:

| Izin | Admin | Member |
|---|---|---|
| Ganti nama tim | ✓ | — |
| Undang anggota | ✓ | — |
| Keluarkan anggota | ✓ | — |
| Kelola integrasi | ✓ | — |
| Buat proyek | ✓ | ✓ |
| Hapus proyek | ✓ | — |
| Pulihkan proyek | ✓ | — |
| Pindahkan proyek | ✓ | — |
| Lihat penagihan | ✓ | — |
| Kelola penagihan | — | — |

Ini hanya bawaan. Setiap Owner tim bisa menyesuaikannya dengan alur kerjanya.

---

### Apa yang dimungkinkan

Beberapa skenario nyata yang dibuka oleh fitur ini:

- **Freelancer dengan klien**: Jadikan klien Anda Member dengan hanya "Buat proyek" yang aktif. Mereka bisa membuat proyek tetapi tidak bisa menyentuh penagihan atau integrasi.
- **Agensi dengan developer**: Promosikan developer senior menjadi Admin sehingga mereka bisa mengundang anggota tim dan mengelola integrasi, sementara kendali penagihan tetap di tangan Anda.
- **Tim terbuka**: Aktifkan semua izin untuk Member jika Anda memercayai semua orang secara setara — sistem tidak memaksakan hierarki.

---

### Kontrol akses integrasi

Sebelumnya, anggota tim mana pun bisa menghubungkan atau memutus integrasi GitHub dan Vercel. Itu menimbulkan situasi di mana seseorang tanpa sengaja memutus integrasi bersama.

Kini, pengelolaan integrasi mematuhi matriks izin. Hanya pengguna dengan izin "Kelola integrasi" yang bisa menghubungkan atau memutus. Semua yang lain tetap bisa *memakai* integrasi yang terhubung — hanya tidak bisa mengubahnya.

---

## Catatan teknis

- Izin disimpan per tim di database, bukan secara global. Setiap tim punya konfigurasinya sendiri.
- Pemeriksaan izin terjadi di backend (API menolak request tidak sah) dan frontend (tombol disembunyikan bagi pengguna tanpa akses).
- Tim yang ada otomatis mendapat baris izin bawaan selama migrasi database — tidak perlu penyiapan manual.
- Peran Owner dikodekan tetap memiliki semua izin dan tidak bisa dibatasi.
