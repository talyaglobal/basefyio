---
date: 2026-05-21
slug: tenant-embeddings-api
title: Embeddings API — Kendi Uygulamanıza Anlamsal Arama ve RAG Ekleyin
kind: feature
version: v1.1.1
summary: Proje veritabanınızda pgvector'ü açın, embedding'leri basit bir REST API ile saklayın ve uygulamanıza dakikalar içinde anlamsal arama veya RAG ekleyin.
---

Şimdiye kadar yayınladığımız yapay zekâ destekli anlamsal arama basefyio'nun kendi yönetim paneliyle sınırlıydı: SQL geçmişinizde, şemalarınızda ve etkinlik günlüklerinizde arama. **Kendi** uygulamanızda yapay zekâ özellikleri kurmak için kullanamıyordunuz.

Bugün bu değişiyor.

## Yenilikler neler?

Her basefyio projesi artık **pgvector**'ü doğrudan kendi veritabanında açabiliyor ve vektör embedding'lerini saklamak, aramak ve yönetmek için yeni bir **Embeddings REST API** kullanabiliyor. Bu size şunları kurmak için gereken her şeyi veriyor:

- **Anlamsal arama** — İçeriği tam anahtar sözcüklerle değil anlamıyla bulun
- **RAG (Retrieval-Augmented Generation)** — Bir LLM yanıt vermeden önce ona ilgili bağlamı verin
- **Öneri motorları** — Benzer öğeleri, makaleleri veya ürünleri öne çıkarın
- **Yapay zekâ destekli SSS / bilgi tabanı** — Kullanıcı sorularını en iyi yanıtla eşleştirin

Tüm bunlar projenizin kendi PostgreSQL veritabanında çalışıyor. Harici vektör veritabanı yok, üçüncü taraf servis yok, ek fatura yok.

---

## Nasıl açılır

1. Projenizi panelde açın
2. Sol kenar çubuğunda **AI / Embeddings**'e tıklayın
3. **pgvector** anahtarını açın; bu, veritabanınızda `vector` eklentisini ve embedding tablolarını oluşturur
4. (İsteğe bağlı) Proje bazında bir **OpenAI API key** girin veya platform düzeyindeki anahtarı kullanmak için boş bırakın

Bu kadar. Projeniz artık embedding kabul etmeye hazır.

---

## Embedding saklama

Metin içeriğinizi API'ye gönderin. basefyio embedding vektörünü OpenAI'nin `text-embedding-3-small` modeliyle otomatik üretir.

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "content": "How do I reset my password?",
    "namespace": "faq",
    "metadata": { "category": "auth", "priority": "high" }
  }'
```

**Temel kavramlar:**

- **content** — Embed edilecek metin (en fazla 8.000 karakter). Vektöre dönüştürülen budur.
- **namespace** — Mantıksal bir gruplama (örneğin `"faq"`, `"docs"`, `"products"`). Embedding'lerinizi bölümlere ayırmak ve belirli bir kapsamda aramak için kullanın.
- **metadata** — Herhangi bir JSON nesnesi. Embedding'le birlikte saklanır ve arama sonuçlarında döner. Filtreleme, gösterim veya kaynak verinize geri bağlantı için idealdir.

Aynı namespace içindeki yinelenen içerik otomatik olarak tekilleştirilir; aynı metni iki kez göndermek ikinci bir kayıt oluşturmaz.

### Toplu saklama

Tek çağrıda birçok öğe saklayın:

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings/batch \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "items": [
      { "content": "How do I reset my password?", "namespace": "faq" },
      { "content": "Where can I find my invoices?", "namespace": "faq" },
      { "content": "How to enable two-factor auth?", "namespace": "faq" }
    ]
  }'
```

---

## Embedding arama

Asıl güç burada başlıyor. Anahtar sözcükle değil **anlamla** arayın:

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings/search \
  -H "apikey: YOUR_ANON_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "forgot my password",
    "namespace": "faq",
    "limit": 5,
    "threshold": 0.5
  }'
