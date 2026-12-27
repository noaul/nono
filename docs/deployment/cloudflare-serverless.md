# Cloudflare 全栈无服务器（Serverless）部署与迁移手册

本手册说明如何将 **NoNo + NoDesk** 完整部署到 **Cloudflare Workers + Static Assets + D1 + R2 + Cron Triggers**，实现零 VPS 免运维运行。

> [!IMPORTANT]
> **原有的 Docker Compose + PostgreSQL 18 服务器部署方式完整保留，不受本改造影响。** 两种部署方式共享同一套前端（`packages/web`）、NoDesk（`apps/nodesk`）及服务端业务路由（`packages/server/src/routes/*`），可独立部署，也可随时从 Docker 服务器平滑迁移到 Cloudflare。

## 架构总览

| 组件 | Docker 服务器版（保留） | Cloudflare 无服务器版（本方案） |
| --- | --- | --- |
| NoNo 前端（Vue SPA） | 容器内 Fastify Static | Workers Static Assets（`packages/web/dist`，`ASSETS` 绑定） |
| NoNo 后端 API / OAuth 2.1 / 12 MCP 工具 / Passkey | Node.js 24 + Fastify | Cloudflare Worker（`apps/nono-worker`，复用主站全部路由，`nodejs_compat`） |
| 主数据库 & 中文搜索 | PostgreSQL 18 + `pg_trgm` | Cloudflare D1（SQLite）+ `links_fts` CJK 二元分词 FTS5 |
| NoDesk 工作台前端 | 容器内 Next.js | 伴生 OpenNext Worker（`apps/nodesk`），经 Service Binding `NODESK` 同源挂载于 `/nodesk/*` |
| NoDesk 内容与图片持久化 | Docker 持久卷 `nodesk_content` | Cloudflare R2（`NODESK_BUCKET`，内置默认 JSON 回退） |
| 备份中心（本地 / WebDAV / 快照） | 本地磁盘卷 + `pg_dump` + WebDAV | Cloudflare R2（`BACKUP_BUCKET`）+ 便携 JSON 快照 + WebDAV（纯 `fetch`） |
| 后台定时任务 | 进程内常驻调度器 | Cloudflare Cron Triggers（`*/15 * * * *`：`scheduled()`） |

> **运行边界说明**：
> - Cloudflare Workers 不支持直连 SMTP 端口（25/465/587）；注册验证码邮件请配置 `REGISTRATION_RELAY_URL` / `REGISTRATION_RELAY_TOKEN` / `REGISTRATION_FROM`（HTTP 转发），通知渠道请使用 **Webhook / Telegram / Bark**。
> - Cron 定时巡检每次触发最多批量检测 15 条最久未检书签，避免触发 Workers 子请求上限。

---

## 一、全新部署到 Cloudflare

前置条件：Node.js 24.15+、npm、pnpm（用于构建 NoDesk）、已登录的 `wrangler`（`npx wrangler login`）。

### 1. 安装依赖并创建 D1 与 R2 资源

```bash
npm run install:all
npm --prefix apps/nono-worker ci

# 创建 D1 数据库（记下输出的 database_id）
npx wrangler d1 create nono-db

# 创建 R2 存储桶（NoDesk 内容与备份快照；单桶模式可将两者指向同一个桶名）
npx wrangler r2 bucket create nono-nodesk
npx wrangler r2 bucket create nono-backups
```

编辑 [apps/nono-worker/wrangler.toml](../../apps/nono-worker/wrangler.toml)，将 `[[d1_databases]]` 中的 `database_id` 替换为刚创建的真实 ID，并按需调整 `bucket_name`。

### 2. 应用 D1 初始表结构迁移

```bash
npx wrangler d1 migrations apply DB --remote --config apps/nono-worker/wrangler.toml
```

### 3. 配置生产密钥与公开域名

