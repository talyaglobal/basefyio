---
date: 2026-05-18
slug: ai-semantic-search
title: Yapay zekâ destekli arama, RAG ve akıllı öneriler
kind: feature
version: v1.1.0
summary: Artık SQL geçmişinizde, tablo şemalarınızda ve proje etkinliklerinizde doğal dille arama yapabilirsiniz. Yapay zekâ asistanı projenizi gerçekten anlıyor.
---

Şimdiye kadar SQL geçmişinizde arama yaparken ne yazdığınızı birebir hatırlamanız gerekiyordu. Bir tablo adını yanlış yazdıysanız hiçbir sonuç çıkmazdı.

Artık değil.

## Neler değişti?

Üç büyük özellik aynı anda yayında. Hepsi birbiriyle bağlantılı ve arka planda sessizce çalışıyor.

---

### 1. Anlamsal arama

Artık SQL sorgularınızda, tablo şemalarınızda ve proje etkinliklerinizde **anlama göre** arama yapabilirsiniz.

“users tablosundaki son kayıtlar” yazın, `SELECT * FROM users ORDER BY created_at DESC` sorgusunu bulsun. Birebir kelime eşleşmesi aramaz; ne demek istediğinizi anlar.

**Neler aranabiliyor?**

- Çalıştırdığınız tüm SQL sorguları
- Projenizin tablo yapıları (her tablo bir parça olarak indekslenir)
- Proje etkinlik geçmişi
- Geri bildirim ve sorun geçmişi

Her şey arka planda otomatik olarak indekslenir. Siz yalnızca arayın.

---

### 2. RAG — Yapay zekâ asistanı artık projenizi gerçekten tanıyor

AI Chat'te bir soru sorduğunuzda sistem artık projenizden ilgili bağlamı otomatik olarak bulup yapay zekâya iletiyor.

Önceden yapay zekâ asistanı şemanızla ilgili genel sorular sorar veya genel örnekler verirdi. Artık şunun gibi şeyler söyleyebiliyor:

> "Daha önce `orders` tablosunda şu sorguyu çalıştırmıştınız: `SELECT status, COUNT(*) FROM orders GROUP BY status` — bu kalıba bakarak şunu öneririm..."

Sizin bir şey yapmanız gerekmiyor. Yapay zekâ, geçmişinizden ve şemanızdan bağlamı kendiliğinden alıyor.

**Nasıl çalışıyor?**

Sorunuzu yazarsınız → sistem en ilgili içeriği bulur (tablo şemanız, son sorgular, hata kalıpları) → bunları yapay zekâya bağlam olarak verir → yapay zekâ yanıt verirken bu bağlamı kullanır.

Tüm bu süreç 300-500ms'de tamamlanır. Fark etmezsiniz ama yanıtların kalitesi belirgin biçimde arttı.

---

### 3. Akıllı sorgu önerileri

SQL editöründe bir sorgu çalıştırdıktan sonra artık “Benzer sorgular” bölümünü göreceksiniz.

- **Aynı projedeki benzer sorgular** — Daha önce benzer bir şey yazdıysanız karşınıza çıkar
- **Ekibinizdeki diğer projelerden kalıplar** — Başka bir projede benzer bir tablo yapısı varsa ve benzer bir sorgu yazılmışsa o kalıbı görebilirsiniz

Her şey kosinüs benzerliğiyle çalışır: birebir kelime eşleşmesine göre değil, “bu benziyor” mantığıyla eşleştirir.

---

## Teknik merakı olanlar için

Tüm bu özellikler **pgvector** üzerine kuruldu. PostgreSQL veritabanınızın içinde; ayrı bir servis veya ücretli bir üçüncü taraf bağımlılığı yok.

- Embedding modeli: `text-embedding-3-small` (OpenAI)
- İndeks türü: HNSW (kosinüs uzaklığı, m=16)
- Arama stratejisi: Anlamsal + anahtar kelime (pg_trgm) hibrit arama, Reciprocal Rank Fusion ile birleştirilir
- Günlük token limiti: Yapılandırılabilir (varsayılan 1M token/gün)

Her şey kendi OpenAI API anahtarınızı kullanır. Ek maliyet yok.

---

## Şimdilik

İndeksleme otomatik çalışıyor: bugünden itibaren çalıştırdığınız her SQL sorgusu ve oluşturduğunuz her tablo otomatik olarak indeksleniyor.

Mevcut veriler için geriye dönük doldurma çalıştırabilirsiniz:

```bash
npm run embeddings:backfill:dry   # preview how much data exists first
npm run embeddings:backfill       # run it
```

Devre dışı bırakmak için tek bir ortam değişkeni yeterli:

```
EMBEDDING_ENABLED=false
```

Her şey normal şekilde çalışmaya devam eder, yalnızca yapay zekâ özellikleri kapanır.
