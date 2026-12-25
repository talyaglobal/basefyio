---
date: 2026-05-21
slug: tenant-embeddings-api
title: Embeddings API — 내 앱에 시맨틱 검색과 RAG 구축
kind: feature
version: v1.1.1
summary: 프로젝트 데이터베이스에서 pgvector를 켜고, 간단한 REST API로 임베딩을 저장해, 몇 분 만에 애플리케이션에 시맨틱 검색이나 RAG를 추가하세요.
---

지금까지 저희가 출시한 AI 기반 시맨틱 검색은 SQL 기록, 스키마, 활동 로그를 검색하는 basefyio 자체 관리 대시보드로 제한되었습니다. **여러분의** 애플리케이션에 AI 기능을 만드는 데는 사용할 수 없었습니다.

오늘부터 달라집니다.

## 무엇이 새로워졌나요?

이제 모든 basefyio 프로젝트는 자체 데이터베이스에서 직접 **pgvector**를 켜고, 새 **Embeddings REST API**로 벡터 임베딩을 저장, 검색, 관리할 수 있습니다. 다음을 만드는 데 필요한 모든 것을 제공합니다.

- **시맨틱 검색** — 정확한 키워드가 아니라 의미로 콘텐츠 찾기
- **RAG(Retrieval-Augmented Generation)** — LLM이 답하기 전에 관련 컨텍스트 제공
- **추천 엔진** — 비슷한 항목, 글, 제품 찾기
- **AI 기반 FAQ / 지식 베이스** — 사용자 질문을 가장 좋은 답과 연결

이 모든 것은 프로젝트 자체의 PostgreSQL 데이터베이스에서 실행됩니다. 외부 벡터 데이터베이스도, 제3자 서비스도, 추가 청구도 없습니다.

---

## 켜는 방법

1. 대시보드에서 프로젝트를 엽니다
2. 왼쪽 사이드바의 **AI / Embeddings**를 클릭합니다
3. **pgvector** 토글을 켭니다. 데이터베이스에 `vector` 확장 기능과 임베딩 테이블이 만들어집니다
4. (선택) 프로젝트별 **OpenAI API key**를 입력하거나, 비워 두어 플랫폼 수준 키를 사용합니다

끝입니다. 이제 프로젝트가 임베딩을 받을 준비가 되었습니다.

---

## 임베딩 저장

텍스트 콘텐츠를 API로 보내세요. basefyio가 OpenAI의 `text-embedding-3-small` 모델로 임베딩 벡터를 자동 생성합니다.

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

**핵심 개념:**

- **content** — 임베딩할 텍스트(최대 8,000자). 이것이 벡터로 변환됩니다.
- **namespace** — 논리적 묶음(예: `"faq"`, `"docs"`, `"products"`). 임베딩을 나누고 특정 범위 안에서 검색할 때 사용하세요.
- **metadata** — 임의의 JSON 객체. 임베딩과 함께 저장되고 검색 결과에 반환됩니다. 필터링, 표시, 원본 데이터 연결에 좋습니다.

같은 namespace 안의 중복 콘텐츠는 자동으로 중복 제거됩니다. 같은 텍스트를 두 번 보내도 두 번째 레코드가 생기지 않습니다.

### 일괄 저장

한 번의 호출로 여러 항목을 저장합니다.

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

## 임베딩 검색

여기서부터 강력해집니다. 키워드가 아니라 **의미**로 검색하세요.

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

쿼리 `"forgot my password"`는 정확히 일치하는 단어가 없어도 `"How do I reset my password?"`와 일치합니다. 시스템이 같은 의미라는 것을 이해합니다.

**응답:**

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

- **score** — 0~1, 높을수록 더 비슷합니다
- **distance** — 코사인 거리, 낮을수록 더 비슷합니다
- **threshold** — 이 거리보다 가까운 결과만 반환합니다(기본 0.5)

### 브라우저에서 검색

검색은 **anon key**로 사용할 수 있으므로 프런트엔드에서 직접 호출할 수 있고 서버 왕복이 필요 없습니다. 쓰기 액세스(저장/삭제)에는 **service key**나 인증된 사용자 토큰이 필요합니다.

---

## 이 API로 RAG 만들기

일반적인 RAG(Retrieval-Augmented Generation) 흐름은 다음과 같습니다.

1. 앱의 채팅이나 검색 상자에서 **사용자가 질문합니다**
2. **백엔드가** 사용자의 질문으로 **검색 엔드포인트를 호출합니다**
3. **상위 결과가 돌아옵니다.** 가장 관련 있는 콘텐츠 조각입니다
4. 질문과 함께 그 결과를 컨텍스트로 **LLM에 전달합니다**(예: GPT-4, Claude)
5. **LLM이** 실제 데이터에 근거한 **답변을 생성합니다**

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

이것이 RAG 파이프라인의 전부입니다. API 호출 세 번이며 관리할 인프라가 없습니다.

---

## 임베딩 삭제

ID로 특정 임베딩을 삭제합니다.

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "ids": ["a1b2c3d4-...", "e5f6g7h8-..."] }'
```

또는 namespace 전체를 지웁니다(service key 필요).

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings/namespace \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "namespace": "old-docs" }'
```

---

## 인증과 액세스 제어

| 작업 | anon key | 인증됨(JWT) | service key |
|--------|----------|-------------------|-------------|
| 검색 | 예 | 예 | 예 |
| 저장 | 아니요 | 예 | 예 |
| ID로 삭제 | 아니요 | 예 | 예 |
| namespace 삭제 | 아니요 | 아니요 | 예 |
| 상태 확인 | 예 | 예 | 예 |

브라우저의 읽기 전용 액세스에는 **anon key**를 사용하세요. 데이터를 쓰거나 삭제하는 백엔드 작업에는 **service key**를 사용하세요.

---

## 기술 세부 정보

- **임베딩 모델:** `text-embedding-3-small`(OpenAI) — 1536차원
- **인덱스 유형:** HNSW(코사인 거리, m=16, ef_construction=64) — 10ms 미만 검색
- **저장소:** 프로젝트 자체의 PostgreSQL 데이터베이스, 외부 서비스 없음
- **중복 제거:** namespace별 SHA-256 콘텐츠 해시 — 같은 텍스트는 두 번 임베딩하지 않음
- **Namespace:** 단일 프로젝트 안의 논리적 파티션. FAQ, 문서, 제품 등을 나누는 데 사용하세요.
- **Metadata:** GIN 인덱스가 있는 JSONB 열 — 향후 릴리스에서 쿼리 가능

---

## 프로젝트별 API 키

각 프로젝트는 선택적으로 자체 OpenAI API 키를 가질 수 있습니다. 설정하지 않으면 플랫폼 수준 키를 사용합니다. 다음과 같은 경우에 유용합니다.

- 프로젝트마다 고객이나 청구 주체가 다를 때
- 프로젝트별로 OpenAI 비용을 추적하려 할 때
- 프로젝트에 더 높은 속도 제한을 가진 상위 등급 API 키가 필요할 때

프로젝트 설정의 **AI / Embeddings** 페이지나 관리 API에서 설정하세요.

```bash
curl -X POST https://your-api.basefyio.com/projects/YOUR_PROJECT_ID/embeddings/api-key \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{ "apiKey": "sk-..." }'
```

---

## 끄기

프로젝트의 임베딩을 꺼야 하면 **AI / Embeddings** 페이지에서 토글을 끄세요. 테이블과 데이터는 보존되며 아무것도 삭제되지 않습니다. 다시 켜기 전까지 API 호출은 오류를 반환합니다.

재배포는 필요 없습니다. 데이터 손실도 없습니다.
