---
date: 2026-06-08
slug: basefyio-rebrand
title: "basefyio में आपका स्वागत है — हमारा नया नाम"
kind: feature
version: v2.0.0
summary: Kolaybase अब basefyio है। नया नाम, नया डोमेन, वही शक्तिशाली बैकएंड प्लेटफ़ॉर्म। सभी CLI कमांड, SDK और API अपडेट कर दिए गए हैं।
---

हमें यह बताते हुए खुशी है कि **Kolaybase अब basefyio है**। यह रीब्रांड हर डेवलपर के लिए बैकएंड डेवलपमेंट को आसान बनाने के हमारे नज़रिए को दिखाता है।

---

## क्या बदला

### नया डोमेन

सभी सेवाएँ अब **basefyio.com** पर हैं:

- डैशबोर्ड: [app.basefyio.com](https://app.basefyio.com)
- API: [api.basefyio.com](https://api.basefyio.com)
- वेबसाइट: [basefyio.com](https://basefyio.com)

### नया CLI कमांड

CLI कमांड `kb` से बदलकर `basefyio` (या छोटे रूप में `bf`) हो गया है:

```bash
basefyio login
basefyio init
basefyio link
basefyio status
basefyio db push
```

### नया SDK पैकेज

JavaScript/TypeScript SDK का नाम बदल गया है:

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

### बदले हुए environment वैरिएबल

सभी environment वैरिएबल के prefix `KOLAYBASE_*` से बदलकर `BASEFYIO_*` हो गए हैं:

| पहले | अब |
|--------|-------|
| `KOLAYBASE_API_URL` | `BASEFYIO_API_URL` |
| `KOLAYBASE_ANON_KEY` | `BASEFYIO_ANON_KEY` |
| `KOLAYBASE_SERVICE_KEY` | `BASEFYIO_SERVICE_KEY` |
| `KOLAYBASE_PROJECT_ID` | `BASEFYIO_PROJECT_ID` |
| `KOLAYBASE_DATABASE_URL` | `BASEFYIO_DATABASE_URL` |

---

## क्या नहीं बदला

- **आपका डेटा** — सभी डेटाबेस, स्टोरेज बकेट और ऑथ realm जस के तस हैं
- **आपकी API key** — मौजूदा key काम करती रहेंगी
- **मुख्य सुविधाएँ** — सब कुछ ठीक पहले जैसा चलता है, बस नए नाम से

---

## माइग्रेशन गाइड

1. **CLI अपडेट करें**: `npm install -g basefyio-cli` चलाएँ
2. **SDK अपडेट करें**: अपने `package.json` में `kolaybase-js` की जगह `basefyio-js` रखें
3. **env वैरिएबल अपडेट करें**: `KOLAYBASE_*` वैरिएबल का नाम बदलकर `BASEFYIO_*` करें
4. **import अपडेट करें**: `KolaybaseClient` अब `basefyioClient` है
5. **बुकमार्क अपडेट करें**: डैशबोर्ड अब `app.basefyio.com` पर है
