---
date: 2026-06-11
slug: external-database-access
title: "外部数据库访问：用 pgAdmin、DBeaver 等连接"
kind: feature
version: v2.2.0
summary: 现在可以从任何外部 SQL 客户端访问你的项目数据库。用 pgAdmin、DBeaver、DataGrip、TablePlus 或 psql 直接浏览、查询和管理数据。
---

## 随处连接

每个 basefyio 项目现在都通过一个外部连接池端点开放其数据库。也就是说，你可以使用自己喜欢的数据库工具，不必每次查询都经过 basefyio 控制台。

**支持的工具：**

- **pgAdmin**：数据库的完整可视化管理
- **DBeaver**：通用数据库工具（免费且开源）
- **DataGrip**：JetBrains 数据库 IDE
- **TablePlus**：现代、轻量的数据库客户端
- **psql**：从终端连接
- **任何支持 PostgreSQL 线协议的 SQL 客户端**

---

## 如何连接

1. 在 basefyio 控制台中打开项目
2. 进入侧边栏的**连接**
3. 复制**主机**、**端口**、**数据库**、**用户**和**密码**字段
4. 粘贴到你的数据库客户端中

也可以复制完整的**连接 URI** 直接粘贴，大多数工具都支持 URI 导入。

---

## 连接页面改进

连接页面现在包括：

- **外部工具**快速连接指南，附带 pgAdmin 和 DBeaver 的分步说明
- **正确的外部主机名**：连接字符串现在显示公共端点，而不是内部地址
- **密码管理**：直接在控制台生成或设置自定义数据库密码

---

## 新文档

文档中新增专门的 **[外部数据库访问](/docs/connect)** 指南，内容包括：

- 查找你的凭据
- 从 pgAdmin、DBeaver、DataGrip、TablePlus 和终端连接
- 在 Prisma 和 Drizzle ORM 中使用连接字符串
- 连接池行为
- 安全最佳实践
