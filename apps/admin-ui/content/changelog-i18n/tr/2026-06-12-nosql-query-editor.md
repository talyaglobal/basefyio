---
date: 2026-06-12
slug: nosql-query-editor
title: "NoSQL projeleri için sorgu editörü — JS sorguları ve aggregation pipeline'ları"
kind: feature
version: v2.3.0
summary: NoSQL projeleri tam bir sorgu editörüne kavuştu. Entity ve koleksiyonlara karşı SDK tarzı JS sorguları yazın, destekleyen motorlarda MongoDB tarzı aggregation pipeline'ları çalıştırın — hepsi panelden.
---

## JS sorgu modu

NoSQL projelerinde artık SQL editörünün yerinde bir **Sorgu** editörü var. Sorguları SDK'da yazdığınız gibi yazın:

```js
collection('orders')
  .find({ status: 'paid', total: { $gte: 100 } })
  .sort({ _createdAt: -1 })
  .limit(50)
```

- Hem **Data Engine entity'leri** hem de **NoSQL koleksiyonları** ile çalışır — editör hedefi otomatik çözer
- Tüm filtre operatörleri: `$eq $ne $gt $gte $lt $lte $in $nin $contains $containsAny $exists $regex $iregex $like $ilike` ve `$and / $or / $not`
- `.sort()`, `.limit()`, `.skip()`, `.select()`, `.count()` zincir metotları
- Sorgular **ayrıştırılır, asla çalıştırılarak değerlendirilmez** — satır/sütun bilgisiyle net hata veren kapalı bir dil bilgisi; kod çalıştırılmaz
- Yeniden adlandırma, kayıtlı sorgular, tablo/JSON sonuç görünümleri, Markdown/JSON kopyalama ve Excel dışa aktarma içeren çok sekmeli editör

## Aggregation modu

Pipeline destekleyen veri motorlarında editöre bir **Aggregation** modu anahtarı ekleniyor:

```json
[
  { "$match": { "status": "active" } },
  { "$group": { "_id": "customer.city", "orders": { "$count": null }, "revenue": { "$sum": "total" } } },
  { "$sort": { "revenue": -1 } },
  { "$limit": 10 }
]
```

- Aşamalar: `$match $project $unwind $group $sort $limit $skip`
- Toplayıcılar: `$count $sum $avg $min $max`
- Pipeline'lar sunucu tarafında doğrulanır; tehlikeli aşamalar (`$lookup`, `$out`, `$merge`, `$function`, `$where`) engellenir
- Her pipeline otomatik olarak projenizle sınırlandırılır — kiracı yalıtımı sunucu tarafında uygulanır

Mod anahtarı, projenin veri motoru pipeline desteği bildirdiğinde otomatik görünür — yapılandırma gerekmez.

## MongoDB motoru desteği

Data Engine bir **MongoDB sağlayıcısı** kazandı (`DATA_ENGINE_PROVIDER=mongodb`):

- Yerel aggregation pipeline çalıştırma — Aggregation modunu tam destekleyen ilk motor
- Diğer motorlarla aynı belge zarfı ve kiracı yalıtım modeli
- `mongodb` sürücüsü isteğe bağlı bir bağımlılık — kullanmayan kurulumların yeni bir şeye ihtiyacı yok

## Kayıtlı sorgular

Kayıtlı sorgular artık kendi lehçesini hatırlıyor — bir aggregation'ı yeniden açtığınızda hedef entity seçili halde Aggregation modu geri geliyor.
