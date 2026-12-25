---
date: 2026-06-12
slug: nosql-query-editor
title: "NoSQL प्रोजेक्ट के लिए क्वेरी एडिटर — JS क्वेरी और एग्रीगेशन पाइपलाइन"
kind: feature
version: v2.3.0
summary: NoSQL प्रोजेक्ट को पूरा क्वेरी एडिटर मिलता है। एंटिटी और कलेक्शन पर SDK जैसी JS क्वेरी लिखें, और जिन engines में सपोर्ट है वहाँ MongoDB जैसी एग्रीगेशन पाइपलाइन चलाएँ — सब कुछ डैशबोर्ड से।
---

## JS क्वेरी मोड

NoSQL प्रोजेक्ट में अब SQL एडिटर की जगह **क्वेरी** एडिटर दिखता है। क्वेरी ठीक वैसे लिखें जैसे SDK से लिखते हैं:

```js
collection('orders')
  .find({ status: 'paid', total: { $gte: 100 } })
  .sort({ _createdAt: -1 })
  .limit(50)
```

- **Data Engine एंटिटी** और **NoSQL कलेक्शन** दोनों पर काम करता है — एडिटर लक्ष्य अपने-आप पहचानता है
- पूरे फ़िल्टर ऑपरेटर: `$eq $ne $gt $gte $lt $lte $in $nin $contains $containsAny $exists $regex $iregex $like $ilike` और साथ में `$and / $or / $not`
- `.sort()`, `.limit()`, `.skip()`, `.select()`, `.count()` चेन method
- क्वेरी **parse की जाती है, evaluate कभी नहीं** — एक बंद grammar, लाइन/कॉलम के सटीक एरर, कोई code execution नहीं
- नाम बदलने, सेव की हुई क्वेरी, टेबल/JSON नतीजा व्यू, Markdown/JSON कॉपी और Excel एक्सपोर्ट वाला multi-tab एडिटर

## एग्रीगेशन मोड

पाइपलाइन सपोर्ट करने वाले data engine पर एडिटर में **एग्रीगेशन** मोड का toggle आता है:

```json
[
  { "$match": { "status": "active" } },
  { "$group": { "_id": "customer.city", "orders": { "$count": null }, "revenue": { "$sum": "total" } } },
  { "$sort": { "revenue": -1 } },
  { "$limit": 10 }
]
```

- Stage: `$match $project $unwind $group $sort $limit $skip`
- Accumulator: `$count $sum $avg $min $max`
- पाइपलाइन सर्वर पर जाँची जाती हैं; खतरनाक stage (`$lookup`, `$out`, `$merge`, `$function`, `$where`) रोके जाते हैं
- हर पाइपलाइन अपने-आप आपके प्रोजेक्ट के दायरे में रहती है — tenant isolation सर्वर पर लागू होता है

जब प्रोजेक्ट का data engine पाइपलाइन सपोर्ट बताता है, तो मोड toggle अपने-आप दिखता है — कोई कॉन्फ़िगरेशन नहीं चाहिए।

## MongoDB engine का सपोर्ट

Data Engine में अब **MongoDB प्रोवाइडर** (`DATA_ENGINE_PROVIDER=mongodb`) है:

- एग्रीगेशन पाइपलाइन का native execution — पूरे एग्रीगेशन मोड सपोर्ट वाला पहला engine
- दूसरे engines जैसा ही डॉक्यूमेंट envelope और tenant isolation model
- `mongodb` driver वैकल्पिक निर्भरता है — जो डिप्लॉयमेंट इसे इस्तेमाल नहीं करते, उन्हें कुछ नया नहीं चाहिए

## सेव की हुई क्वेरी

सेव की हुई क्वेरी अब अपना dialect याद रखती हैं — कोई एग्रीगेशन दोबारा खोलने पर एग्रीगेशन मोड और लक्ष्य एंटिटी पहले से चुनी हुई मिलती है।
