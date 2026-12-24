# NoNo Cloudflare Workers + D1 书签 API 原型

这个独立项目用 Miniflare 和本地 D1 验证书签、空间权限、搜索和 MCP。完整站点仍按[主站部署手册](../../docs/deployment/cloudflare-tunnel.md)运行。下一阶段见 [Cloudflare 验证计划](../../docs/superpowers/plans/2026-12-24-cloudflare-validation.md)。

**当前仅适合本地测试。** [wrangler.toml](wrangler.toml) 的 `DB` 绑定使用全零占位 ID，未配置前端静态资源。访问 `/` 会得到 JSON 404。首次初始化接口会创建站长，测试环境应先限制访问，再初始化。

| 操作 | 主站 | 本原型 |
| --- | --- | --- |
| 检查服务 | `GET /readyz` | `GET /api/health`，检查响应中的 `status` 为 `ok` |
| 查询会话 | `GET /api/auth/session` | `GET /api/auth/me` |
| 获取空间列表 | `GET /api/admin/spaces` | `GET /api/dashboard/spaces` |
| 读取指定空间 | `GET /api/navigation/alice?space=work` | `GET /api/nav/alice/work` |
| 读取站长短地址 | `GET /api/navigation/work` | 尚未实现站长短名回退，单段地址按旧别名或用户名解析 |

主站 Web 客户端依赖 `{ code, data, message }` 响应格式，原型直接返回各接口的 JSON。要接入现有 Vue 前端，需要先适配路由和响应格式。

## 1. 支持范围与明确边界

### 1.1 原型已实现并经本地 Miniflare + D1 验证的能力

| 模块 | 实现内容 | 安全与隔离保障 |
| --- | --- | --- |
| 认证与会话 | `/api/auth/{setup,register,login,logout,me}` | Web Crypto `PBKDF2-HMAC-SHA256`（100,000 次迭代 + 随机盐）与常量时间比对；会话令牌仅存 SHA-256 摘要，`HttpOnly; SameSite=Lax` Cookie |
| 注册与地址防抢注 | 开关控制、保留路径拒绝（`admin`/`dashboard`/`mcp`/`nodesk`/`nostar`/`nomoney` 等）、大小写不敏感并发唯一约束 | `Alice` 与 `alice` 并发注册最多 1 人成功（`201` / `409`）；新账号仅创建 1 个空白私密默认空间 |
| 双后台权限分离 | 平台控制台 `/api/admin/{overview,users,users/:id,registration,access-policy,audit}` 与个人工作台 `/api/dashboard/*` | `/api/admin/*` 仅允许具备平台权限的浏览器会话；普通用户与个人/MCP Bearer Token 统一返回 `403`；停用账号立即清除会话并撤销全部空间令牌；站长与最后一名管理员受保护 |
| 多空间与公开导航 | `/api/dashboard/spaces*`、`/api/nav`、`/api/nav/:username`、`/api/nav/:username/:spaceSlug` | 跨用户/跨空间 ID 探测返回 `404`；私密空间对访客统一返回 `404` 不泄露名称与数量；公开导航仅返回全祖先公开且非收件箱/无密码目录；混合空间批量移动整批拒绝；已归档空间拒绝新增书签且不回落默认空间，空间属性修改限制待补 |
| 配额与并发写入 | `computeAccess` 复用主站规则（个人覆盖 → 最高有效用户组 → 方案默认值，受硬上限约束） | D1 单语句原子条件写入 `INSERT OR IGNORE ... SELECT ... WHERE (SELECT COUNT(*) ...) < ?` + `UNIQUE(space_id, url_normalized)`；并发重复提交幂等不占配额，超额精确返回 `409 QUOTA_EXCEEDED` |
| 中文与中英混合搜索 | D1 SQLite `FTS5`（CJK 字符二元切词 `links_fts`）+ `LIKE` 精确短语验证 | 强制按 `(user_id, space_id)` 过滤，无跨空间结果泄漏 |
| 空间绑定 MCP | `POST /mcp`（JSON-RPC 2.0 `initialize`、`tools/list`、`tools/call`） | 仅认空间绑定 Bearer Token；拒绝从工具参数传入 `userId`/`spaceId`/`role`；按 scope（`bookmarks:read`、`bookmarks:write`、`bookmarks:organize`）逐次校验；撤销与归档即时生效；禁止直接写入公开目录 |
| 空间导出 | `GET /api/dashboard/spaces/:spaceId/export` | 不含凭据与令牌，归档空间仍允许只读导出 |

### 1.2 明确不纳入本原型范围（继续保留 Docker 完整版）

- **NoDesk 内容与图片**继续保存在 Docker 持久卷，独立部署前需要验证存储与恢复方案。
- **长驻后台任务与调度器**：断链巡检、定时备份、推送 Outbox `FOR UPDATE SKIP LOCKED` 需另行改造为 Cron Triggers / Queues / Durable Objects。
- **独立产品**：NoMoney（`k22`）与上游 GithubStarsManager（`1o`）不纳入 Workers 迁移。
- **Cloudflare Containers**：其默认容器磁盘为临时存储（重启/重建即失），不能直接承载 PostgreSQL 或 NoDesk 持久卷。
- **前端 Vue SPA 静态资源托管、Passkey/WebAuthn、OAuth 2.1 动态授权页、Turnstile 与邮箱验证**：当前原型验证后端数据层、隔离、搜索、配额与 MCP 协议边界，尚未打包前端静态页与完整 OAuth 2.1 流程。

