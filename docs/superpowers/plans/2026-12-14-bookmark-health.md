# NoNo 书签管理与健康筛选 Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用户能在书签管理页跨文件夹找到失效、超时或尚未检查的书签，结合关键词与标签缩小范围，核对选中项后复查。

**Architecture:** 保留现有书签列表、状态记录和批量检查接口。无关键词时在已加载的书签中筛选，有关键词时由搜索接口先筛选再排名与截断，网络失败时回退本地筛选。无需迁移或新增后台任务。

**Tech Stack:** Node.js ≥24.15.0、Vue 3、TypeScript、Fastify、Prisma、PostgreSQL、Vitest、Playwright。

**Spec:** [产品原则](../../../PRODUCT.md) · [视觉规范](../../design/ui-contract.md) · [部署与恢复](../../deployment/compose-verified-deploy.md)

## Global Constraints

- 本轮提案聚焦 `/admin/links`。保留顶栏、文件夹、标签管理、排序、行内编辑、分享预填和重复检测。延用 NoMoney 紧凑布局与明暗主题，支持中英文、键盘操作、WCAG 2.1 AA 对比度。
- 搜索接口保留必填 `q`、`folderId`、`limit` 和原响应结构。新增可选 `tag`（精确匹配）与 `health`（`unchecked | ok | redirected | restricted | broken | timeout | invalid`）。全部状态时省略该参数，未检查匹配空值。多条件取交集。
- 无条件时显示当前文件夹。关键词、标签、健康状态任一生效时跨文件夹，标明当前范围。一键清空恢复原文件夹。仅展示已存结果，筛选和清空都不会主动探测网址、修复或删除书签。

## Review Focus

1. 条件命中排在搜索上限之后的书签时仍能找到。
2. 未检查与异常状态区分明确，筛选结果始终隔离用户数据。
3. 快速切换条件或清空后，过期响应不会覆盖新结果。
4. 筛选、重新检查或切换文件夹后，隐藏项不参与批量操作，空列表不能触发全库检查。
5. 手机窄屏和深色模式下仍能看清范围、结果数、焦点和操作按钮。

---

### Task 1 · Claude 负责搜索与数据层

**Files:** `packages/server/src/routes/admin/links.ts`、`packages/server/src/services/{repository,prisma.repository}.ts`、`packages/server/test/link-search.test.ts`、`tests/integration/postgres.mts`。

- [ ] 先编写组合搜索测试。构造高分但不符条件的记录和低分匹配项，断言 `q=docs&tag=work&health=broken&limit=1` 仅返回后者。覆盖空状态、无效参数 400、文件夹范围及不同账号。
- [ ] 运行 `npm test -w packages/server -- link-search` 确认新断言失败。
- [ ] 扩展 `LinkSearchOptions` 的 `tag?: string` 与 `health?: LinkHealthStatus | 'unchecked'`。路由校验参数，内存库与 PostgreSQL 在 limit 前执行相同条件，SQL 绑定参数，保留原排序、用户范围和文件夹路径。
- [ ] 复跑定向测试，增加一次性 PostgreSQL 库的组合搜索集成断言，提交服务端改动供审阅。

### Task 2 · agy1 负责视觉与交互，可与 Task 1 并行

**Files:** `packages/web/src/views/admin/LinksView.vue`、`packages/web/src/locales/{zh,en}.ts`、`packages/web/test/admin-links-view.test.ts`，需要时调整 `packages/web/src/styles/admin.css` 中书签页样式。

- [ ] 先写组件测试，覆盖组合筛选、清空、延迟回包、网络回退、复查后移出结果、排序与隐藏项选择。运行 `npm test -w packages/web -- admin-links-view` 确认新增场景失败。
- [ ] 梳理工具栏与状态列的视觉层级，提供可聚焦的状态筛选、范围与结果数、清空条件、无结果提示。窄屏自动换行，维持紧凑行布局和既有新建入口。
- [ ] 接入 Task 1 参数，保留搜索防抖和本地回退。选择集只包含当前可见项，禁止空 ID 请求，排序只作用于完整文件夹。复跑组件测试并提交前端改动供审阅。

### Task 3 · Codex 终审、推送和 nc48 验收

**Files:** `tests/e2e/link-health.smoke.spec.ts`，复核上述全部变更及线上基线至发布提交的差异。

- [ ] 补充桌面、窄屏端到端测试，验证键盘筛选、清空、无横向溢出和明暗主题。运行 `npm run test:e2e -- link-health`、`npm test`、`npm run test:gateway`、`npm run build:nono`，用隔离测试库验证生产查询。
- [ ] 逐项复核权限、查询一致性、批量操作边界、视觉与回归。修复后复测，排除本地配置与无关文件，推送已审阅的 main，核对远端 SHA。
- [ ] nc48 当前基线 `ef71dbeb`，本地基线 `d40ca2de`，本次包含已有顶栏更新。上线前复核服务器代码、环境与镜像，保留 .env，锁内快进到指定 SHA。在 `/opt/nono` 持有 `/var/lock/nono-deploy.lock` 运行 `npm run deploy:compose -- --skip-pull --dir /opt/nono --base-url http://127.0.0.1:8188`。
- [ ] 核对部署脚本的停写快照、候选端口和正式端口验收结果。复查容器健康、线上版本与公网 `https://noaul.com/readyz`、登录保护，记录旧镜像和快照编号。失败按部署手册恢复，恢复写入后避免用旧快照覆盖新增数据。
