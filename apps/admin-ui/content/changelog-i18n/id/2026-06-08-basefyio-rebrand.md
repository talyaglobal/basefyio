---
date: 2026-06-08
slug: basefyio-rebrand
title: "Selamat datang di basefyio — Kami Punya Nama Baru"
kind: feature
version: v2.0.0
summary: Kolaybase kini menjadi basefyio. Nama baru, domain baru, platform backend tangguh yang sama. Semua perintah CLI, SDK, dan API telah diperbarui.
---

Dengan gembira kami umumkan bahwa **Kolaybase kini menjadi basefyio**. Perubahan merek ini mencerminkan visi kami untuk membuat pengembangan backend terasa mudah bagi developer di mana pun.

---

## Apa yang berubah

### Domain baru

Semua layanan kini berada di **basefyio.com**:

- Dashboard: [app.basefyio.com](https://app.basefyio.com)
- API: [api.basefyio.com](https://api.basefyio.com)
- Situs web: [basefyio.com](https://basefyio.com)

### Perintah CLI baru

Perintah CLI berubah dari `kb` menjadi `basefyio` (atau singkatnya `bf`):

```bash
basefyio login
basefyio init
basefyio link
basefyio status
basefyio db push
```

### Paket SDK baru

SDK JavaScript/TypeScript telah berganti nama:

```bash
npm install basefyio-js
```

```typescript
import { basefyioClient } from 'basefyio-js';

const client = new basefyioClient({
  projectId: 'your-project-id',
  anonKey: 'your-anon-key',
});
```

### Variabel lingkungan yang diperbarui

Semua awalan variabel lingkungan berubah dari `KOLAYBASE_*` menjadi `BASEFYIO_*`:

| Sebelum | Sesudah |
|--------|-------|
| `KOLAYBASE_API_URL` | `BASEFYIO_API_URL` |
| `KOLAYBASE_ANON_KEY` | `BASEFYIO_ANON_KEY` |
| `KOLAYBASE_SERVICE_KEY` | `BASEFYIO_SERVICE_KEY` |
| `KOLAYBASE_PROJECT_ID` | `BASEFYIO_PROJECT_ID` |
| `KOLAYBASE_DATABASE_URL` | `BASEFYIO_DATABASE_URL` |

---

## Yang tidak berubah

- **Data Anda** — semua database, bucket penyimpanan, dan realm auth tidak tersentuh
- **API key Anda** — key yang ada tetap berfungsi
- **Fungsi inti** — semuanya bekerja persis seperti sebelumnya, hanya dengan nama baru

---

## Panduan migrasi

1. **Perbarui CLI**: Jalankan `npm install -g basefyio-cli`
2. **Perbarui SDK**: Ganti `kolaybase-js` dengan `basefyio-js` di `package.json` Anda
3. **Perbarui variabel env**: Ubah nama variabel `KOLAYBASE_*` menjadi `BASEFYIO_*`
4. **Perbarui import**: `KolaybaseClient` kini menjadi `basefyioClient`
5. **Perbarui bookmark**: Dashboard kini berada di `app.basefyio.com`
