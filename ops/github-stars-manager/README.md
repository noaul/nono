# Upstream GitHub Stars Manager (`v0.9.4`) Deployment & Migration Kit

本目录为 `1o` 主机部署原上游 [AmintaCCCP/GithubStarsManager](https://github.com/AmintaCCCP/GithubStarsManager)（对应 `docs/superpowers/plans/2026-12-23-nono-multi-user-mcp-cloudflare.md` 第 **0.1** 与 **0.3** 节）提供独立、可运行、零凭据泄漏的部署与迁移工具集。

- 目标域名：`stars.noaul.com`
- 目标主机与路径：`1o`（总内存约 963 MiB），`/opt/github-stars-manager`
- 容器监听：`127.0.0.1:18097 -> 3000`（仅回环监听，由主机现有 Nginx/OpenResty 反向代理）
- 数据卷：`github_stars_manager_data -> /app/data`（SQLite `data.db` + 多账号 `profiles/`）
- 基线核对口径（0.1 只读盘点）：**633 条仓库记录**、**613 条 AI 摘要**、分类表与 Release 表各 0 条（最终切换以停写后清单为准）。

---

## 1. 上游 `v0.9.4` 核实结果

通过公开上游源码、发布说明与 GHCR 公开匿名 OCI Manifest（未访问任何凭证或服务器）核实如下：

| 核实项 | 核实值 |
| --- | --- |
| 上游仓库与正式标签 | `AmintaCCCP/GithubStarsManager` · `v0.9.4`（发布于 `2026-12-20T16:26:41Z`） |
| 官方全栈 Compose | `docker-compose.fullstack.yml`（单 Node 22 Alpine 进程，内置 `STATIC_DIR=/app/public`，同源托管 SPA + `/api`） |
| 官方全栈镜像 | `ghcr.io/amintacccp/github-stars-manager-fullstack:v0.9.4`（与 `:0.9.4` 指向同一索引） |
| 多架构 OCI Index 摘要 | `sha256:24086b00d974dfaed4c9e8f27bffdb1f8cc9f4085673e99b6464e92725b5bab6` |
| `linux/amd64` 摘要 | `sha256:d100b90cf56f900df4f1c76b450203f80d5aea155bde0ab9a2fc0df48e818b72` |
| `linux/arm64` 摘要 | `sha256:669d71968d40e80081b31ebfe13af846e28ac08f672d63fed6df7a0febe64343` |
| 认证机制 | `/api/*`（除 `GET /api/health` 外）强制 `Authorization: Bearer <API_SECRET>`，默认 fail-closed |
| 加密密钥格式 | `ENCRYPTION_KEY` 为 64 位十六进制（32 字节 AES-256-GCM）；非 64-hex 会经 SHA-256 归一化，**禁止复用 NoNo 密钥** |
| 导入接口 | `POST /api/sync/import`（Express JSON 上限 `50mb`），返回 `{ "imported": { ... } }` |
| 读取核对接口 | `GET /api/repositories?page=1&limit=1000`（上限 `limit=10000`）与 `POST /api/sync/export` |

---

## 2. 目录结构

| 文件 | 用途 |
| --- | --- |
| [`docker-compose.yml`](docker-compose.yml) | 固定 `v0.9.4` 与 OCI 摘要的全栈 Compose，绑定 `127.0.0.1:18097`、独立卷、日志轮转、健康检查及 `512m` 内存上限 |
| [`.env.example`](.env.example) | `1o` 环境变量模板（无任何真实密钥），需复制为 `.env` 并 `chmod 600` |
| [`reverse-proxy.nginx.conf.example`](reverse-proxy.nginx.conf.example) | `stars.noaul.com` Nginx/OpenResty 反代样例：入口保护、禁用未要求的 MCP/SSE/RPC/代理路由、禁止缓存 `/api/` |
| [`scripts/lib/migration.mjs`](scripts/lib/migration.mjs) | 零外部依赖核心库：字段映射、凭据剥离与泄漏审计、633/613 校验、样本抽取与按 GitHub ID 逐项对账 |
| [`scripts/export-from-nono-pg.mjs`](scripts/export-from-nono-pg.mjs) | 从 NoNo PostgreSQL 以 `READ ONLY` 事务（或从 `POST /api/nostar/sync/export` JSON）导出**不含任何凭据**的 Stars 快照并生成 `.sha256` |
| [`scripts/migrate-stars.mjs`](scripts/migrate-stars.mjs) | `convert` / `import` / `verify` 三段式迁移与首次联网同步前对账 CLI |
| [`scripts/backup.sh`](scripts/backup.sh) | 停容器安全打包 `/app/data` 数据卷并输出 SHA-256（绝不执行 `down -v`） |
| [`scripts/restore.sh`](scripts/restore.sh) | 支持校验和验证、先在隔离卷演练再确认覆盖生产卷的恢复脚本 |
| [`test/migration.test.mjs`](test/migration.test.mjs) | 基于 Node 24 内置 `node:sqlite` 与 mock 上游 `v0.9.4` HTTP 服务端的完整自动化测试（含 633/613 全链路演练） |

---

## 3. 字段映射与迁移差异报告（NoNo ↔ 上游 `v0.9.4`）

对照 NoNo `packages/server/prisma/schema.prisma`、`packages/server/src/routes/nostar/{common,sync-service}.ts` 与上游 `v0.9.4` `server/src/db/schema.ts`、`server/src/routes/{sync,repositories}.ts` 核实的关键差异：

| 字段 / 模块 | NoNo 现状 | 上游 `v0.9.4` 行为 | 本工具处理策略 |
| --- | --- | --- | --- |
| `repositories.custom_tags` | PG 定义 `@default("[]")`，未自定义的仓库也会导出 `[]` | `NULL` 表示“未自定义”，`'[]'` 表示“明确清空并隐藏标签” | **关键修复**：将空数组 `[]` 规范为 `null`，避免导入后隐藏所有仓库标签；非空 `custom_tags` 原样保留（报告记录转换数量） |
| `repositories.owner_login` / `owner_avatar_url` | `toLegacyRepository` 同时输出平铺字段与嵌套 `owner` | `POST /api/sync/import` **仅读取平铺字段** `owner_login`、`owner_avatar_url`；`GET /api/repositories` 返回嵌套 `owner` | 转换时强制输出平铺字段，对账时同时兼容平铺与嵌套 |
| `repositories.license` | PG 拆分为 `licenseKey`/`licenseName`/`licenseSpdxId`，导出为对象 | SQLite 单列 `TEXT`，仅存规范化 SPDX id 或 `null`；`NOASSERTION`/`Other`/`none`/`no-license` 均落 `null` | 统一规范为 SPDX 字符串或 `null`，与上游 `canonicalizeLicenseString` 完全一致 |
| `repositories.ai_summary` / `ai_tags` / `ai_platforms` / `topics` / `starred_at` / `custom_*` / `category_locked` / `subscribed_to_releases` | 全部存在 | 上游 `repositories` 表与 `POST /api/sync/import` 全部支持 | **无损迁移**，并在联网同步前按 GitHub `id` 逐条校验 |
| `repositories.description_display` / `tags_display` / `vector_indexed_license` | NoNo 无此列 | 上游 `v0.9.4` 新增列，默认 `NULL`（跟随全局偏好 / 需重算向量指纹） | 显式填 `null` |
| `repositories.full_name` 唯一性 | PG 唯一键为 `(userId, githubId)` | SQLite 对 `full_name` 额外设有 `UNIQUE` 约束，`INSERT OR REPLACE` 会静默覆盖重名行 | 转换校验阶段对大小写不敏感的重复 `full_name` 直接报错阻断 |
| `settings` 非字符串值 | PG `Json` 列可能为布尔值、数组或对象（如 `releaseSubscriptions`） | 上游 `POST /api/sync/import` 直接把值绑定给 `better-sqlite3`，遇到 boolean/object/array 会直接 500 报错 | 过滤掉所有敏感键后，将剩余安全设置的非字符串值统一序列化为字符串 |
| `ai_configs` / `webdav_configs` | 含加密密钥或脱敏 `***` 占位符 | SQLite 表对 `api_key_encrypted`、`password_encrypted` 设有 `NOT NULL`；导入新项时 `POST /api/sync/import` 传 `null` 会触发约束失败 | **按 0.3 要求完全剥离，不迁移**；部署后在上游 UI 重新配置 |
| `embedding_configs` / `vector_search_config` | 含 API Key / Worker Token | 上游 `POST /api/sync/import` 不支持导入这两项 | **按 0.3 要求完全剥离**；如需向量搜索在上游 UI 重新配置 |
| `NoStarAccount` / `github_token` / `proxy_config` / `rpc_download_config` / `mcp_*` / `repositoryIdentityAliases` | 含凭据或 NoNo 内部状态 | 上游凭据需用独立 `ENCRYPTION_KEY` 重新保存 | **完全剥离**；导入载荷经 `assertNoCredentialsLeaked` 深度审计 |

---

## 4. `1o` 部署步骤

### 4.1 准备目录与密钥（仅在 `1o` 执行）

```bash
sudo mkdir -p /opt/github-stars-manager
# 复制 ops/github-stars-manager/ 下全部文件到 /opt/github-stars-manager
cd /opt/github-stars-manager

cp .env.example .env
chmod 600 .env

# 分别生成 64 位十六进制随机 API_SECRET 与 ENCRYPTION_KEY（切勿复用 NoNo 密钥）
openssl rand -hex 32
openssl rand -hex 32
# 将两个值分别填入 .env 的 API_SECRET 与 ENCRYPTION_KEY，并独立异地备份 .env
```

### 4.2 拉取官方镜像并启动预验收实例

```bash
cd /opt/github-stars-manager
docker compose pull
docker compose up -d

# 核对容器运行状态、镜像摘要与健康检查
docker compose ps
docker inspect --format='{{.Image}} {{.RepoDigests}}' github-stars-manager 2>/dev/null || true
curl -fsS http://127.0.0.1:18097/api/health
# 预期返回包含 "status":"ok","authRequired":true

# 核对未携带 Bearer Token 的私有读取被拒绝（必须返回 401）
curl -i http://127.0.0.1:18097/api/repositories
```

### 4.3 配置反向代理与入口保护

参考 [`reverse-proxy.nginx.conf.example`](reverse-proxy.nginx.conf.example) 在 `1o` 现有 Nginx/OpenResty 中新增 `stars.noaul.com` 站点：

- 入口保护优先使用 **Cloudflare Access / mTLS / VPN 仅内网访问**（不占用 HTTP `Authorization` 头，与前端发送给 `/api/*` 的 `Authorization: Bearer <API_SECRET>` 零冲突）。
- 若暂用 HTTP Basic Auth，仅挂在 `/` 静态入口并清空向上游传递的 `Authorization` 头，`/api/` 交由上游 `API_SECRET` Bearer 校验（可叠加源 IP 白名单）。
- 强制拦截未要求的公网路径：`/mcp`、`/mcp/*`、`/sse`、`/messages`、`/api/mcp*`、`/api/settings/proxy*`、`/api/settings/rpc-download*`、`/api/download/rpc`、`/api/proxy/*`、`/api/xtweet*`、`/api/telegram*`。
- 禁止反代缓存 `/api/`，确认 Cookie 仅限 `stars.noaul.com`，不共享 `.noaul.com` 父域会话。

---

## 5. 零凭据迁移与首次联网同步前对账

### 5.1 在 `nc48` 只读导出不含凭据的数据

在旧版 NoNo 停写后先按 `docs/deployment/compose-verified-deploy.md` 完成整站快照，再执行只读导出（二选一）：

```bash
# 方式 A：直接只读查询 NoNo PostgreSQL（事务强制 READ ONLY，不查任何密文列）
DATABASE_URL="postgresql://..." node ops/github-stars-manager/scripts/export-from-nono-pg.mjs \
  --username nono \
  --out /tmp/nono-stars-sanitized.json

# 方式 B：清洗通过 NoNo 旧接口 POST /api/nostar/sync/export 导出的 JSON
node ops/github-stars-manager/scripts/export-from-nono-pg.mjs \
  --input-json /tmp/raw-nostar-export.json \
  --out /tmp/nono-stars-sanitized.json
```

> 若停写后最终盘点数量相比基线 `633 / 613` 有真实变动，请先核对停写清单并通过 `--expected-repos <N> --expected-ai-summaries <M>` 传入确认值。

### 5.2 加密传输并校验完整性

```bash
# nc48 -> 1o 仅传输脱敏 Stars JSON 与校验和（严禁复制 NoNo .env 或整库）
scp /tmp/nono-stars-sanitized.json /tmp/nono-stars-sanitized.json.sha256 1o:/opt/github-stars-manager/migration/

# 在 1o 验证校验和
cd /opt/github-stars-manager/migration
sha256sum -c nono-stars-sanitized.json.sha256
```

### 5.3 转换、样本试导入、全量导入与对账（在 `1o` 执行）

```bash
cd /opt/github-stars-manager

# 1. 转换为上游 v0.9.4 导入格式，并生成 5 条样本文件 + 差异报告
node scripts/migrate-stars.mjs convert \
  --input migration/nono-stars-sanitized.json \
  --out migration/upstream-import.json \
  --sample-out migration/upstream-import.sample.json \
  --sample-size 5 \
  --report migration/diff-report.json

# 2. 先 dry-run 检查载荷
node scripts/migrate-stars.mjs import \
  --input migration/upstream-import.json \
  --dry-run

# 加载 .env 中的 API_SECRET（仅当前 shell，不写入日志）
set -a && source .env && set +a

# 3. 先试导入 5 条样本，确认上游 200 OK 且页面可读
node scripts/migrate-stars.mjs import \
  --input migration/upstream-import.sample.json \
  --base-url http://127.0.0.1:18097 \
  --sample

# 4. 全量导入 633 条仓库记录与 613 条 AI 摘要
node scripts/migrate-stars.mjs import \
  --input migration/upstream-import.json \
  --base-url http://127.0.0.1:18097

# 5. 在首次联网同步 GitHub 之前，按 GitHub ID 全量比对 633 条记录与 613 条摘要及标签
node scripts/migrate-stars.mjs verify \
  --expected migration/upstream-import.json \
  --base-url http://127.0.0.1:18097 \
  --report migration/verify-report.json
```

### 5.4 验收、只读同步与备份恢复演练

1. **持久化与清缓存验证**：浏览器打开 `stars.noaul.com`，填入 `API_SECRET` 连接后端，抽检仓库、AI 摘要、标签与自定义分类；**清空浏览器本地存储/缓存**后刷新重新输入 `API_SECRET`，确认数据全部从持久化 SQLite 后端读回。
2. **只读重新配置凭据**：确认对账全绿后，再在上游设置中按需重新录入 GitHub PAT（仅需读取 Star 权限，**严禁启用或执行向 GitHub 反向写入 Star 或 Lists 的操作**）及 AI API Key。
3. **只读同步与峰值观察**：执行一次只读同步，对比同步前后摘要数（确认已有 613 条 AI 摘要未被覆盖），同时在 `1o` 上用 `docker stats --no-stream` 观察内存峰值是否处于 `512m` 预算内。
4. **重启与备份恢复演练**：
   ```bash
   docker compose restart app
   ./scripts/backup.sh
   ./scripts/restore.sh --archive backups/gsm-data-<TIMESTAMP>.tar.gz --target-volume gsm_restore_drill
   # 在临时端口用 gsm_restore_drill 挂载只读验证可启动且数据一致，演练完成后清理临时容器与 gsm_restore_drill 卷
   ```

---

## 6. 回退步骤

- 若迁移校验存在任何未解释的记录/摘要/标签差异、认证失效或内存 OOM：**立即停止切换**，保持 `nc48` 原 NoStar 数据与旧服务可读，不开放 `stars.noaul.com` 流量。
- `1o` 上只需停止容器（`docker compose down`，**禁止加 `-v`**）即可保留现场证据与备份。
- 正式开放写入后如需回滚，应先停止 `1o` 写入并导出增量变化，禁止直接用旧快照覆盖已产生的新编辑。

---

## 7. 本地自动化测试

```bash
node --test ops/github-stars-manager/test/migration.test.mjs
```

覆盖：633 条仓库 / 613 条 AI 摘要全链路迁移对账、`custom_tags: [] -> null` 防隐藏保护、`NOASSERTION` 许可证归一化、非字符串 `settings` 序列化、凭据剥离与泄漏阻断、重复 ID / 大小写重复 `full_name` / 数量不符检出、`API_SECRET` 鉴权拦截、PostgreSQL 只读无密文 SQL 审计，以及 Compose / `.env.example` / Nginx 反代 / `backup.sh` / `restore.sh` 静态与语法校验。

---

## 8. 尚未验证项（需主代理在目标环境实测）

1. **`1o` 主机实际拉取镜像与运行态资源观测**：本任务仅限本地与公开资料，未在 `1o`（963 MiB 内存）上实际执行 `docker compose pull/up` 及实测导入/只读同步时的真实内存峰值。
2. **`nc48` 生产 PostgreSQL 实时导出**：未连接 `nc48` 生产库；需由主代理在停写并制作安全快照后执行 `export-from-nono-pg.mjs` 并核对真实停写清单。
3. **`stars.noaul.com` 真实 HTTPS、反代入口保护与清缓存浏览器验收**：未操作 DNS、TLS 证书与 `1o` OpenResty/Nginx；需确认入口保护（Cloudflare Access / mTLS / Basic Auth）与前端 `Authorization: Bearer` 头互不冲突，且公网访问 `/mcp`、`/sse`、`/api/proxy/*` 返回 404。
4. **真实上游容器中首次只读 GitHub 同步后的摘要保持测试**：需在实机核实首次只读同步不会覆盖已导入的 613 条 AI 摘要与标签。