```bash
# 生成随机密钥示例：openssl rand -hex 32
npx wrangler secret put SESSION_SECRET --config apps/nono-worker/wrangler.toml
npx wrangler secret put ENCRYPTION_KEY --config apps/nono-worker/wrangler.toml
npx wrangler secret put BOOTSTRAP_TOKEN --config apps/nono-worker/wrangler.toml
npx wrangler secret put NONO_PUBLIC_URL --config apps/nono-worker/wrangler.toml   # 例如 https://nono.example.com
npx wrangler secret put WEBAUTHN_RP_ID --config apps/nono-worker/wrangler.toml    # 例如 nono.example.com
```

Worker 要求 SESSION_SECRET 至少 32 个字符、ENCRYPTION_KEY 为 64 位十六进制、BOOTSTRAP_TOKEN 至少 24 个字符。三项均须保留，否则请求返回 503，定时任务停止。

如使用 Gemini OAuth、Android App Links 或邮件转发，可按需追加 `MCP_GOOGLE_CLIENT_ID`、`MCP_GOOGLE_CLIENT_SECRET`、`MCP_GOOGLE_REDIRECT_URI`、`ANDROID_RELEASE_SHA256_FINGERPRINTS`、`REGISTRATION_RELAY_URL`、`REGISTRATION_RELAY_TOKEN`、`REGISTRATION_FROM`（以及可选的退役站点跳转 `RETIRED_NOMONEY_REDIRECT_URL`、`RETIRED_NOSTAR_REDIRECT_URL`）。

### 4. 部署伴生 NoDesk Worker（可选但推荐，支持 `/nodesk`）

经细粒度 `shiki/core`（纯 JS 正则引擎 + 按需加载常用语言与 `one-light` 主题）瘦身后，Wrangler 发布预演实测体积为：`nono` 主 Worker 约 **446 KiB gzip（0.44 MiB）**，`nodesk` Worker 约 **1879 KiB gzip（1.83 MiB）**，两者均低于 Cloudflare Workers 免费版 **3 MiB** 的单脚本压缩体积上限，**免费套餐即可完整部署**。

```bash
NEXT_PUBLIC_BASE_PATH=/nodesk \
NEXT_PUBLIC_SITE_URL=https://nono.example.com/nodesk \
NEXT_PUBLIC_NONO_URL=https://nono.example.com \
pnpm --dir apps/nodesk run build:cf
pnpm --dir apps/nodesk run deploy
```

[apps/nono-worker/wrangler.toml](../../apps/nono-worker/wrangler.toml) 已默认启用以下绑定。请先发布 NoDesk，再发布主 Worker。若跳过 NoDesk，请先注释整个 `[[services]]` 配置块。

```toml
[[services]]
binding = "NODESK"
service = "nodesk"
```

### 5. 构建并发布 NoNo 主 Worker（含 Vue 前端静态资源）

```bash
npm run cf:build
npx wrangler deploy --config apps/nono-worker/wrangler.toml
```

在 Cloudflare Dashboard 为 `nono` Worker 绑定自定义域名（Custom Domain），完成后打开：
- `https://nono.example.com/readyz`：确认 `checks.postgres`（D1）与 `checks.nodesk`（R2）均为 `true`；
- `https://nono.example.com/setup`：使用 `BOOTSTRAP_TOKEN` 创建首位站长账户。

---

## 二、从现有 Docker 服务器（如 `nc48`）平滑迁移

> [!CAUTION]
> **密钥一致性**：迁移已有数据时，Cloudflare Worker 的 `ENCRYPTION_KEY` **必须与原服务器 `.env` 中的 `ENCRYPTION_KEY` 完全一致**，否则已加密的 LLM API Key、WebDAV 密码、文件夹分享令牌与通知渠道密钥将无法解密。密码哈希使用兼容的 `scrypt` 算法，用户无需重置密码即可直接登录。

### 1. 在源站或离线环境导出迁移包

在迁移窗口前先在原站创建一份常规安全快照（`npm run backup:create`），然后执行转换脚本 [scripts/migrate-to-cloudflare.mjs](../../scripts/migrate-to-cloudflare.mjs)：

