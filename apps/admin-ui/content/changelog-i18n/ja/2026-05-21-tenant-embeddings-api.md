---
date: 2026-05-21
slug: tenant-embeddings-api
title: Embeddings API — 自分のアプリにセマンティック検索とRAGを組み込む
kind: feature
version: v1.1.1
summary: プロジェクトのデータベースでpgvectorを有効にし、シンプルなREST APIで埋め込みを保存して、数分でアプリケーションにセマンティック検索やRAGを追加できます。
---

これまで、当社が提供したAIによるセマンティック検索は、basefyio自身の管理ダッシュボード内（SQL履歴、スキーマ、アクティビティログの検索）に限られていました。**ご自身の**アプリケーションでAI機能を作るためには使えませんでした。

今日、それが変わります。

## 何が新しくなったのか？

すべてのbasefyioプロジェクトは、自身のデータベースで**pgvector**を直接有効にし、新しい**Embeddings REST API**でベクトル埋め込みを保存、検索、管理できるようになりました。次のものを作るために必要なすべてが揃います。

- **セマンティック検索** — 正確なキーワードではなく意味で内容を見つける
- **RAG（Retrieval-Augmented Generation）** — LLMが答える前に関連する文脈を渡す
- **レコメンドエンジン** — 似た商品、記事、製品を提示する
- **AIによるFAQやナレッジベース** — ユーザーの質問を最適な回答に対応させる

これらはすべて、プロジェクト自身のPostgreSQLデータベースで動作します。外部のベクトルデータベースも、サードパーティのサービスも、追加の請求もありません。

---

## 有効にする方法

1. ダッシュボードでプロジェクトを開きます
2. 左のサイドバーの**AI / 埋め込み**をクリックします
3. **pgvector**のトグルをオンにします。データベースに`vector`拡張機能と埋め込み用のテーブルが作成されます
4. （任意）プロジェクトごとの**OpenAI APIキー**を入力するか、空欄のままにしてプラットフォームのキーを使います

これだけです。プロジェクトは埋め込みを受け付けられるようになりました。

---

## 埋め込みの保存

テキストの内容をAPIに送ります。basefyioはOpenAIの`text-embedding-3-small`モデルで埋め込みベクトルを自動生成します。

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

**主な概念：**

- **content** — 埋め込むテキスト（最大8,000文字）。これがベクトルに変換されます。
- **namespace** — 論理的なグループ（例：`"faq"`、`"docs"`、`"products"`）。埋め込みを分割し、特定の範囲内で検索するために使います。
- **metadata** — 任意のJSONオブジェクト。埋め込みと一緒に保存し、検索結果で返します。絞り込み、表示、元データへのリンクに便利です。

同じnamespace内の重複する内容は自動的に重複排除します。同じテキストを2回送っても2つ目のレコードは作成されません。

### 一括保存

1回の呼び出しで多数の項目を保存します。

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

## 埋め込みの検索

ここで真価を発揮します。キーワードではなく**意味**で検索します。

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

クエリ`"forgot my password"`は、同じ単語がまったくなくても`"How do I reset my password?"`に一致します。システムは、両者が同じことを意味すると理解します。

**レスポンス：**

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

- **score** — 0から1で、高いほど類似しています
- **distance** — コサイン距離で、低いほど類似しています
- **threshold** — この距離より近い結果のみを返します（既定0.5）

### ブラウザーからの検索

検索は**anonキー**で使えるため、サーバーを経由せずフロントエンドから直接呼び出せます。書き込み（保存や削除）には**サービスキー**か認証済みユーザーのトークンが必要です。

---

## このAPIでRAGを作る

典型的なRAG（Retrieval-Augmented Generation）の流れは次のとおりです。

1. アプリのチャットや検索欄で**ユーザーが質問します**
2. **バックエンドが検索エンドポイントを**ユーザーの質問で呼び出します
3. **上位の結果が返ります**。最も関連性の高い内容のかたまりです
4. **その結果をLLM**（例：GPT-4、Claude）に、質問と一緒に文脈として渡します
5. **LLMが回答を生成します**。実際のデータに基づく回答です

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

これがRAGパイプラインの全体です。API呼び出し3回で、管理するインフラはありません。

---

## 埋め込みの削除

IDを指定して特定の埋め込みを削除します。

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "ids": ["a1b2c3d4-...", "e5f6g7h8-..."] }'
```

または、namespace全体を消去します（サービスキーが必要です）。

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings/namespace \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "namespace": "old-docs" }'
```

---

## 認証とアクセス制御

| 操作 | anonキー | 認証済み（JWT） | サービスキー |
|--------|----------|-------------------|-------------|
| 検索 | 可 | 可 | 可 |
| 保存 | 不可 | 可 | 可 |
| ID指定の削除 | 不可 | 可 | 可 |
| namespaceの削除 | 不可 | 不可 | 可 |
| ステータスの確認 | 可 | 可 | 可 |

ブラウザーからの読み取り専用アクセスには**anonキー**を使います。データを書き込んだり削除したりするバックエンドの処理には**サービスキー**を使います。

---

## 技術的な詳細

- **埋め込みモデル：** `text-embedding-3-small`（OpenAI）— 1536次元
- **インデックスの種類：** HNSW（コサイン距離、m=16、ef_construction=64）— 10ms未満の検索
- **保存先：** プロジェクト自身のPostgreSQLデータベース。外部サービスはありません
- **重複排除：** namespaceごとのSHA-256コンテンツハッシュ。同じテキストを二度埋め込むことはありません
- **namespace：** 1つのプロジェクト内の論理的な区画。FAQ、ドキュメント、製品などを分けるために使います
- **metadata：** GINインデックス付きのJSONBカラム。今後のリリースで検索できるようになります

---

## プロジェクトごとのAPIキー

各プロジェクトは、任意で独自のOpenAI APIキーを持てます。設定しない場合はプラットフォームのキーを使います。次の場合に便利です。

- プロジェクトごとに顧客や請求先が異なる
- OpenAIの費用をプロジェクトごとに追跡したい
- あるプロジェクトに、より高いレート制限を持つ上位のAPIキーが必要

プロジェクト設定の**AI / 埋め込み**ページか、管理APIで設定します。

```bash
curl -X POST https://your-api.basefyio.com/projects/YOUR_PROJECT_ID/embeddings/api-key \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{ "apiKey": "sk-..." }'
```

---

## 無効にする

プロジェクトの埋め込みをオフにする必要がある場合は、**AI / 埋め込み**ページでトグルをオフにします。テーブルとデータは保持され、何も削除されません。再び有効にするまで、API呼び出しはエラーを返します。

再デプロイは不要です。データも失われません。
