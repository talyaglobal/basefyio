---
date: 2026-06-02
slug: performance-and-observability
title: 更快的 CLI、更稳健的项目开通与完整的可观测性面板
kind: improvement
version: v1.2.1
summary: 代码分割让 CLI 启动几乎瞬时完成，Keycloak realm 创建会自动重试，管理面板现在包含 Google Search Console、Google Analytics、Stripe 收入和可配置的邮件报告。
---

## CLI 性能

得益于模块延迟加载和代码分割，每条 `bf` 命令现在启动时间都不到 80ms。执行 `bf login` 时，浏览器与模块导入并行打开，让你更快看到输出。

## Keycloak 韧性

创建项目现在会在开通数据库之前先检查 Keycloak 健康状况。如果 Keycloak 出现短暂故障，realm 创建最多重试 3 次，并采用指数退避。错误消息现在包含真正的根本原因，而不是笼统的“开通认证 realm 失败”。

## 管理可观测性

管理面板新增四个标签页：

- **Search Console**：点击量、展示量、CTR、平均排名、热门查询、热门页面、设备和国家/地区分布
- **Analytics（GA4）**：会话数、用户、页面浏览量、跳出率、平均时长、热门页面、流量来源、设备和国家/地区图表
- **Stripe**：收入（净额/总额/手续费）、MRR、有效订阅、近期扣款、带 PDF 链接的发票
- **邮件报告**：配置每日/每周/每月/每年的自动摘要，内容可选（用户、项目、团队、Search Console、Analytics、Stripe）

## 控制台

- 页眉和所有页面支持“所有团队”视图
- 团队页面显示每个成员的项目数量徽标
- 所有控制台页面使用毛玻璃效果的统计卡片
