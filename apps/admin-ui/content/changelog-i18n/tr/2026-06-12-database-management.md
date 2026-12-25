---
date: 2026-06-12
slug: database-management
title: "Veritabanı yönetimi — indeksler, tetikleyiciler, fonksiyonlar, eklentiler ve RPC"
kind: feature
version: v2.5.0
summary: Yeni Veritabanı sekmesi eksiksiz Postgres veritabanı yönetimi getiriyor. Milyonlarca satırda hızlı sorgular için indeks oluşturun, tetikleyicileri yönetin, pg_trgm ve vector gibi eklentileri açın ve /rpc üzerinden anında API olarak çağrılabilen Postgres fonksiyonları yazın.
---

## Yeni Veritabanı sekmesi

Her projenin kenar çubuğunda artık dört yöneticili bir **Veritabanı** bölümü var:

### İndeksler
Büyük tablolardaki sorguları DDL yazmadan hızlandırın. Bir tablo seçin, sütunları belirleyin, yöntemi seçin (btree, hash, GIN, GiST, BRIN), isterseniz benzersiz yapın — bitti. Mevcut indeksler boyutlarını ve tam tanımlarını gösterir; tek tıkla kaldırılabilir.

### Tetikleyiciler
`INSERT`/`UPDATE`/`DELETE` üzerinde, veritabanı fonksiyonlarınıza bağlı `BEFORE`/`AFTER` tetikleyicileri oluşturun. Bir anahtarla açıp kapatın — SQL gerekmez.

### Fonksiyonlar → anında API'ler (RPC)
Bir Postgres fonksiyonu yazın, HTTP endpoint'i olarak hemen çağrılabilsin:

```sql
CREATE FUNCTION top_customers(min_total numeric)
RETURNS SETOF customers LANGUAGE sql AS $$
  SELECT * FROM customers WHERE total >= min_total ORDER BY total DESC LIMIT 10;
$$;
```

```ts
const rows = await bf.rpc('top_customers', { min_total: 1000 });
// or: POST /api/rest/v1/rpc/top_customers  { "min_total": 1000 }
```

RPC çağrıları, veri API'sinin geri kalanında olduğu gibi çağıranın satır düzeyinde güvenlik rolüyle çalışır — küçük özel API'leriniz, deploy edilecek sunucu yok.

### Eklentiler
Seçilmiş PostgreSQL eklentilerini bir anahtarla açın: `pg_trgm` (hızlı bulanık metin araması), `vector` (embedding), `uuid-ossp`, `pgcrypto`, `citext`, `unaccent`, `ltree` ve daha fazlası. Verinizi yeniden yapılandırmadan milyon satırlık aramaları hızlandırmak için birebir.

Tüm işlemler proje etkinlik günlüğüne kaydedilir.
