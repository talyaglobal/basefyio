---
date: 2026-06-12
slug: nosql-query-editor
title: "NoSQL 프로젝트용 쿼리 편집기 — JS 쿼리와 집계 파이프라인"
kind: feature
version: v2.3.0
summary: NoSQL 프로젝트에 완전한 쿼리 편집기가 생겼습니다. 엔터티와 컬렉션에 SDK 방식의 JS 쿼리를 작성하고, 지원하는 엔진에서는 MongoDB 방식의 집계 파이프라인을 실행하세요. 모두 대시보드에서 가능합니다.
---

## JS 쿼리 모드

NoSQL 프로젝트에는 이제 SQL 편집기 대신 **쿼리** 편집기가 표시됩니다. SDK를 사용할 때와 똑같이 쿼리를 작성하세요:

```js
collection('orders')
  .find({ status: 'paid', total: { $gte: 100 } })
  .sort({ _createdAt: -1 })
  .limit(50)
```

- **Data Engine 엔터티**와 **NoSQL 컬렉션** 모두에서 작동하며, 편집기가 대상을 자동으로 판별합니다
- 전체 필터 연산자: `$eq $ne $gt $gte $lt $lte $in $nin $contains $containsAny $exists $regex $iregex $like $ilike` 및 `$and / $or / $not`
- `.sort()`, `.limit()`, `.skip()`, `.select()`, `.count()` 체인 메서드
- 쿼리는 **파싱만 하고 평가하지 않습니다**. 정확한 행/열 오류를 알려 주는 닫힌 문법이며 코드를 실행하지 않습니다
- 이름 변경, 저장한 쿼리, 테이블/JSON 결과 보기, Markdown/JSON 복사, Excel 내보내기를 갖춘 다중 탭 편집기

## 집계 모드

파이프라인을 지원하는 데이터 엔진에서는 편집기에 **집계** 모드 토글이 생깁니다:

```json
[
  { "$match": { "status": "active" } },
  { "$group": { "_id": "customer.city", "orders": { "$count": null }, "revenue": { "$sum": "total" } } },
  { "$sort": { "revenue": -1 } },
  { "$limit": 10 }
]
```

- 스테이지: `$match $project $unwind $group $sort $limit $skip`
- 누산기: `$count $sum $avg $min $max`
- 파이프라인은 서버에서 검증하며 위험한 스테이지(`$lookup`, `$out`, `$merge`, `$function`, `$where`)는 차단합니다
- 모든 파이프라인은 자동으로 해당 프로젝트 범위로 제한됩니다. 테넌트 격리는 서버에서 적용합니다

프로젝트의 데이터 엔진이 파이프라인 지원을 알리면 모드 토글이 자동으로 나타납니다. 설정은 필요 없습니다.

## MongoDB 엔진 지원

Data Engine에 **MongoDB 제공자**(`DATA_ENGINE_PROVIDER=mongodb`)가 추가되었습니다:

- 네이티브 집계 파이프라인 실행 — 집계 모드를 완전히 지원하는 첫 번째 엔진입니다
- 다른 엔진과 동일한 문서 봉투 구조와 테넌트 격리 모델
- `mongodb` 드라이버는 선택적 의존성입니다. 사용하지 않는 배포에는 새로 필요한 것이 없습니다

## 저장한 쿼리

저장한 쿼리가 이제 어떤 방식인지 기억합니다. 집계를 다시 열면 대상 엔터티가 미리 선택된 채 집계 모드가 복원됩니다.
