---
date: 2026-06-08
slug: basefyio-rebrand
title: "basefyioへようこそ — 名前が新しくなりました"
kind: feature
version: v2.0.0
summary: Kolaybaseはbasefyioになりました。新しい名前、新しいドメイン、同じ強力なバックエンドプラットフォームです。すべてのCLIコマンド、SDK、APIを更新しました。
---

このたび、**Kolaybaseはbasefyioになりました**。今回のブランド刷新には、世界中の開発者にとってバックエンド開発を手軽なものにするというビジョンが込められています。

---

## 何が変わったのか

### 新しいドメイン

すべてのサービスは**basefyio.com**で提供されます。

- ダッシュボード：[app.basefyio.com](https://app.basefyio.com)
- API：[api.basefyio.com](https://api.basefyio.com)
- ウェブサイト：[basefyio.com](https://basefyio.com)

### 新しいCLIコマンド

CLIコマンドは`kb`から`basefyio`（略して`bf`）に変わりました。

```bash
basefyio login
basefyio init
basefyio link
basefyio status
basefyio db push
```

### 新しいSDKパッケージ

JavaScript/TypeScript SDKの名前が変わりました。

```bash
npm install basefyio-js
```

```typescript
import { basefyioClient } from 'basefyio-js';

const client = new basefyioClient({
  projectId: 'your-project-id',
  anonKey: 'your-anon-key',
});
```

### 環境変数の更新

すべての環境変数のプレフィックスが`KOLAYBASE_*`から`BASEFYIO_*`に変わりました。

| 変更前 | 変更後 |
|--------|-------|
| `KOLAYBASE_API_URL` | `BASEFYIO_API_URL` |
| `KOLAYBASE_ANON_KEY` | `BASEFYIO_ANON_KEY` |
| `KOLAYBASE_SERVICE_KEY` | `BASEFYIO_SERVICE_KEY` |
| `KOLAYBASE_PROJECT_ID` | `BASEFYIO_PROJECT_ID` |
| `KOLAYBASE_DATABASE_URL` | `BASEFYIO_DATABASE_URL` |

---

## 変わらないもの

- **お客様のデータ** — すべてのデータベース、ストレージバケット、認証レルムはそのままです
- **APIキー** — 既存のキーは引き続き使えます
- **主な機能** — 名前が変わっただけで、すべてこれまでどおり動作します

---

## 移行ガイド

1. **CLIを更新**：`npm install -g basefyio-cli`を実行します
2. **SDKを更新**：`package.json`の`kolaybase-js`を`basefyio-js`に置き換えます
3. **環境変数を更新**：`KOLAYBASE_*`の変数名を`BASEFYIO_*`に変更します
4. **インポートを更新**：`KolaybaseClient`は`basefyioClient`になりました
5. **ブックマークを更新**：ダッシュボードは`app.basefyio.com`に移りました
