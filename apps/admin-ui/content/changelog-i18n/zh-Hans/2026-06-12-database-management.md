---
date: 2026-06-12
slug: database-management
title: "数据库管理：索引、触发器、函数、扩展与 RPC"
kind: feature
version: v2.5.0
summary: 新的数据库标签页带来完整的 Postgres 数据库管理。创建索引以快速查询数百万行，管理触发器，启用 pg_trgm 和 vector 等扩展，编写可立即通过 /rpc 作为 API 调用的 Postgres 函数。
---

## 新的数据库标签页

每个项目的侧边栏现在都有一个**数据库**部分，包含四个管理器：

### 索引
无需编写 DDL 即可加速大表查询。选择表、选取列、选择方法（btree、hash、GIN、GiST、BRIN），可选设为唯一，即可完成。现有索引会显示大小和完整定义；一键删除。

### 触发器
在 `INSERT`/`UPDATE`/`DELETE` 上创建 `BEFORE`/`AFTER` 触发器，并关联到你的数据库函数。用开关启用或停用，无需 SQL。

### 函数 → 即时 API（RPC）
编写一个 Postgres 函数，它立即可以作为 HTTP 端点调用：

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

RPC 调用在调用方的行级安全角色下运行，与数据 API 的其他部分完全一致：这就是你的小型自定义 API，无需部署服务器。

### 扩展
用开关启用精选的 PostgreSQL 扩展：`pg_trgm`（快速模糊文本搜索）、`vector`（向量嵌入）、`uuid-ossp`、`pgcrypto`、`citext`、`unaccent`、`ltree` 等。非常适合在不改变数据结构的情况下让百万行级搜索变快。

所有操作都记录在项目活动日志中。
