---
date: 2026-06-12
slug: nosql-query-editor
title: "NoSQL 项目的查询编辑器：JS 查询与聚合管道"
kind: feature
version: v2.3.0
summary: NoSQL 项目有了完整的查询编辑器。针对实体和集合编写 SDK 风格的 JS 查询，并在支持的引擎上运行 MongoDB 聚合管道，全部在控制台中完成。
---

## JS 查询模式

NoSQL 项目现在用**查询**编辑器取代 SQL 编辑器。编写查询的方式与使用 SDK 完全一样：

```js
collection('orders')
  .find({ status: 'paid', total: { $gte: 100 } })
  .sort({ _createdAt: -1 })
  .limit(50)
```

- 同时适用于 **Data Engine 实体**和 **NoSQL 集合**，编辑器会自动解析目标
- 完整的过滤运算符：`$eq $ne $gt $gte $lt $lte $in $nin $contains $containsAny $exists $regex $iregex $like $ilike`，以及 `$and / $or / $not`
- `.sort()`、`.limit()`、`.skip()`、`.select()`、`.count()` 链式方法
- 查询**只解析、不执行**：采用封闭语法，给出精确到行和列的错误，不执行任何代码
- 多标签编辑器，支持重命名、保存查询、表格/JSON 结果视图、Markdown/JSON 复制和 Excel 导出

## 聚合模式

在支持管道的数据引擎上，编辑器会多出一个**聚合**模式开关：

```json
[
  { "$match": { "status": "active" } },
  { "$group": { "_id": "customer.city", "orders": { "$count": null }, "revenue": { "$sum": "total" } } },
  { "$sort": { "revenue": -1 } },
  { "$limit": 10 }
]
```

- 阶段：`$match $project $unwind $group $sort $limit $skip`
- 累加器：`$count $sum $avg $min $max`
- 管道在服务器端校验；危险阶段（`$lookup`、`$out`、`$merge`、`$function`、`$where`）会被拦截
- 每个管道自动限定在你的项目范围内，租户隔离在服务器端强制执行

当项目的数据引擎声明支持管道时，模式开关自动出现，无需配置。

## MongoDB 引擎支持

Data Engine 新增 **MongoDB 提供方**（`DATA_ENGINE_PROVIDER=mongodb`）：

- 原生执行聚合管道，是首个完整支持聚合模式的引擎
- 与其他引擎相同的文档封装和租户隔离模型
- `mongodb` 驱动是可选依赖，不使用它的部署无需任何新增内容

## 已保存的查询

已保存的查询现在会记住其方言：重新打开聚合查询时会恢复聚合模式，并预先选中目标实体。
