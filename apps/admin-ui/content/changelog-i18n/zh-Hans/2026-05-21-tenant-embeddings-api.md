---
date: 2026-05-21
slug: tenant-embeddings-api
title: Embeddings API：在你自己的应用中构建语义搜索和 RAG
kind: feature
version: v1.1.1
summary: 在项目数据库上启用 pgvector，通过简单的 REST API 存储嵌入，几分钟内为应用添加语义搜索或 RAG。
---

此前，我们发布的 AI 语义搜索仅限于 basefyio 自己的管理控制台，用于搜索你的 SQL 历史、schema 和活动日志。你无法用它在**你的**应用中构建 AI 功能。

今天情况改变了。

## 新增内容

每个 basefyio 项目现在都能直接在自己的数据库上启用 **pgvector**，并使用新的 **Embeddings REST API** 存储、搜索和管理向量嵌入。这给了你构建以下功能所需的一切：

- **语义搜索** — 按含义而非精确关键词查找内容
- **RAG（检索增强生成）** — 在 LLM 回答前向其提供相关上下文
- **推荐引擎** — 呈现相似的项目、文章或产品
- **AI 驱动的 FAQ / 知识库** — 将用户问题匹配到最佳答案

这一切都运行在你项目自己的 PostgreSQL 数据库上。无外部向量数据库、无第三方服务、无额外计费。

---

## 如何启用

1. 在控制台中打开你的项目
2. 点击左侧边栏中的 **AI / Embeddings**
3. 打开 **pgvector** 开关，这会在数据库中创建 `vector` 扩展和嵌入表
4. （可选）输入项目专属的 **OpenAI API key**，或留空使用平台级密钥

就这样。你的项目现在可以接收嵌入了。

---

## 存储嵌入

将文本内容发送到 API。basefyio 使用 OpenAI 的 `text-embedding-3-small` 模型自动生成嵌入向量。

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

**关键概念：**

- **content** — 要嵌入的文本（最多 8,000 个字符）。这是转换为向量的内容。
- **namespace** — 逻辑分组（例如 `"faq"`、`"docs"`、`"products"`）。用它划分嵌入并在特定范围内搜索。
- **metadata** — 任意 JSON 对象。与嵌入一起存储并在搜索结果中返回。适合筛选、显示或链接回源数据。

同一 namespace 内的重复内容会自动去重，发送两次相同文本不会创建第二条记录。

### 批量存储

一次调用存储多个条目：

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

## 搜索嵌入

这正是强大之处。按**含义**而非关键词搜索：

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

查询 `"forgot my password"` 匹配 `"How do I reset my password?"`，尽管它们没有任何相同的词。系统理解它们意思相同。

**响应：**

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

- **score** — 0 到 1，越高越相似
- **distance** — 余弦距离，越低越相似
- **threshold** — 仅返回距离小于此值的结果（默认 0.5）

### 从浏览器搜索

搜索可用 **anon 密钥**，因此可直接从前端调用，无需经过服务器。写入访问（存储/删除）需要**服务密钥**或已认证用户令牌。

---

## 用此 API 构建 RAG

典型的 RAG（检索增强生成）流程如下：

1. **用户在应用的聊天或搜索框中提问**
2. **你的后端用该问题调用搜索端点**
3. **返回最佳结果** — 这些是最相关的内容片段
4. **将这些结果作为上下文与问题一起传给 LLM**（如 GPT-4、Claude）
5. **LLM 生成基于你实际数据的答案**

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

这就是整个 RAG 流水线。三次 API 调用，无需管理基础设施。

---

## 删除嵌入

按 ID 删除特定嵌入：

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "ids": ["a1b2c3d4-...", "e5f6g7h8-..."] }'
```

或清空整个 namespace（需要服务密钥）：

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings/namespace \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "namespace": "old-docs" }'
```

---

## 认证与访问控制

| 操作 | anon 密钥 | 已认证（JWT） | 服务密钥 |
|--------|----------|-------------------|-------------|
| 搜索 | 是 | 是 | 是 |
| 存储 | 否 | 是 | 是 |
| 按 ID 删除 | 否 | 是 | 是 |
| 删除 namespace | 否 | 否 | 是 |
| 查看状态 | 是 | 是 | 是 |

浏览器只读访问使用 **anon 密钥**。写入或删除数据的后端操作使用**服务密钥**。

---

## 技术细节

- **嵌入模型：** `text-embedding-3-small`（OpenAI），1536 维
- **索引类型：** HNSW（余弦距离，m=16、ef_construction=64），10 毫秒以内搜索
- **存储：** 你项目自己的 PostgreSQL 数据库，无外部服务
- **去重：** 按 namespace 对内容做 SHA-256 哈希，相同文本绝不嵌入两次
- **Namespace：** 单个项目内的逻辑分区。用来分隔 FAQ、文档、产品等
- **Metadata：** 带 GIN 索引的 JSONB 列，未来版本可查询

---

## 项目专属 API 密钥

每个项目可选地拥有自己的 OpenAI API key。未设置时使用平台级密钥。以下情况有用：

- 不同项目属于不同客户或计费实体
- 你想按项目跟踪 OpenAI 费用
- 某项目需要速率限制更高的高级别 API 密钥

在项目设置的 **AI / Embeddings** 页面设置，或通过管理 API：

```bash
curl -X POST https://your-api.basefyio.com/projects/YOUR_PROJECT_ID/embeddings/api-key \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{ "apiKey": "sk-..." }'
```

---

## 停用

如需关闭项目的嵌入功能，在 **AI / Embeddings** 页面关闭开关。表和数据会保留，不删除任何内容。在重新启用前 API 调用会返回错误。

无需重新部署。无数据丢失。
