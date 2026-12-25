---
date: 2026-06-12
slug: database-management
title: "データベース管理 — インデックス、トリガー、関数、拡張機能、RPC"
kind: feature
version: v2.5.0
summary: 新しいデータベースタブで、Postgresのデータベースを本格的に管理できます。数百万行でも高速に検索できるインデックスの作成、トリガーの管理、pg_trgmやvectorなどの拡張機能の有効化、/rpcですぐにAPIとして呼び出せるPostgres関数の作成ができます。
---

## 新しいデータベースタブ

すべてのプロジェクトのサイドバーに**データベース**セクションが追加され、4つの管理画面を利用できます。

### インデックス
DDLを書かずに、大きなテーブルへのクエリを高速化します。テーブルを選び、カラムを指定して、方式（btree、hash、GIN、GiST、BRIN）を選び、必要に応じて一意にするだけです。既存のインデックスはサイズと完全な定義が表示され、ワンクリックで削除できます。

### トリガー
`INSERT`/`UPDATE`/`DELETE`に対する`BEFORE`/`AFTER`トリガーを、データベース関数に接続して作成できます。有効と無効の切り替えはトグルで行え、SQLは不要です。

### 関数 → すぐに使えるAPI（RPC）
Postgres関数を書くと、そのままHTTPエンドポイントとして呼び出せます。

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

RPC呼び出しは、データAPIのほかの部分とまったく同じように、呼び出し元の行レベルセキュリティのロールで実行されます。サーバーをデプロイせずに、小さな独自APIを持てます。

### 拡張機能
厳選されたPostgreSQL拡張機能をトグルで有効にできます。`pg_trgm`（高速なあいまい全文検索）、`vector`（埋め込み）、`uuid-ossp`、`pgcrypto`、`citext`、`unaccent`、`ltree`などです。データの構造を変えずに、数百万行の検索を高速にするのに最適です。

すべての操作はプロジェクトのアクティビティログに記録されます。
