---
date: 2026-06-12
slug: realtime-data-changes
title: "リアルタイム — アプリでINSERT/UPDATE/DELETEイベントを受信"
kind: feature
version: v2.4.0
summary: リアルタイムが使えるようになりました。テーブルやコレクションごとに有効にして、アプリからbf.realtime.subscribe()で購読すると、すべての挿入、更新、削除が接続中のクライアントにすぐ配信されます。
---

## データの変更を購読する

アプリでデータベースの変更をリアルタイムに受け取れるようになりました。

```ts
const sub = bf.realtime.subscribe(
  { table: 'orders', event: 'INSERT' },
  (change) => console.log('new order:', change.new),
);
```

リレーショナルな**テーブル**とNoSQLの**コレクション**の両方に対応し、変更の種類（`INSERT`、`UPDATE`、`DELETE`、または`*`）で任意に絞り込めます。SDKは自動で再接続します。SDKを使わない場合は、通常の`EventSource`でも動作します。

## エンティティごとに有効化

既定では何も配信されません。プロジェクトの**設定 → リアルタイム**で、テーブルやコレクションごとにリアルタイムを有効にします。Supabaseと同じ、明示的なパブリケーション方式です。変更イベントには行全体のデータが含まれるため、エンティティを有効にすることは、その行をAPIキーの保有者に配信することへの同意になります。

## イベントが発生する操作

- REST APIによる書き込み（`/api/rest/v1/{table}`）
- SDKによる書き込み（`bf.from(...)`、コレクション、ドキュメント）
- ダッシュボードのテーブルエディターとコレクションの編集

このバージョンでは、SQLエディターで実行した生のSQLは配信されません（イベントはAPI層で生成されます）。

## ドキュメント

完全なガイド：[basefyio.com/docs/realtime](https://basefyio.com/docs/realtime)
