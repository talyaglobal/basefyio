---
date: 2026-05-21
slug: tenant-embeddings-api
title: Embeddings API — अपने ऐप में semantic सर्च और RAG बनाएँ
kind: feature
version: v1.1.1
summary: अपने प्रोजेक्ट डेटाबेस पर pgvector चालू करें, आसान REST API से embeddings स्टोर करें, और कुछ मिनटों में अपने एप्लिकेशन में semantic सर्च या RAG जोड़ें।
---

अब तक हमारी AI-आधारित semantic सर्च basefyio के अपने एडमिन डैशबोर्ड तक सीमित थी — आपकी SQL history, स्कीमा और activity log खोजना। आप इसे **अपने** एप्लिकेशन में AI फ़ीचर बनाने के लिए इस्तेमाल नहीं कर सकते थे।

आज यह बदलता है।

## नया क्या है?

हर basefyio प्रोजेक्ट अब सीधे अपने डेटाबेस पर **pgvector** चालू कर सकता है और vector embeddings स्टोर, खोजने और प्रबंधित करने के लिए नया **Embeddings REST API** इस्तेमाल कर सकता है। इससे आपको यह बनाने के लिए ज़रूरी सब कुछ मिलता है:

- **Semantic सर्च** — सटीक keyword नहीं, अर्थ से सामग्री खोजें
- **RAG (Retrieval-Augmented Generation)** — LLM के जवाब से पहले उसे प्रासंगिक context दें
- **Recommendation engine** — मिलते-जुलते आइटम, लेख या प्रोडक्ट सामने लाएँ
- **AI-आधारित FAQ / knowledge base** — यूज़र के सवालों को सबसे अच्छे जवाब से मिलाएँ

यह सब आपके प्रोजेक्ट के अपने PostgreSQL डेटाबेस पर चलता है। कोई बाहरी vector डेटाबेस नहीं, कोई third-party सेवा नहीं, कोई अतिरिक्त बिलिंग नहीं।

---

## इसे कैसे चालू करें

1. डैशबोर्ड में अपना प्रोजेक्ट खोलें
2. बाएँ साइडबार में **AI / Embeddings** पर क्लिक करें
3. **pgvector** टॉगल चालू करें — यह आपके डेटाबेस में `vector` extension और embedding टेबल बनाता है
4. (वैकल्पिक) प्रति-प्रोजेक्ट **OpenAI API key** डालें, या प्लेटफ़ॉर्म-स्तर की key इस्तेमाल करने के लिए खाली छोड़ें

बस। आपका प्रोजेक्ट अब embeddings स्वीकार करने के लिए तैयार है।

---

## Embeddings स्टोर करना

अपनी टेक्स्ट सामग्री API को भेजें। basefyio OpenAI के `text-embedding-3-small` model से embedding vector अपने-आप बनाता है।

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

**मुख्य अवधारणाएँ:**

- **content** — embed करने का टेक्स्ट (अधिकतम 8,000 character)। यही vector में बदलता है।
- **namespace** — एक तार्किक समूह (जैसे `"faq"`, `"docs"`, `"products"`)। अपने embeddings बाँटने और किसी खास दायरे में खोजने के लिए इस्तेमाल करें।
- **metadata** — कोई भी JSON ऑब्जेक्ट। embedding के साथ रखा जाता और सर्च नतीजों में लौटता है। फ़िल्टर, दिखाने या अपने स्रोत डेटा से लिंक करने के लिए बढ़िया।

एक ही namespace में डुप्लिकेट सामग्री अपने-आप हटाई जाती है — वही टेक्स्ट दो बार भेजने से दूसरा रिकॉर्ड नहीं बनता।

### बैच स्टोर

एक कॉल में कई आइटम तक स्टोर करें:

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

## Embeddings खोजना

असली ताकत यहाँ है। keyword से नहीं, **अर्थ** से खोजें:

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

क्वेरी `"forgot my password"` `"How do I reset my password?"` से मेल खाती है, भले ही उनमें कोई सटीक शब्द साझा न हो। सिस्टम समझता है कि दोनों का मतलब एक है।

**रिस्पॉन्स:**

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

- **score** — 0 से 1, ज़्यादा यानी ज़्यादा मिलता-जुलता
- **distance** — Cosine distance, कम यानी ज़्यादा मिलता-जुलता
- **threshold** — सिर्फ़ इस distance से करीब नतीजे लौटाएँ (डिफ़ॉल्ट 0.5)

