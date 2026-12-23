# NoNo Cloudflare Workers + D1 书签原型（计划第 8 节）

本目录为 `docs/superpowers/plans/2026-12-23-nono-multi-user-mcp-cloudflare.md` **第 8 节（可选的 Cloudflare 原生书签版）** 的独立验证包。仅包含 `apps/nono-worker/`，未改动主仓库任何文件、未使用云端凭据、未部署至 Cloudflare 生产环境。

---

## 1. 支持范围与明确边界

### 1.1 原型已实现并经本地 Miniflare + D1 验证的能力

| 模块 | 实现内容 | 安全与隔离保障 |
| --- | --- | --- |
| 认证与会话 | `/api/auth/{setup,register,login,logout,me}` | Web Crypto `PBKDF2-HMAC-SHA256`（100,000 次迭代 + 随机盐）与常量时间比对；会话令牌仅存 SHA-256 摘要，`HttpOnly; SameSite=Lax` Cookie |
| 注册与地址防抢注 | 开关控制、保留路径拒绝（`admin`/`dashboard`/`mcp`/`nodesk`/`nostar`/`nomoney` 等）、大小写不敏感并发唯一约束 | `Alice` 与 `alice` 并发注册最多 1 人成功（`201` / `409`）；新账号仅创建 1 个空白私密默认空间 |
| 双后台权限分离 | 平台控制台 `/api/admin/{overview,users,users/:id,registration,access-policy,audit}` 与个人工作台 `/api/dashboard/*` | `/api/admin/*` 仅允许具备平台权限的浏览器会话；普通用户与个人/MCP Bearer Token 统一返回 `403`；停用账号立即清除会话并撤销全部空间令牌；站长与最后一名管理员受保护 |
| 多空间与公开导航 | `/api/dashboard/spaces*`、`/api/nav`、`/api/nav/:username`、`/api/nav/:username/:spaceSlug` | 跨用户/跨空间 ID 探测返回 `404`；私密空间对访客统一返回 `404` 不泄露名称与数量；公开导航仅返回全祖先公开且非收件箱/无密码目录；混合空间批量移动整批拒绝；归档空间拒绝写入且不回落默认空间 |
| 配额与并发写入 | `computeAccess` 复用主站规则（个人覆盖 → 最高有效用户组 → 方案默认值，受硬上限约束） | D1 单语句原子条件写入 `INSERT OR IGNORE ... SELECT ... WHERE (SELECT COUNT(*) ...) < ?` + `UNIQUE(space_id, url_normalized)`；并发重复提交幂等不占配额，超额精确返回 `409 QUOTA_EXCEEDED` |
| 中文与中英混合搜索 | D1 SQLite `FTS5`（CJK 字符二元切词 `links_fts`）+ `LIKE` 精确短语验证 | 强制按 `(user_id, space_id)` 过滤，无跨空间结果泄漏 |
| 空间绑定 MCP | `POST /mcp`（JSON-RPC 2.0 `initialize`、`tools/list`、`tools/call`） | 仅认空间绑定 Bearer Token；拒绝从工具参数传入 `userId`/`spaceId`/`role`；按 scope（`bookmarks:read`/`write`/`organize`）逐次校验；撤销与归档即时生效；禁止直接写入公开目录 |
| 空间导出 | `GET /api/dashboard/spaces/:spaceId/export` | 不含凭据与令牌，归档空间仍允许只读导出 |

### 1.2 明确不纳入本原型范围（继续保留 Docker 完整版）

- **NoDesk 文件卷与静态博客构建**：保留在 `nc48` Docker 完整版（若未来接 Cloudflare，需单独评估 R2 对象存储与静态发布流水线）。
- **长驻后台任务与调度器**：断链巡检、定时备份、推送 Outbox `FOR UPDATE SKIP LOCKED` 需另行改造为 Cron Triggers / Queues / Durable Objects。
- **独立产品**：NoMoney（`k22`）与上游 GithubStarsManager（`1o`）不纳入 Workers 迁移。
- **Cloudflare Containers**：其默认容器磁盘为临时存储（重启/重建即失），不能直接承载 PostgreSQL 或 NoDesk 持久卷。
- **前端 Vue SPA 静态资源托管、Passkey/WebAuthn、OAuth 2.1 动态授权页、Turnstile 与邮箱验证**：当前原型验证后端数据层、隔离、搜索、配额与 MCP 协议边界，尚未打包前端静态页与完整 OAuth 2.1 流程。

---

## 2. 本地 Miniflare + D1 验证命令与实测结果

```bash
cd apps/nono-worker
npm install
npm run typecheck
npm test
```

> **重要说明**：以下延迟与读写行数来自本机 **Miniflare 5 (`workerd`) + 本地 D1 SQLite** 实测，**绝不等同于 Cloudflare 全球边缘网络的真实云端延迟、冷启动或生产账单成本**。

