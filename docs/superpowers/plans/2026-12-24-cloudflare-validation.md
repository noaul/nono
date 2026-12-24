# NoNo Cloudflare 验证与迁移评估计划

> 执行时按任务勾选。使用 Superpowers 的执行代理可按 `executing-plans` 逐项实施。本文记录待办，勾选前须附上对应环境的验证结果。

**目标**　确认现有 Cloudflare 入口能保持账号隔离和授权行为，再评估原生书签 API 与 NoDesk 是否值得迁移。第一轮只做验证，生产入口保持原样。

**架构**　当前 `noaul.com` 经 Cloudflare、OpenResty 进入 `nc48` 的 Compose 网关。Tunnel 可以替换回源链路，数据仍留在原站。Workers + D1 和 NoDesk OpenNext 分别使用独立测试环境，两项试验可单独停止。

**技术栈**　Node.js 24.15+、npm、pnpm 11.8.0、PostgreSQL 18、Miniflare、D1、OpenNext。

**依据**　[接入与公网验收](../../deployment/cloudflare-tunnel.md) · [书签 API 原型](../../../apps/nono-worker/README.md) · [NoDesk 构建](../../../apps/nodesk/README.md) · [MCP 授权](../../deployment/bookmark-mcp.md)

## 基线与限制

| 截至 2026-12-24，代码基线 `c387486b` | 已有证据 | 还需验证 |
| --- | --- | --- |
| 现有代理 | 上次发布已从公网和源站核对 `/work` 与旧地址，首页仍为独立空间 | 跨会话缓存、真实 IP、Passkey 和完整 OAuth 回调 |
| Workers + D1 | 本地类型检查、构建和 3 组 Miniflare 测试通过 | 独立云端 D1、真实读写开销、前端兼容和数据恢复 |
| NoDesk | OpenNext 本地构建可生成 Worker 和静态资源 | 云端中间件、同源会话、内容持久化、通知与备份 |

- 测试使用独立域名、测试账号、合成书签和单独的存储。不要导入生产会话、令牌、密钥或数据库副本。报告只记录脱敏结果。
- 所有命令从仓库根目录执行。主项目的 `npm run verify:all` 不含独立 Worker 测试和 OpenNext 构建。
- 生产 DNS、回源规则和数据库切换另行安排。先确定测试请求量、预算与延迟目标，再进行云端用量测试。

## 重点检查

1. 旧链接即使返回 HTML 200，也可能没有加载目标空间。以空间 ID 和刷新后的内容为准。
2. 同一私密地址在所有者退出后仍可能被缓存。匿名和另一账号都应收到 404。
3. 已被用户名或旧别名占用的短名必须保留原归属，私密空间不可回落到其他内容。
4. 只有一个空余名额时，同时恢复两个空间最多成功一次，失败不能改变首页或默认空间。
5. NoDesk 即使首页可见，也可能因 CSP 或 API 路由错误无法保存。必须刷新并核对持久化结果。

## 1. 复核现网入口

使用 [公网验收命令](../../deployment/cloudflare-tunnel.md) 和 [部署验收脚本](../../../scripts/accept-deployment.mjs)。记录日期、应用提交、入口、状态码和缓存头。现有代理通过即可继续，不要求先启用 Tunnel。

- [ ] 验收脚本通过，`/readyz` 的 PostgreSQL 和 NoDesk 检查均为真。验证 `/nono/work?view=all#links` 最终显示 `/work?view=all#links`，新旧接口返回同一空间，首页不变。
- [ ] 用所有者、无痕窗口和另一测试账号交替请求同一私密空间。确认内容隔离，动态响应没有共享缓存命中。核对受控请求的客户端 IP 与审计记录。
- [ ] 复测 Passkey 登录、OAuth 发现、授权、测试空间收藏和撤销。未授权 `/mcp` 返回 401 和 `WWW-Authenticate`，撤销后原令牌失效，协议请求不出现交互挑战。
- [ ] 如需验证 Tunnel，在测试域名按接入手册重复上述检查。模拟测试隧道中断后恢复旧入口，确认数据源未变。记录结果后关闭临时入口。

## 2. 补齐书签原型的云端试验前置条件

修改 [Worker 路由](../../../apps/nono-worker/src/index.ts) 和[本地测试](../../../apps/nono-worker/test/worker-d1.test.mjs)。每项先在本地增加失败用例，再实现并复测。每组改动独立提交。