---

## 2. 本地 Miniflare + D1 验证命令与实测结果

在仓库根目录使用 Node.js 24.15+ 和 npm 运行。测试会打包 Worker、创建临时 D1 并应用 [初始迁移](migrations/0001_init.sql)，无需 Cloudflare 账号。预期 3 组测试通过，输出包含 `localMiniflareD1Metrics`。

```bash
npm --prefix apps/nono-worker ci
npm --prefix apps/nono-worker run typecheck
npm --prefix apps/nono-worker test
npm --prefix apps/nono-worker audit
```

> 以下为 2026-12-24 在本地 Miniflare 5 和 D1 SQLite 上的一次测试结果。耗时随机器和负载变化，云端延迟、冷启动和费用需要单独测量。

| 验证场景（真实 Miniflare 5 + 本地 D1） | 实测结果 | 本地观测指标 |
| --- | --- | --- |
| 双后台 RBAC、保留字、大小写并发注册（`Alice` vs `alice`）、禁用立即吊销 Session 与 Token | 通过（`201` + `409`，普通用户/个人 Token 访 `/api/admin/*` 均 `403`） | 整套用例 ~2.25s（含 PBKDF2 100k 次派生） |
| 双账号多空间隔离（`alice` & `bob` 各含 `1`/`work`）、公开/私密目录过滤、混合空间批量移动拒绝、归档拒写、空间绑定 MCP 权限与撤销 | 通过（跨账号/私密空间统一 `404`、只读 MCP 写操作 `403`、传 `spaceId` 参数 `400`、撤销即 `401`、归档即 `403`） | 整套用例 ~2.26s |
| 并发重复写入幂等（5 并发同 URL）+ 并发配额上限（剩余 2 额度发起 10 并发新 URL） | 通过（重复写入精确 `1` 新建 + `4` `existing`；超额写入精确 `2` 新建 + `8` `409 QUOTA_EXCEEDED`） | 10 并发写入单请求均耗时 ~119.85ms（本地端到端耗时） |
| 中文短语检索（`中文检索`，60 条双语样本） | 通过（精确命中且无跨空间泄漏） | 端到端 ~16.43ms，D1 引擎 `fts5-cjk-bigram`，`rows_read = 3`、`duration = 1ms` |
| 中英混合检索（`边缘数据库 D1`，60 条双语样本） | 通过（精确命中） | 端到端 ~10.84ms，D1 引擎 `fts5-cjk-bigram`，`rows_read = 3`、`duration = 1ms` |

隔离依赖[复合外键](migrations/0001_init.sql)和请求时的权限检查。配额测试验证了条件写入与唯一约束在这组并发请求下的行为。中文短语使用 [FTS5 二元切词](src/search.ts)和精确匹配，表中读取行数只对应这组样本。

## 3. 与 Docker + PostgreSQL 18 完整版及 Hyperdrive 方案对比

| 维度 | Docker + PostgreSQL 18（当前主线） | Cloudflare Workers + D1（本原型） | Workers + Hyperdrive + 托管 PG（可选） |
| --- | --- | --- | --- |
| 中文搜索 | 原生 `pg_trgm` + 生成列 `searchText`，支持任意子串与相似度排序 | 需维护 `FTS5` CJK 二元切词表 + `LIKE` 校验，额外写入量待测，无原生 trigram 模糊拼写容错 | 完整保留 `pg_trgm` 与既有 Prisma SQL |
| 并发写入模型 | 多连接 MVCC + 行锁 + `pg_advisory_xact_lock` + `FOR UPDATE SKIP LOCKED` | 单主库串行写（单语句原子条件写入可保配额精确，但不支持跨多语句交互式长事务） | 保留 PG 完整事务，但仍需维护外部托管 PG 与连接成本 |
| 成本估算口径（仅供参考，非实测账单） | 固定 VPS 成本（`nc48` 已有），无按行计费风险 | Cloudflare D1 按 `rows_read` / `rows_written` 与存储量计费；高并发扫描或未命中 FTS 索引的 `LIKE` 会显著放大 `rows_read` | Workers 费用 + 外部托管 PG 固定月费 |
| 运维与生态 | 完整承载 NoNo + NoDesk + 备份恢复，可自托管 | 免自管服务器，适合纯书签只读/轻量写入场景；缺少 NoDesk 文件卷与长驻任务 | 仍依赖外部数据库运维，迁移收益低于纯 D1 |

---

## 4. 云端试验前的工作

- 给 HTTPS 会话 Cookie 加上 `Secure`，校验浏览器写请求来源，限制首次初始化入口。
- 为站长补齐短地址和冲突处理，覆盖私密空间、已用用户名及旧别名。
- 限制已归档空间的属性修改，恢复时原子检查活动空间配额，保留现有只读导出。
- 在独立测试环境验证 D1 延迟与行数消耗。补齐迁移对账、增量回放和恢复演练后，再评估是否切换生产流量。

具体用例、通过条件和回退顺序见[验证计划](../../docs/superpowers/plans/2026-12-24-cloudflare-validation.md)。
