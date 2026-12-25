---
date: 2026-06-12
slug: realtime-data-changes
title: "실시간 — 앱을 위한 INSERT/UPDATE/DELETE 라이브 이벤트"
kind: feature
version: v2.4.0
summary: 실시간 기능이 출시되었습니다. 테이블이나 컬렉션별로 켠 다음 앱에서 bf.realtime.subscribe()로 구독하면 모든 insert, update, delete가 연결된 클라이언트에 즉시 전달됩니다.
---

## 데이터 변경 구독

이제 앱에서 데이터베이스의 실시간 변경을 수신할 수 있습니다:

```ts
const sub = bf.realtime.subscribe(
  { table: 'orders', event: 'INSERT' },
  (change) => console.log('new order:', change.new),
);
```

관계형 **테이블**과 NoSQL **컬렉션**에서 작동하며, 변경 유형(`INSERT`, `UPDATE`, `DELETE` 또는 `*`)으로 선택적으로 필터링할 수 있습니다. SDK는 자동으로 다시 연결하며, SDK를 사용하지 않는다면 일반 `EventSource`도 작동합니다.

## 엔터티별 선택 적용

기본적으로는 아무것도 브로드캐스트하지 않습니다. 프로젝트의 **설정 → 실시간**에서 테이블/컬렉션별로 실시간을 켜세요. Supabase가 사용하는 것과 같은 명시적 게시 모델입니다. 변경 이벤트는 행 전체의 데이터를 담으므로, 엔터티를 켜는 것은 API 키 보유자에게 해당 행을 브로드캐스트하는 데 동의하는 것입니다.

## 이벤트가 발생하는 경우

- REST API 쓰기(`/api/rest/v1/{table}`)
- SDK 쓰기(`bf.from(...)`, 컬렉션, 문서)
- 대시보드 테이블 편집기 및 컬렉션 편집

SQL 편집기의 원시 SQL은 이 버전에서 브로드캐스트하지 않습니다(이벤트는 API 계층에서 생성됩니다).

## 문서

전체 가이드: [basefyio.com/docs/realtime](https://basefyio.com/docs/realtime)