- [ ] **会话和初始化**　扩展测试请求助手以支持 HTTPS 和自定义请求头。检查初始化、登录与退出均带 `Secure; HttpOnly; SameSite=Lax`。Cookie 写请求拒绝跨站来源，合法同源请求可用。保留 Bearer MCP 客户端的独立授权流程。首次初始化只允许受控操作者，完成后再次初始化返回 409。
- [ ] **空间地址**　使 `GET /api/nav/work` 与 `GET /api/nav/nono/work` 返回同一站长空间。覆盖普通用户同名空间、保留路径、已有用户名与旧别名、私密和归档空间。按[主站隔离用例](../../../packages/server/test/space-isolation.test.ts)核对行为。
- [ ] **归档与配额**　归档后禁止直接改名、公开、设为首页或默认，保留只读导出。恢复时按 [computeAccess](../../../apps/nono-worker/src/access-policy.ts) 的限额做原子条件更新。剩一个名额时并发恢复两个空间，预期一个成功、另一个返回 409，最终活动数不超额。
- [ ] 按原型 README 运行独立安装、类型检查、测试与审计。保留原 3 组回归结果和新增用例，逐项记录未通过的检查。

## 3. 在隔离环境测 Workers + D1

- [ ] 从 [Wrangler 配置](../../../apps/nono-worker/wrangler.toml) 派生本地测试配置，使用独立 Worker 名称和测试 D1 的 `DB` 绑定。先限制所有预览入口的访问，核对目标库，再应用 [0001_init.sql](../../../apps/nono-worker/migrations/0001_init.sql)。确认 `links_fts` 可用，`GET /api/health` 返回 `status: ok`。
- [ ] 用站长和两个普通账号重跑空间隔离、MCP 只读与撤销测试。对同一 URL 并发写入 5 次，只新增 1 条。剩余 2 条书签额度时并发写入 10 个不同 URL，应有 2 次创建和 8 次 `409 QUOTA_EXCEEDED`。
- [ ] 对相同的 60 条双语样本分别测试中文短语、中英混合、单字和未命中查询。与 PostgreSQL 对照命中集合，单列排序差异。记录地区、样本量、首次请求耗时、重复请求 p50/p95、错误率和 D1 读写行数。按测试时的 [D1 价格](https://developers.cloudflare.com/d1/platform/pricing/) 和 [Workers 价格](https://developers.cloudflare.com/workers/platform/pricing/) 估算月费，注明请求量和存储假设。
- [ ] 如要验证页面，先适配[主站客户端](../../../packages/web/src/api/client.ts)使用的会话、空间和导航响应，再配置 SPA 资产。确认刷新 `/work` 能加载数据，未知 API 和 MCP 错误仍返回协议响应。单独记录未覆盖的编辑、删除、回收站、分享、OAuth、Passkey、WebDAV 和定时任务。

## 4. 独立验证 NoDesk OpenNext

- [ ] 按 NoDesk README 执行 `build:cf`，检查 Worker 入口与静态资源。记录 [compatibility_date](../../../apps/nodesk/wrangler.toml) 和中间件告警。调整兼容日期时用同一组用例做前后对照。
- [ ] 在独立域名将 `/nodesk` 及其子路径路由到预览 Worker，根路径下的 `/api/*` 接到同源 NoNo 测试后端。验证登录、退出、资源加载、[CSP nonce](../../../apps/nodesk/src/proxy.ts)、内容保存后刷新、通知读取和备份列表。重启后再核对内容与图片。
- [ ] 记录依赖的 API 和存储路径。若仍依赖源站，报告明确标为混合部署。撤销预览路由后确认原站工作台可用。

## 5. 迁移决策和回退演练

- [ ] 用合成数据演练 PostgreSQL → D1 导入、重建搜索索引和增量回放。按账号和空间比对目录层级、书签、标签、权限及归档状态，重复导入不产生重复项。测试失败后从备份恢复并重新对账。
- [ ] 报告按环境列出提交、日期、用例、预期与实测、延迟、消耗、费用假设、未覆盖功能和回退耗时。隔离、授权、对账或恢复失败，或超过约定预算和延迟目标时，保留原部署。
- [ ] 本轮结束后撤销测试凭据、移除临时路由并清理专用资源。若未来试点接收真实写入，回退前须暂停写入、导出并回放增量、核对两端数据，再恢复原入口并复验。对账失败时保留两端数据，暂停切换。
