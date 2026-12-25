---
date: 2026-06-12
slug: realtime-data-changes
title: "Gerçek zamanlı — uygulamanız için canlı INSERT/UPDATE/DELETE olayları"
kind: feature
version: v2.4.0
summary: Gerçek zamanlı geldi. Tablo veya koleksiyon bazında açın, ardından uygulamanızdan bf.realtime.subscribe() ile abone olun — her ekleme, güncelleme ve silme bağlı istemcilere anında iletilir.
---

## Veri değişikliklerine abone olun

Uygulamanız artık canlı veritabanı değişikliklerini dinleyebiliyor:

```ts
const sub = bf.realtime.subscribe(
  { table: 'orders', event: 'INSERT' },
  (change) => console.log('new order:', change.new),
);
```

İlişkisel **tablolar** ve NoSQL **koleksiyonları** için çalışır; değişiklik türüne (`INSERT`, `UPDATE`, `DELETE` veya `*`) göre isteğe bağlı filtreleme yapılabilir. SDK otomatik olarak yeniden bağlanır; SDK kullanmıyorsanız düz `EventSource` da çalışır.

## Varlık bazında açma

Varsayılan olarak hiçbir şey yayınlanmaz. Gerçek zamanlıyı projenizde **Ayarlar → Gerçek zamanlı** bölümünden tablo/koleksiyon bazında açın — Supabase'in kullandığı açık yayın modelinin aynısı. Değişiklik olayları satırın tüm verisini taşır; bu yüzden bir varlığı açmak, satırlarının API anahtarına sahip olanlara yayınlanmasına onay vermeniz demektir.

## Olayları ne tetikler

- REST API yazmaları (`/api/rest/v1/{table}`)
- SDK yazmaları (`bf.from(...)`, koleksiyonlar, belgeler)
- Panel tablo editörü ve koleksiyon düzenlemeleri

SQL editöründen çalıştırılan ham SQL bu sürümde yayınlanmaz (olaylar API katmanında üretilir).

## Dokümanlar

Tam rehber: [basefyio.com/docs/realtime](https://basefyio.com/docs/realtime)
