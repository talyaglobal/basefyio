---
date: 2026-06-08
slug: basefyio-rebrand
title: "basefyio'ya hoş geldiniz — yeni bir adımız var"
kind: feature
version: v2.0.0
summary: Kolaybase artık basefyio. Yeni ad, yeni alan adı, aynı güçlü backend platformu. Tüm CLI komutları, SDK'lar ve API'ler güncellendi.
---

**Kolaybase'in artık basefyio** olduğunu duyurmaktan heyecan duyuyoruz. Bu yeni marka, backend geliştirmeyi her yerdeki geliştiriciler için zahmetsiz kılma vizyonumuzu yansıtıyor.

---

## Neler değişti

### Yeni alan adı

Tüm servisler artık **basefyio.com** altında:

- Panel: [app.basefyio.com](https://app.basefyio.com)
- API: [api.basefyio.com](https://api.basefyio.com)
- Web sitesi: [basefyio.com](https://basefyio.com)

### Yeni CLI komutu

CLI komutu `kb` yerine artık `basefyio` (kısaca `bf`):

```bash
basefyio login
basefyio init
basefyio link
basefyio status
basefyio db push
```

### Yeni SDK paketi

JavaScript/TypeScript SDK'nın adı değişti:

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

### Güncellenen ortam değişkenleri

Tüm ortam değişkeni ön ekleri `KOLAYBASE_*` yerine `BASEFYIO_*` oldu:

| Önce | Sonra |
|--------|-------|
| `KOLAYBASE_API_URL` | `BASEFYIO_API_URL` |
| `KOLAYBASE_ANON_KEY` | `BASEFYIO_ANON_KEY` |
| `KOLAYBASE_SERVICE_KEY` | `BASEFYIO_SERVICE_KEY` |
| `KOLAYBASE_PROJECT_ID` | `BASEFYIO_PROJECT_ID` |
| `KOLAYBASE_DATABASE_URL` | `BASEFYIO_DATABASE_URL` |

---

## Neler değişmedi

- **Verileriniz** — tüm veritabanları, depolama bucket'ları ve kimlik doğrulama realm'leri olduğu gibi
- **API anahtarlarınız** — mevcut anahtarlar çalışmaya devam ediyor
- **Temel işlevler** — her şey eskisi gibi çalışıyor, yalnızca yeni bir adla

---

## Geçiş rehberi

1. **CLI'ı güncelleyin**: `npm install -g basefyio-cli` komutunu çalıştırın
2. **SDK'yı güncelleyin**: `package.json` dosyanızda `kolaybase-js` yerine `basefyio-js` yazın
3. **Ortam değişkenlerini güncelleyin**: `KOLAYBASE_*` değişkenlerinin adını `BASEFYIO_*` yapın
4. **Import'ları güncelleyin**: `KolaybaseClient` artık `basefyioClient`
5. **Yer imlerini güncelleyin**: Panel artık `app.basefyio.com` adresinde
