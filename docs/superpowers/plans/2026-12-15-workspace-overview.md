# NoNo 跨应用待办与总览 Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 NoDesk「今日」和 NoNo 后台总览快速识别需要处理的事项，一次点击进入对应的书签、到期项目或未读版本列表。

**Architecture:** 两个入口继续使用现有权限和数据接口，通过同源相对链接传递明确的筛选条件。目标页面只改变显示范围，所有写操作仍由用户发起。沿用各应用的构建边界，无需数据库迁移。

**Tech Stack:** Vue、React、Next.js、TypeScript、Fastify、Vitest、Playwright。

**Spec:** [产品设计](../../../PRODUCT.md) · [视觉规范](../../design/ui-contract.md) · [发布手册](../../deployment/compose-verified-deploy.md)

## Global Constraints

- 基线为 `7655d472`。复用现有组件、主题和国际化。兼顾键盘、360px 窄屏、桌面以及明暗模式。保持各应用独立打包。
- `/admin/links?health=issues#bookmark-tools` 展示启用检查且状态为 broken、timeout 或 invalid 的书签。未检测的记录不可描述为正常。
- `/nomoney/dashboard?due=overdue` 的 due 可以是 overdue、today、week、month，依次表示逾期、当天、1–7 天、8–30 天。摘要优先链接到最紧急的非空区间。无到期项目时用原始路径。
- `/nostar/?view=releases&show=unread` 进入未读版本。保留订阅来源与预发布偏好，不自动标记已读。无未读时可用 `/nostar/`。
- 仅管理员会话请求 `/api/admin/overview`。各数据块独立降级，读取失败与数量为零分开显示。所有跳转限于既定应用与参数。

## Review Focus

1. 普通用户不请求管理概览、不显示 NoMoney 私有数据。
2. 汇总与列表一致，禁用检查、未检测、受限或重定向链接不能算作异常。
3. 到期边界和跨年结果按 daysLeft 计算，保留原币种及续费行为。
4. 直接访问、刷新、切换视图、无效参数与既有偏好不会造成错误操作。
5. 窄屏、深色、空数据、部分服务离线和刷新竞争不会阻断其他入口。

### Task 1 · A1 负责 NoDesk 今日和 NoNo 总览

- [ ] 在 `apps/nodesk/tests/today-overview.test.mts` 和 `packages/web/test/admin-dashboard-workbench.test.ts` 验证跳转、权限和降级行为。
- [ ] 改进 `apps/nodesk/src/app/(home)/today-overview-model.ts`、`ambient-workbench.tsx` 和 `apps/nodesk/src/styles/ambient-workbench.css`。显示轻重缓急、可切换的待处理视图、刷新时间与直达入口。
- [ ] 改进 `packages/web/src/views/admin/AdminDashboard.vue`、样式和双语文案，保留原有常用操作、指标与权限。用现有接口增加可操作摘要，避免混淆加载、无数据和异常。
- [ ] 运行 NoDesk 测试和类型检查、Web 总览测试与构建，交付 Codex 审查。

### Task 2 · Claude 负责 NoMoney 到期管理

- [ ] 先测 `apps/nomoney/frontend/src/Dashboard.tsx` 对区间边界、资产交集、重置、空状态的处理。
- [ ] 将到期分布与清单结合成可交互的视图，支持时间、资产、关键词筛选和直达。保留年度切换、币种、续费和撤销。运行前端测试并构建。

### Task 3 · Claude 负责 NoStar 更新阅读

- [ ] 在 `apps/nostar/src/App.tsx` 与 `components/ReleaseTimeline.tsx` 相关测试中覆盖未读直达、无效参数、筛选和手动切换。
- [ ] 改善版本列表信息层级、全部与未读切换和未读数量反馈，尊重用户的阅读状态。运行 NoStar 测试、类型检查和构建。

### Task 4 · Codex 负责书签联动、整体验收与发布

- [ ] 为 `packages/server/src/routes/admin/links.ts`、两种 repository、`packages/web/src/views/admin/LinksView.vue` 增加 issues 条件与测试，在 limit 前应用相同规则。验证搜索、重置及编辑入口。
- [ ] 用 `tests/e2e` 验证跨页面跳转，修正上一轮发现的 NoStar 首次连接模拟状态并保留已连接场景。核对移动和桌面布局、授权和回归测试。
- [ ] 逐项审阅变更，修复问题后推送 main。核对 nc48 版本，锁内按指定提交快进，运行仓库部署脚本。验收快照、候选与正式端口、容器及公网并记录版本。