```bash
# 方式 A：直接读取源站 PostgreSQL 18 与 NoDesk 内容目录
npm run cf:migrate -- \
  --database-url "postgresql://nono:YOUR_PASSWORD@127.0.0.1:5432/nono" \
  --nodesk-dir "/var/lib/docker/volumes/nono_nodesk_content/_data" \
  --r2-bucket "nono-nodesk" \
  --out-dir "./cf-migration-bundle"

# 方式 B：离线转换已导出的 JSON 文件
npm run cf:migrate -- \
  --input-json "./pg-export.json" \
  --nodesk-dir "./nodesk-content-backup" \
  --out-dir "./cf-migration-bundle"
```

迁移已完整覆盖所有持久业务表（含账号、站点、空间、目录、书签及 FTS5 索引、分享、回收站、API/MCP 令牌与 OAuth 授权、Passkey、注册邀请、审计日志、通知状态/渠道/投递记录、移动端收藏幂等记录、移动设备与推送历史）。为避免恢复/迁移产生异常推送，迁移会自动按主站恢复规则将 `mobile_devices` 置为禁用（待手机重新绑定）、取消在途 `mobile_push_attempts` 并过期旧 `mobile_events`。仅跳过短期临时数据（`WebAuthnChallenge`、`RegistrationCode`）、已退役的 `NoStar*` 表以及默认跳过的登录会话（可加 `--include-sessions` 一并导出）。请保留原站备份，妥善保管含密码哈希和令牌的导出目录。

输出目录 `./cf-migration-bundle` 包含：
- `d1-import.sql`：按外键父子拓扑顺序生成、使用 `ON CONFLICT(id) DO UPDATE`（无 `PRAGMA foreign_keys = OFF`、无 `REPLACE` 级联删除风险）的幂等 D1 导入 SQL（含重建后的 `links_fts` 中文二元分词索引）；
- `d1-snapshot.json`：可在后台“备份中心”直接导入的便携 JSON 快照；
- `r2-nodesk/` 与 `upload-r2.sh`：NoDesk 内容 JSON 与图片文件及其 R2 上传脚本；
- `reconciliation-manifest.json`：逐表行数与书签集合 SHA-256 对账清单。

### 2. 导入 D1 与上传 R2

```bash
# 1. 确保 D1 已应用初始结构迁移
npx wrangler d1 migrations apply DB --remote --config apps/nono-worker/wrangler.toml

# 2. 导入数据（建议在未接收新业务写入的空库执行，可安全重试且不会触发级联删除）
npx wrangler d1 execute DB --remote --config apps/nono-worker/wrangler.toml \
  --file ./cf-migration-bundle/d1-import.sql

# 3. 上传 NoDesk 内容与图片到 R2
(cd ./cf-migration-bundle && bash ./upload-r2.sh nono-nodesk)
```

### 3. 测试域名验收与切换流量

先在独立测试域名（如 `cf-test.noaul.com`）验收，确认以下项目全部通过后再切换正式 DNS：

```bash
node scripts/accept-deployment.mjs --base-url https://cf-test.noaul.com
```

1. 使用原站长账号与原密码登录（验证 `scrypt` 密码兼容与 `Secure; HttpOnly; SameSite=Lax` Cookie）。
2. 检查主页 `/`、旧别名（如 `/Nono`）、站长短地址（如 `/work`）与普通用户私密空间隔离。
3. 验证中文搜索、书签增删改查、回收站恢复、文件夹分享、Chrome 扩展 Token、OAuth 2.1 / MCP 12 工具。
4. 打开 `/nodesk`，验证内容展示、编辑保存刷新后持久化到 R2，以及备份中心本地下载/WebDAV 连接。
5. 切换正式域名 DNS 指向 Cloudflare Worker；保留原 `nc48` 容器停写冷备数日以便随时回退。

---

## 三、本地 Miniflare 5 验证

无需 Cloudflare 账号，直接在本地用真实的 `workerd` + 本地 D1 + 本地 R2 跑完整端到端回归测试：

```bash
npm run cf:test
```
