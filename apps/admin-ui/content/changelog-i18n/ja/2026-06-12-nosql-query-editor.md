---
date: 2026-06-12
slug: nosql-query-editor
title: "NoSQLプロジェクト向けクエリエディター — JSクエリと集計パイプライン"
kind: feature
version: v2.3.0
summary: NoSQLプロジェクトに本格的なクエリエディターが加わりました。エンティティやコレクションに対してSDK形式のJSクエリを書き、対応するエンジンではMongoDB形式の集計パイプラインも、すべてダッシュボードから実行できます。
---

## JSクエリモード

NoSQLプロジェクトでは、SQLエディターの代わりに**クエリ**エディターが表示されます。SDKを使うときとまったく同じようにクエリを書けます。

```js
collection('orders')
  .find({ status: 'paid', total: { $gte: 100 } })
  .sort({ _createdAt: -1 })
  .limit(50)
```

- **Data Engineのエンティティ**と**NoSQLコレクション**の両方に対応し、対象はエディターが自動で判別します
- すべてのフィルター演算子：`$eq $ne $gt $gte $lt $lte $in $nin $contains $containsAny $exists $regex $iregex $like $ilike`と`$and / $or / $not`
- `.sort()`、`.limit()`、`.skip()`、`.select()`、`.count()`のチェーンメソッド
- クエリは**解析するだけで、評価はしません**。閉じた文法で行と列を正確に示すエラーが出て、コードは実行されません
- 名前を変更できる複数タブのエディター、保存したクエリ、テーブル表示とJSON表示、Markdown/JSONのコピー、Excelへのエクスポート

## 集計モード

パイプラインに対応したデータエンジンでは、エディターに**Aggregation**モードの切り替えが表示されます。

```json
[
  { "$match": { "status": "active" } },
  { "$group": { "_id": "customer.city", "orders": { "$count": null }, "revenue": { "$sum": "total" } } },
  { "$sort": { "revenue": -1 } },
  { "$limit": 10 }
]
```

- ステージ：`$match $project $unwind $group $sort $limit $skip`
- アキュムレーター：`$count $sum $avg $min $max`
- パイプラインはサーバー側で検証され、危険なステージ（`$lookup`、`$out`、`$merge`、`$function`、`$where`）はブロックされます
- すべてのパイプラインは自動的にプロジェクトの範囲に限定され、テナントの分離はサーバー側で強制されます

モードの切り替えは、プロジェクトのデータエンジンがパイプライン対応を示すと自動的に表示されます。設定は不要です。

## MongoDBエンジンへの対応

Data Engineに**MongoDBプロバイダー**が加わりました（`DATA_ENGINE_PROVIDER=mongodb`）。

- ネイティブの集計パイプライン実行 — Aggregationモードに完全対応する最初のエンジンです
- ドキュメントの構造とテナント分離の方式は、他のエンジンと同じです
- `mongodb`ドライバーはオプションの依存関係で、使わないデプロイに追加で必要なものはありません

## 保存したクエリ

保存したクエリは記述方式も記憶します。集計クエリを開き直すと、対象エンティティが選択された状態でAggregationモードに戻ります。
