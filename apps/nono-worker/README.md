# NoNo Cloudflare Workers + D1 + R2 全栈无服务器部署

本目录提供 NoNo 的 Cloudflare Workers 运行时封装：通过轻量 Web Standard 路由适配器复用 [packages/server](../../packages/server) 的主站业务路由，将数据库、NoDesk 内容、备份中心、Vue 前端静态资源和可用的后台定时任务映射到 **Cloudflare Workers + Static Assets + D1 + R2 + Cron Triggers**。邮件与失效链接巡检相关能力在该运行时被明确禁用。

- 完整部署与从 `nc48` 迁移指南见：[Cloudflare 全栈无服务器部署手册](../../docs/deployment/cloudflare-serverless.md)
- 原有 Docker Compose + PostgreSQL 18 服务器部署方式完整保留，见 [README.md](../../README.md) 与 [Cloudflare 代理/Tunnel 接入](../../docs/deployment/cloudflare-tunnel.md)

## 架构组件

| 模块 | 文件 | 职责 |
| --- | --- | --- |
| 入口与静态资源 / Cron | [src/index.ts](src/index.ts) | 路由分发（`/api/*`、`/mcp`、`/oauth/*`、`/.well-known/*`、`/nodesk/*` Service Binding、`ASSETS` Vue SPA 回退）、安全头与 CSRF/Origin 校验、`scheduled()` 定时巡检与清理 |
| Web 路由适配器 | [src/runtime/web-router.ts](src/runtime/web-router.ts) | 零 Fastify/avvio 开销的 Fastify API 兼容适配层，在 `workerd` 上直接运行主站 25+ 路由模块 |
| 安全出站与 LLM | [src/runtime/fetch-safe-requester.ts](src/runtime/fetch-safe-requester.ts) | 基于 Web `fetch` 的 SSRF 防护请求器（阻止私网/回环、跨域跳转剥离凭据）与 OpenAI/Claude 客户端 |
| D1 数据层 | [migrations/0001_init.sql](migrations/0001_init.sql) · [src/storage/d1-repository.ts](src/storage/d1-repository.ts) · [src/storage/d1-prisma-compat.ts](src/storage/d1-prisma-compat.ts) · [src/storage/d1-mobile-store.ts](src/storage/d1-mobile-store.ts) | 实现主站 `Repository` / `MobileStore` / OAuth Grants / 通知存储，支持 D1 batch 写入、归档空间锁定与原子恢复、CJK 二元分词 FTS5 搜索 |
| R2 内容与备份 | [src/storage/r2-nodesk-store.ts](src/storage/r2-nodesk-store.ts) · [src/storage/r2-backup-center.ts](src/storage/r2-backup-center.ts) | NoDesk 内容 JSON 与图片持久化到 `NODESK_BUCKET`（含内置默认回退），备份中心任务与快照持久化到 `BACKUP_BUCKET` 及 WebDAV |
| 打包与迁移 | [scripts/build.mjs](scripts/build.mjs) · [../../scripts/migrate-to-cloudflare.mjs](../../scripts/migrate-to-cloudflare.mjs) | 自动裁剪 Docker 专用依赖（产物体积约 ~400 KiB gzip）；支持从 PostgreSQL 18 + `nodesk_content` 幂等导出 D1 SQL、R2 文件包与对账清单 |

## 本地构建与全套 Miniflare 5 测试

在仓库根目录执行（无需 Cloudflare 账号）：

```bash
npm --prefix apps/nono-worker ci
npm run cf:build   # 构建 Vue 前端 (packages/web/dist) + Worker 包 (apps/nono-worker/dist/index.js)
npm run cf:test    # TypeScript 类型检查 + 打包 + 7 组 Miniflare 5 (D1 + R2 + SPA + NoDesk + OAuth/MCP + Cron + 迁移对账) E2E 测试
```

## 发布到 Cloudflare

1. 编辑 [wrangler.toml](wrangler.toml) 填入你的 `database_id` 与 R2 桶名，如需 `/nodesk` 请先部署 `apps/nodesk` 并启用 `[[services]]` 绑定。
2. 应用远程 D1 迁移并设置 Secrets（`SESSION_SECRET`、`ENCRYPTION_KEY`、`BOOTSTRAP_TOKEN`、`NONO_PUBLIC_URL`、`WEBAUTHN_RP_ID`）。
3. 执行：

```bash
npm run cf:build
npx wrangler deploy --config apps/nono-worker/wrangler.toml
```
