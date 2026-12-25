---
date: 2026-06-08
slug: basefyio-rebrand
title: "欢迎使用 basefyio：我们有了新名字"
kind: feature
version: v2.0.0
summary: Kolaybase 现已更名为 basefyio。新名称、新域名，同样强大的后端平台。所有 CLI 命令、SDK 和 API 均已更新。
---

我们很高兴地宣布：**Kolaybase 现已更名为 basefyio**。这次更名体现了我们的愿景：让各地开发者的后端开发变得轻松。

---

## 有哪些变化

### 新域名

所有服务现在都位于 **basefyio.com** 之下：

- 控制台：[app.basefyio.com](https://app.basefyio.com)
- API：[api.basefyio.com](https://api.basefyio.com)
- 网站：[basefyio.com](https://basefyio.com)

### 新的 CLI 命令

CLI 命令已从 `kb` 改为 `basefyio`（简写为 `bf`）：

```bash
basefyio login
basefyio init
basefyio link
basefyio status
basefyio db push
```

### 新的 SDK 包

JavaScript/TypeScript SDK 已更名：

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

### 更新的环境变量

所有环境变量前缀已从 `KOLAYBASE_*` 改为 `BASEFYIO_*`：

| 之前 | 之后 |
|--------|-------|
| `KOLAYBASE_API_URL` | `BASEFYIO_API_URL` |
| `KOLAYBASE_ANON_KEY` | `BASEFYIO_ANON_KEY` |
| `KOLAYBASE_SERVICE_KEY` | `BASEFYIO_SERVICE_KEY` |
| `KOLAYBASE_PROJECT_ID` | `BASEFYIO_PROJECT_ID` |
| `KOLAYBASE_DATABASE_URL` | `BASEFYIO_DATABASE_URL` |

---

## 哪些没有变化

- **你的数据**：所有数据库、存储桶和认证 realm 均未改动
- **你的 API 密钥**：现有密钥继续有效
- **核心功能**：一切照常工作，只是换了个名字

---

## 迁移指南

1. **更新 CLI**：运行 `npm install -g basefyio-cli`
2. **更新 SDK**：在 `package.json` 中将 `kolaybase-js` 替换为 `basefyio-js`
3. **更新环境变量**：将 `KOLAYBASE_*` 变量重命名为 `BASEFYIO_*`
4. **更新导入**：`KolaybaseClient` 现在是 `basefyioClient`
5. **更新书签**：控制台现在位于 `app.basefyio.com`
