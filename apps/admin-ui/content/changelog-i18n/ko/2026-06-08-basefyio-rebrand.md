---
date: 2026-06-08
slug: basefyio-rebrand
title: "basefyio에 오신 것을 환영합니다 — 새 이름을 알려 드립니다"
kind: feature
version: v2.0.0
summary: Kolaybase는 이제 basefyio입니다. 새 이름, 새 도메인, 그리고 변함없이 강력한 백엔드 플랫폼입니다. 모든 CLI 명령, SDK, API가 업데이트되었습니다.
---

**Kolaybase가 이제 basefyio가 되었음**을 알려 드리게 되어 기쁩니다. 이번 리브랜딩에는 모든 개발자가 백엔드 개발을 손쉽게 할 수 있게 하겠다는 비전이 담겨 있습니다.

---

## 달라진 점

### 새 도메인

이제 모든 서비스는 **basefyio.com** 아래에서 제공됩니다:

- 대시보드: [app.basefyio.com](https://app.basefyio.com)
- API: [api.basefyio.com](https://api.basefyio.com)
- 웹사이트: [basefyio.com](https://basefyio.com)

### 새 CLI 명령

CLI 명령이 `kb`에서 `basefyio`(줄여서 `bf`)로 바뀌었습니다:

```bash
basefyio login
basefyio init
basefyio link
basefyio status
basefyio db push
```

### 새 SDK 패키지

JavaScript/TypeScript SDK의 이름이 바뀌었습니다:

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

### 변경된 환경 변수

모든 환경 변수의 접두사가 `KOLAYBASE_*`에서 `BASEFYIO_*`로 바뀌었습니다:

| 이전 | 이후 |
|--------|-------|
| `KOLAYBASE_API_URL` | `BASEFYIO_API_URL` |
| `KOLAYBASE_ANON_KEY` | `BASEFYIO_ANON_KEY` |
| `KOLAYBASE_SERVICE_KEY` | `BASEFYIO_SERVICE_KEY` |
| `KOLAYBASE_PROJECT_ID` | `BASEFYIO_PROJECT_ID` |
| `KOLAYBASE_DATABASE_URL` | `BASEFYIO_DATABASE_URL` |

---

## 달라지지 않은 점

- **데이터** — 모든 데이터베이스, 스토리지 버킷, 인증 realm은 그대로입니다
- **API 키** — 기존 키는 계속 작동합니다
- **핵심 기능** — 이름만 새로워졌을 뿐 모든 것이 이전과 똑같이 작동합니다

---

## 이전 안내

1. **CLI 업데이트**: `npm install -g basefyio-cli`를 실행하세요
2. **SDK 업데이트**: `package.json`에서 `kolaybase-js`를 `basefyio-js`로 바꾸세요
3. **환경 변수 업데이트**: `KOLAYBASE_*` 변수의 이름을 `BASEFYIO_*`로 바꾸세요
4. **import 업데이트**: `KolaybaseClient`는 이제 `basefyioClient`입니다
5. **즐겨찾기 업데이트**: 대시보드 주소는 이제 `app.basefyio.com`입니다
