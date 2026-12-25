---
date: 2026-06-12
slug: realtime-data-changes
title: "实时功能：面向你的应用的实时 INSERT/UPDATE/DELETE 事件"
kind: feature
version: v2.4.0
summary: 实时功能来了。按表或集合启用，然后在应用中用 bf.realtime.subscribe() 订阅，每次插入、更新和删除都会即时推送给已连接的客户端。
---

## 订阅数据变更

你的应用现在可以监听数据库的实时变更：

```ts
const sub = bf.realtime.subscribe(
  { table: 'orders', event: 'INSERT' },
  (change) => console.log('new order:', change.new),
);
```

适用于关系**表**和 NoSQL **集合**，并可按变更类型过滤（`INSERT`、`UPDATE`、`DELETE` 或 `*`）。SDK 会自动重连；如果不使用 SDK，普通的 `EventSource` 也可以。

## 按实体选择启用

默认不广播任何内容。在项目的**设置 → 实时**中按表或集合启用实时功能，这是显式的发布模型，与 Supabase 所用的相同。变更事件携带完整的行数据，因此启用某个实体即表示你同意向 API 密钥持有者广播其行数据。

## 什么会触发事件

- REST API 写入（`/api/rest/v1/{table}`）
- SDK 写入（`bf.from(...)`、集合、文档）
- 控制台表编辑器和集合中的编辑

在本版本中，SQL 编辑器执行的原始 SQL 不会广播（事件在 API 层产生）。

## 文档

完整指南：[basefyio.com/docs/realtime](https://basefyio.com/docs/realtime)