```

`"forgot my password"` sorgusu, tek bir ortak sözcükleri olmasa da `"How do I reset my password?"` ile eşleşir. Sistem aynı şeyi kastettiklerini anlar.

**Yanıt:**

```json
[
  {
    "id": "a1b2c3d4-...",
    "namespace": "faq",
    "content": "How do I reset my password?",
    "metadata": { "category": "auth", "priority": "high" },
    "distance": 0.18,
    "score": 0.82
  }
]
```

- **score** — 0 ile 1 arası; yüksek olan daha benzer demektir
- **distance** — Kosinüs uzaklığı; düşük olan daha benzer demektir
- **threshold** — Yalnızca bu uzaklıktan yakın sonuçları döndürür (varsayılan 0,5)

### Tarayıcıdan arama

Arama **anon anahtarıyla** kullanılabilir; yani onu doğrudan ön ucunuzdan çağırabilirsiniz, sunucu gidiş dönüşü gerekmez. Yazma erişimi (saklama/silme) **servis anahtarı** veya kimliği doğrulanmış kullanıcı token'ı gerektirir.

---

## Bu API ile RAG kurmak

Tipik bir RAG (Retrieval-Augmented Generation) akışı şöyledir:

1. **Kullanıcı bir soru sorar**: uygulamanızın sohbetinde veya arama kutusunda
2. **Arka ucunuz arama endpoint'ini çağırır**: kullanıcının sorusuyla
3. **En iyi sonuçlar döner**: bunlar en ilgili içerik parçalarıdır
4. **Bu sonuçları bir LLM'e verirsiniz** (örneğin GPT-4, Claude): sorunun yanında bağlam olarak
5. **LLM bir yanıt üretir**: gerçek verinize dayanarak

```js
// Step 1: Search for relevant context
const searchRes = await fetch('/rest/v1/embeddings/search', {
  method: 'POST',
  headers: { 'apikey': ANON_KEY, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: userQuestion, namespace: 'docs', limit: 5 }),
});
const results = await searchRes.json();

// Step 2: Build the prompt with context
const context = results.map(r => r.content).join('\n\n');
const prompt = `Answer the question based on the following context:

${context}

Question: ${userQuestion}`;

// Step 3: Send to your LLM of choice
const answer = await callYourLLM(prompt);
```

RAG hattının tamamı bu kadar. Üç API çağrısı, yönetilecek altyapı yok.

---

## Embedding silme

Belirli embedding'leri ID ile kaldırın:

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "ids": ["a1b2c3d4-...", "e5f6g7h8-..."] }'
```

Veya tüm bir namespace'i silin (servis anahtarı gerektirir):

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings/namespace \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "namespace": "old-docs" }'
```

---

## Kimlik doğrulama ve erişim denetimi

| İşlem | anon anahtarı | authenticated (JWT) | servis anahtarı |
|--------|----------|-------------------|-------------|
| Arama | Evet | Evet | Evet |
| Saklama | Hayır | Evet | Evet |
| ID'lerle silme | Hayır | Evet | Evet |
| Namespace silme | Hayır | Hayır | Evet |
| Durum kontrolü | Evet | Evet | Evet |

Tarayıcıdan salt okunur erişim için **anon anahtarını** kullanın. Veri yazan veya silen arka uç işlemleri için **servis anahtarını** kullanın.

---

## Teknik ayrıntılar

- **Embedding modeli:** `text-embedding-3-small` (OpenAI) — 1536 boyut
- **İndeks türü:** HNSW (kosinüs uzaklığı, m=16, ef_construction=64) — 10 ms altı arama
- **Depolama:** Projenizin kendi PostgreSQL veritabanı, harici servis yok
- **Tekilleştirme:** namespace başına SHA-256 içerik özeti — aynı metin asla iki kez embed edilmez
- **Namespace'ler:** Tek bir proje içinde mantıksal bölümler. SSS, dokümanlar, ürünler vb. ayırmak için kullanın.
- **Metadata:** GIN indeksli JSONB sütunu — gelecek sürümlerde sorgulanabilir

---

## Proje bazında API anahtarı

Her projenin isteğe bağlı olarak kendi OpenAI API anahtarı olabilir. Ayarlanmazsa platform düzeyindeki anahtar kullanılır. Bu şu durumlarda yararlıdır:

- Farklı projeler farklı müşterilere veya faturalandırma birimlerine ait
- OpenAI maliyetlerini proje bazında izlemek istiyorsunuz
- Bir projenin daha iyi istek sınırlarına sahip üst düzey bir API anahtarına ihtiyacı var

Proje ayarlarınızdaki **AI / Embeddings** sayfasından veya yönetim API'siyle ayarlayın:

```bash
curl -X POST https://your-api.basefyio.com/projects/YOUR_PROJECT_ID/embeddings/api-key \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{ "apiKey": "sk-..." }'
```

---

## Devre dışı bırakma

Bir proje için embedding'leri kapatmanız gerekirse **AI / Embeddings** sayfasında anahtarı kapatın. Tablolar ve veriler korunur; hiçbir şey silinmez. Yeniden açana kadar API çağrıları hata döndürür.

Yeniden deploy gerekmez. Veri kaybı yok.