| 验证场景（真实 Miniflare 5 + 本地 D1） | 实测结果 | 本地观测指标 |
| --- | --- | --- |
| 双后台 RBAC、保留字、大小写并发注册（`Alice` vs `alice`）、禁用立即吊销 Session 与 Token | 通过（`201` + `409`，普通用户/个人 Token 访 `/api/admin/*` 均 `403`） | 整套用例 ~1.95s（含 PBKDF2 100k 次派生） |
| 双账号多空间隔离（`alice` & `bob` 各含 `1`/`work`）、公开/私密目录过滤、混合空间批量移动拒绝、归档拒写、空间绑定 MCP 权限与撤销 | 通过（跨账号/私密空间统一 `404`、只读 MCP 写操作 `403`、传 `spaceId` 参数 `400`、撤销即 `401`、归档即 `403`） | 整套用例 ~2.08s |
| 并发重复写入幂等（5 并发同 URL）+ 并发配额上限（剩余 2 额度发起 10 并发新 URL） | 通过（重复写入精确 `1` 新建 + `4` `existing`；超额写入精确 `2` 新建 + `8` `409 QUOTA_EXCEEDED`） | 10 并发写入单请求均耗时 ~127.11ms（本地 D1 串行化排队） |
| 中文短语检索（`中文检索`，60 条双语样本） | 通过（精确命中且无跨空间泄漏） | 端到端 ~16.76ms，D1 引擎 `fts5-cjk-bigram`，`rows_read = 3`、`duration = 1ms` |
| 中英混合检索（`边缘数据库 D1`，60 条双语样本） | 通过（精确命中） | 端到端 ~7.89ms，D1 引擎 `fts5-cjk-bigram`，`rows_read = 3`、`duration = 0ms` |

**技术结论**：
1. **多空间隔离与双后台权限**：可在 Workers + D1 上通过复合外键 `(space_id, user_id)` / `(folder_id, user_id, space_id)`、PBKDF2 + 哈希会话/令牌与显式权限校验达成同等逻辑隔离。
2. **D1 并发与配额控制**：单语句原子条件写入 `INSERT OR IGNORE ... SELECT ... WHERE (SELECT COUNT(*) ...) < ?` 配合 `UNIQUE(space_id, url_normalized)` 可在 D1 单主写模型下精确防超额与防重复；但在高并发写入时所有写请求都会在单 D1 实例上串行排队（本地 10 并发即出现 ~127ms 均耗时）。
3. **中文检索**：D1 原生无 `pg_trgm`；通过 `FTS5` 维护 CJK 字符二元切词表（`links_fts`）+ `LIKE` 精确校验，可将 60 条样本的中文短语检索 `rows_read` 压低至 `3` 行，但会带来约 2 倍写放大（写入/更新/删除书签时需同步维护 `links_fts`），且不具备 `pg_trgm` 的模糊拼写相似度排序。

---

## 3. 与 Docker + PostgreSQL 18 完整版及 Hyperdrive 方案对比

| 维度 | Docker + PostgreSQL 18（当前主线） | Cloudflare Workers + D1（本原型） | Workers + Hyperdrive + 托管 PG（可选） |
| --- | --- | --- | --- |
| 中文搜索 | 原生 `pg_trgm` + 生成列 `searchText`，支持任意子串与相似度排序 | 需维护 `FTS5` CJK 二元切词表 + `LIKE` 校验，写放大约 2x，无原生 trigram 模糊拼写容错 | 完整保留 `pg_trgm` 与既有 Prisma SQL |
| 并发写入模型 | 多连接 MVCC + 行锁 + `pg_advisory_xact_lock` + `FOR UPDATE SKIP LOCKED` | 单主库串行写（单语句原子条件写入可保配额精确，但不支持跨多语句交互式长事务） | 保留 PG 完整事务，但仍需维护外部托管 PG 与连接成本 |
| 成本估算口径（仅供参考，非实测账单） | 固定 VPS 成本（`nc48` 已有），无按行计费风险 | Cloudflare D1 按 `rows_read` / `rows_written` 与存储量计费；高并发扫描或未命中 FTS 索引的 `LIKE` 会显著放大 `rows_read` | Workers 费用 + 外部托管 PG 固定月费 |
| 运维与生态 | 完整承载 NoNo + NoDesk + 备份恢复，零供应商锁定 | 免自管服务器，适合纯书签只读/轻量写入场景；缺少 NoDesk 文件卷与长驻任务 | 仍依赖外部数据库运维，迁移收益低于纯 D1 |

---

## 4. 未完成项与上线前门禁 / 回退原则

### 4.1 尚未完成与待验证项
1. **真实 Cloudflare 边缘环境压测**：本原型未连接真实 Cloudflare 账号或生产 D1；真实云端跨区读写延迟、D1 单库写入排队上限与真实 `rows_read`/`rows_written` 账单需在独立测试账号中验证。
2. **PostgreSQL → D1 数据迁移与双向对账工具**：尚未编写将 `nc48` PostgreSQL 全量账号/空间/目录/书签/标签迁入 D1 并重建 `links_fts` 的迁移与回归校验脚本。
3. **前端与完整 OAuth 2.1 / Passkey / 回收站 / 分享链接适配**：当前原型聚焦核心隔离、配额、中文检索与 MCP 边界，尚未补齐前端静态资产绑定、OAuth 2.1 PKCE 授权码流程、回收站与 `/s/` 分享链接。

### 4.2 决策与回退准则
- 按计划第 8 节原则：**在 Cloudflare 原生版未达到与 Docker 完整版同等的隔离、中文检索精度、备份恢复与成本可控标准前，继续使用 `nc48` Docker 完整版（必要时先用第 7 节 Cloudflare Tunnel 接入）。**
- 若后续试点上线后出现 D1 写入瓶颈、检索退化或账单异常，直接将 DNS / Tunnel 切回 `nc48` Docker 实例，并以导出快照对账补齐试点期间增量书签。