### ब्राउज़र से खोजना

सर्च **anon key** से उपलब्ध है, इसलिए आप इसे सीधे अपने frontend से कॉल कर सकते हैं — सर्वर round-trip ज़रूरी नहीं। write एक्सेस (स्टोर/डिलीट) के लिए **service key** या प्रमाणित यूज़र टोकन चाहिए।

---

## इस API से RAG बनाना

एक आम RAG (Retrieval-Augmented Generation) flow ऐसा दिखता है:

1. **यूज़र सवाल पूछता है** आपके ऐप के चैट या सर्च बॉक्स में
2. **आपका backend सर्च एंडपॉइंट कॉल करता है** यूज़र के सवाल के साथ
3. **शीर्ष नतीजे लौटते हैं** — ये सामग्री के सबसे प्रासंगिक टुकड़े हैं
4. **आप वे नतीजे LLM को देते हैं** (जैसे GPT-4, Claude) सवाल के साथ context के रूप में
5. **LLM जवाब बनाता है** आपके असली डेटा पर आधारित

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

यही पूरी RAG pipeline है। तीन API कॉल, प्रबंधित करने के लिए कोई इंफ़्रास्ट्रक्चर नहीं।

---

## Embeddings डिलीट करना

ID से खास embeddings हटाएँ:

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "ids": ["a1b2c3d4-...", "e5f6g7h8-..."] }'
```

या पूरा namespace साफ़ करें (service key ज़रूरी):

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings/namespace \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "namespace": "old-docs" }'
```

---

## प्रमाणीकरण और एक्सेस नियंत्रण

| Action | anon key | प्रमाणित (JWT) | service key |
|--------|----------|-------------------|-------------|
| खोजें | हाँ | हाँ | हाँ |
| स्टोर | नहीं | हाँ | हाँ |
| ID से डिलीट | नहीं | हाँ | हाँ |
| namespace डिलीट | नहीं | नहीं | हाँ |
| स्थिति जाँचें | हाँ | हाँ | हाँ |

ब्राउज़र से read-only एक्सेस के लिए **anon key** इस्तेमाल करें। डेटा लिखने या डिलीट करने वाले backend operation के लिए **service key** इस्तेमाल करें।

---

## तकनीकी विवरण

- **Embedding model:** `text-embedding-3-small` (OpenAI) — 1536 dimension
- **इंडेक्स टाइप:** HNSW (cosine distance, m=16, ef_construction=64) — 10ms से कम में सर्च
- **स्टोरेज:** आपके प्रोजेक्ट का अपना PostgreSQL डेटाबेस, कोई बाहरी सेवा नहीं
- **डुप्लिकेट हटाना:** प्रति namespace SHA-256 content hash — वही टेक्स्ट कभी दो बार embed नहीं होता
- **Namespace:** एक प्रोजेक्ट के अंदर तार्किक हिस्से। FAQ, docs, products आदि अलग करने के लिए इस्तेमाल करें।
- **Metadata:** GIN इंडेक्स वाला JSONB कॉलम — आने वाली रिलीज़ में क्वेरी करने लायक

---

## प्रति-प्रोजेक्ट API key

हर प्रोजेक्ट की वैकल्पिक रूप से अपनी OpenAI API key हो सकती है। सेट न हो तो प्लेटफ़ॉर्म-स्तर की key इस्तेमाल होती है। यह तब उपयोगी है जब:

- अलग प्रोजेक्ट अलग ग्राहकों या बिलिंग इकाइयों के हों
- आप प्रति प्रोजेक्ट OpenAI खर्च ट्रैक करना चाहें
- किसी प्रोजेक्ट को बेहतर rate limit वाली ऊँचे tier की API key चाहिए

इसे अपनी प्रोजेक्ट सेटिंग के **AI / Embeddings** पेज से, या admin API से सेट करें:

```bash
curl -X POST https://your-api.basefyio.com/projects/YOUR_PROJECT_ID/embeddings/api-key \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{ "apiKey": "sk-..." }'
```

---

## बंद करना

किसी प्रोजेक्ट के लिए embeddings बंद करनी हों, तो **AI / Embeddings** पेज पर टॉगल बंद करें। टेबल और डेटा बने रहते हैं — कुछ डिलीट नहीं होता। दोबारा चालू करने तक API कॉल एरर लौटाएँगी।

दोबारा डिप्लॉय की ज़रूरत नहीं। कोई डेटा नहीं खोता।
