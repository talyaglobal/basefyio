---
date: 2026-06-12
slug: database-management
title: "데이터베이스 관리 — 인덱스, 트리거, 함수, 확장 기능, RPC"
kind: feature
version: v2.5.0
summary: 새 데이터베이스 탭에서 Postgres 데이터베이스를 온전히 관리할 수 있습니다. 수백만 행에서도 빠른 쿼리를 위한 인덱스를 만들고, 트리거를 관리하고, pg_trgm과 vector 같은 확장 기능을 켜고, /rpc로 바로 API처럼 호출할 수 있는 Postgres 함수를 작성하세요.
---

## 새 데이터베이스 탭

이제 모든 프로젝트의 사이드바에 네 가지 관리 도구를 갖춘 **데이터베이스** 섹션이 있습니다:

### 인덱스
DDL을 작성하지 않고 큰 테이블의 쿼리를 빠르게 만드세요. 테이블을 고르고, 열을 선택하고, 방식(btree, hash, GIN, GiST, BRIN)을 정하고, 필요하면 unique를 지정하면 끝입니다. 기존 인덱스는 크기와 전체 정의가 표시되며 클릭 한 번으로 삭제할 수 있습니다.

### 트리거
`INSERT`/`UPDATE`/`DELETE`에 대한 `BEFORE`/`AFTER` 트리거를 만들어 데이터베이스 함수에 연결합니다. 토글로 켜고 끄며 SQL은 필요 없습니다.

### 함수 → 즉시 API(RPC)
Postgres 함수를 작성하면 바로 HTTP 엔드포인트로 호출할 수 있습니다:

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

RPC 호출은 나머지 데이터 API와 똑같이 호출자의 행 수준 보안 역할로 실행됩니다. 배포할 서버 없이 작은 맞춤 API를 갖게 됩니다.

### 확장 기능
엄선한 PostgreSQL 확장 기능을 토글로 켜세요: `pg_trgm`(빠른 유사 텍스트 검색), `vector`(임베딩), `uuid-ossp`, `pgcrypto`, `citext`, `unaccent`, `ltree` 등. 데이터를 재구성하지 않고 수백만 행 검색을 빠르게 만들기에 안성맞춤입니다.

모든 작업은 프로젝트 활동 로그에 기록됩니다.
