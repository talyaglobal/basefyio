---
date: 2026-06-12
slug: database-management
title: "डेटाबेस मैनेजमेंट — इंडेक्स, triggers, फ़ंक्शन, extensions और RPC"
kind: feature
version: v2.5.0
summary: नया डेटाबेस टैब पूरा Postgres डेटाबेस मैनेजमेंट लाता है। लाखों रो पर तेज़ क्वेरी के लिए इंडेक्स बनाएँ, triggers सँभालें, pg_trgm और vector जैसे extensions चालू करें और ऐसे Postgres फ़ंक्शन लिखें जिन्हें /rpc से तुरंत API की तरह कॉल किया जा सके।
---

## नया डेटाबेस टैब

हर प्रोजेक्ट के साइडबार में अब **डेटाबेस** सेक्शन है, जिसमें चार मैनेजर हैं:

### इंडेक्स
DDL लिखे बिना बड़ी टेबल पर क्वेरी तेज़ करें। टेबल चुनें, कॉलम चुनें, method चुनें (btree, hash, GIN, GiST, BRIN), चाहें तो unique रखें — बस। मौजूदा इंडेक्स अपना आकार और पूरी परिभाषा दिखाते हैं; एक क्लिक में drop करें।

### Triggers
`INSERT`/`UPDATE`/`DELETE` पर `BEFORE`/`AFTER` triggers बनाएँ, जो आपके डेटाबेस फ़ंक्शन से जुड़े हों। toggle से चालू/बंद करें — SQL की ज़रूरत नहीं।

### फ़ंक्शन → तुरंत API (RPC)
Postgres फ़ंक्शन लिखें और वह तुरंत HTTP एंडपॉइंट की तरह कॉल किया जा सकता है:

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

RPC कॉल कॉल करने वाले के row-level-security रोल के तहत चलती हैं, ठीक बाकी डेटा API की तरह — आपके छोटे कस्टम API, बिना कोई सर्वर डिप्लॉय किए।

### Extensions
toggle से चुनिंदा PostgreSQL extensions चालू करें: `pg_trgm` (तेज़ fuzzy टेक्स्ट सर्च), `vector` (एम्बेडिंग), `uuid-ossp`, `pgcrypto`, `citext`, `unaccent`, `ltree` और अन्य। डेटा की संरचना बदले बिना लाखों रो की सर्च तेज़ करने के लिए बढ़िया।

सभी ऑपरेशन प्रोजेक्ट के activity log में दर्ज होते हैं।
