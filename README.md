# NoNo

[简体中文](README.md) · [English](README_EN.md)

<p align="center"><img src="design/icons/nono-duo-512.png" width="96" height="96" alt="NoNo"></p>

NoNo 是一个可自托管的个人数字工作台，将网址导航、内容站、个人资产与域名、GitHub Stars 放在同一域名下。适合个人及少量可信用户使用。

## 产品与入口

| 产品 | 入口 | 主要功能 | 账号与存储 |
| --- | --- | --- | --- |
| **NoNo** | `/`、`/admin` | 公开导航、树形文件夹、书签搜索与整理、导入导出、回收站、链接检查 | NoNo 账号；PostgreSQL |
| **NoDesk** | `/nodesk` | 文章、图片、项目、友链、片段、日程与首页工作台 | 编辑复用 NoNo 管理员登录；文件卷 |
| **NoMoney** | `/nomoney` | 电话卡、订阅、账号、域名（RDAP/TLS 检查）、支出统计、到期提醒 | NoNo 管理员登录；SQLite |
| **NoStar** | `/nostar` | GitHub Stars 同步、分类、搜索、README、Release、AI 分析 | 复用 NoNo 登录；PostgreSQL |
| **Chrome 扩展** | 浏览器弹窗、右键菜单 | 提取当前网页、AI 辅助整理、快速保存书签 | NoNo 专用 API Token |
| **Android 应用** | APK（[apps/android](apps/android/README.md)） | 在手机上使用 NoDesk、NoMoney、NoStar 与书签，系统分享收藏网址 | NoNo 登录 |

NoNo 支持密码、Passkey、设备会话管理、限权 API Token，以及站点和文件夹访问密码。NoNo 与 NoStar 可配置 OpenAI/Claude 兼容服务；调用第三方 AI 时，待分析内容会发送到所配置的服务。

主要使用入口：

- **书签与文件夹**：后台“书签”统一管理，搜索覆盖全部文件夹（服务端 trigram 检索，支持中文子串）；主页优先打开名为 nono 的 NoTab（不区分大小写），找不到时打开第一项。长按“全部”进入整理模式后，轻点可切换 NoTab，拖动可排序。
- **书签健康筛选** 在“文件夹及书签管理”中选择健康状态，可跨文件夹查找失效、超时或未检测的链接，也可叠加标签和关键词。筛选只读取上次检测结果。点击“健康检查”可复查已勾选的书签，未勾选时检查当前结果。清空筛选后返回原文件夹。异常书签可点击“忽略”停止检查，书签会保留在原文件夹。要重新检查，在“已忽略”中点击“恢复”。
- **今日待办** 管理员在 NoDesk 的“今日”面板或 NoNo 后台总览切换到“待处理”，可以直接查看异常书签、最紧急的到期项目和未读版本。异常书签仅包含已启用检查且结果为失效、超时或无效的记录。普通用户在后台只能看到自己账户的书签摘要。
- **到期管理** 在 NoMoney 控制台按逾期、今天、1–7 天或 8–30 天筛选，还可以叠加资产类型、名称或到期日期。打开清单不会自动续费。
- **版本阅读** 在 NoStar 发布页切换“全部”和“未读”。直达未读列表会保留订阅来源、预发布和搜索偏好，打开列表不会自动标记已读。
- **账户设置**：密码、Passkey、API Token、LLM 配置、登录设备；管理员另有“用户与注册”。
- **通知中心**：NoDesk 设置中心 →“通知中心”，集中查看书签、NoStar、日程、NoMoney、备份的通知，并配置邮件、Telegram、Bark、Webhook 推送渠道。NoNo 自身的新通知每 5 分钟汇总推送一次；NoMoney 的电话卡、订阅和域名到期提醒通过 NoNo 立即推送到管理员的渠道。升级后首次启动会自动导入 NoMoney 原有的渠道配置（`NOMONEY_SMTP_*` 仅用于这次导入）。
- **备份与自动备份**：NoDesk 设置中心，支持当前账户的模块备份、本地下载与 WebDAV。
- **外观**：中英文、明暗模式及精简后的布局、字体、背景、场景设置；同域应用共享部分浏览器偏好。

旧的独立用户、LLM、Token 和文件夹管理入口已合并；音乐卡片、剪藏和 Yumi（VPS 管理与状态监控）已退出当前版本，Yumi 的域名管理并入 NoMoney，旧 `/yumi` 地址会重定向到 NoMoney。自助注册页面已移除，管理员开启注册后仍可通过 API 创建普通用户。所有应用统一使用 NoNo 登录：登录一次即可进入 NoMoney、NoStar 和后台；未登录时这些入口会跳转到 `/login`，退出 NoNo 即全部退出。NoMoney 只对 NoNo 管理员开放；NoStar 登录 NoNo 后再连接 GitHub。NoNo 导航页和 NoDesk 工作台仍可公开访问。

## 快速开始

完整体验推荐 Docker Compose。需要 Docker Engine、Compose v2、Git；镜像内使用 Node.js 24 和 PostgreSQL 18。

```bash
git clone https://github.com/noaul/nono.git
cd nono
cp .env.example .env
```

编辑 `.env`，替换全部 `replace-with-*` 示例值。使用独立随机密钥；可用 `openssl rand -hex 32` 每次生成一份。关键配置如下：

| 配置 | 用途 |
| --- | --- |
| `POSTGRES_PASSWORD` | PostgreSQL 密码；建议十六进制，避免连接 URL 转义问题 |
| `SESSION_SECRET` | NoNo 会话密钥，至少 32 个字符 |
| `BOOTSTRAP_TOKEN` | 首次创建管理员所需的独立令牌 |
| `ENCRYPTION_KEY` | NoNo 敏感配置加密密钥，64 位十六进制 |
| `NOMONEY_INTERNAL_TOKEN` | 产品间受保护接口的独立令牌 |
| `NOMONEY_ENCRYPTION_KEY` | NoMoney 加密密钥，64 位十六进制；建议与 `ENCRYPTION_KEY` 分别生成 |
| `NONO_PUBLIC_URL` | 浏览器访问 NoNo 的实际地址 |
| `NODESK_PUBLIC_URL` | 同域 NoDesk 地址，通常为 `https://example.com/nodesk` |
| `PORT` | Compose 端口绑定，默认 `127.0.0.1:3000` |

仅在本机 HTTP 试用时，使用 `NONO_PUBLIC_URL=http://localhost:3000`、`NODESK_PUBLIC_URL=http://localhost:3000/nodesk`。生产环境请使用 HTTPS。

从旧版本升级时，将部署环境中的 `BLOG_PUBLIC_URL`、`BLOG_NAVIGATION_URL` 分别改为 `NODESK_PUBLIC_URL`、`NODESK_NAVIGATION_URL`，保留原来的值。镜像内路径为 `/app/nodesk`，源码为 `apps/nodesk`；文章、写作和 RSS 已移除，旧 `/blog` 地址返回 404。已有友链内容会自动复制到新路径，历史文章数据仍保留在原数据卷中。

```bash
docker compose up -d --build
docker compose ps
curl --fail http://127.0.0.1:3000/readyz
```

打开 `http://localhost:3000/setup`，填写 `BOOTSTRAP_TOKEN` 并创建第一个管理员。之后可添加书签、配置站点、设置 AI，以及为扩展创建独立 Token。NoMoney 无需单独初始化账号，管理员登录后即可直接使用。

注册默认关闭。运行时注册开关以数据库中的配置为准，在“账户设置 → 用户与注册”修改；修改 `.env` 不会覆盖已保存的配置。`ALLOW_REGISTRATION` 仅参与直接运行服务时的初始配置，当前 Compose 不传入此变量。

停止使用 `docker compose down`。**不要在普通升级中使用 `down -v`，它会删除数据卷。**

## 架构与数据

一个应用容器运行网关、NoNo API、NoDesk 和 NoMoney；NoStar 静态资源及 API 由 NoNo 提供。网关按路径转发，同域入口无需分别暴露内部服务端口。PostgreSQL 使用独立容器。

| 数据卷 | 内容 |
| --- | --- |
| `nono_pg18_data` | NoNo、NoStar、用户、会话、Passkey、审计与系统配置（PostgreSQL 18） |
| `nodesk_content` | NoDesk 内容、图片与站点配置 |
| `nomoney_data` | NoMoney SQLite 数据库 |
| `yumi_data` | 旧版 Yumi SQLite 数据库，仅作为域名一次性合并进 NoMoney 的数据来源保留 |
| `nono_backups` | 整站备份、清单及部署安全快照 |

NoMoney 使用 `sql.js` 持久化 SQLite 文件，同一个数据卷不能运行多个写入实例。本项目的默认部署不提供多节点高可用。

加密密钥必须随数据长期保存：更换密钥会导致已有密文无法读取。更换会话密钥会使既有登录失效；修改 `.env` 中的数据库密码不会修改已有 PostgreSQL 卷内的角色密码。

## 生产部署与升级

将仓库放在 `/opt/nono` 等受控目录，保留服务器本地 `.env`。应用和数据库绑定回环地址，由反向代理提供公网 HTTPS。确保公网 URL 与实际域名一致；Passkey 还依赖正确的 `WEBAUTHN_RP_ID` 和 `WEBAUTHN_ORIGIN`。

首次部署可使用上面的 Compose 命令。后续升级推荐使用带备份和验收的脚本；宿主机需安装 Node.js 22+ 及 `flock`。以下例子对应 `.env` 中的 `PORT=127.0.0.1:8188`：

```bash
cd /opt/nono
flock -n /var/lock/nono-deploy.lock node scripts/deploy-compose.mjs \
  --dir /opt/nono --base-url http://127.0.0.1:8188
```

脚本默认从 `origin/main` 快进拉取；部署已经核验的本地提交时使用 `--skip-pull`。镜像按 Git 提交标记，部署前应确认源码已提交且工作树干净。

升级依次构建镜像、检查数据库迁移、停止应用写入、创建并验证完整安全快照、在隔离端口验收、在维护状态下切回正式端口，最后开放访问。构建期间旧版本继续服务，切换期间可能短暂连接失败或返回 503。破坏性迁移会被阻止，需先审核 SQL 和恢复方案。PostgreSQL 大版本变化时脚本拒绝部署；从 16 升级到 18 请按 [PostgreSQL 18 升级手册](docs/deployment/postgres-18-upgrade.md) 执行 `npm run deploy:postgres-18`。

验收当前部署：

```bash
node scripts/accept-deployment.mjs --base-url http://127.0.0.1:8188
docker compose ps
```

`/healthz` 是存活检查；`/readyz` 还检查数据库、NoDesk 内容及 NoMoney。仅收到首页 200 不能替代完整验收。

部署脚本在开放访问前失败时会尝试恢复；开放后不能任意回退数据，以免丢失新写入。需要回到旧版本时，使用部署记录中的不可变镜像：

```bash
flock -n /var/lock/nono-deploy.lock npm run deploy:rollback -- \
  --dir /opt/nono --base-url http://127.0.0.1:8188 \
  --image nono-app:<git-commit>
```

`deploy:rollback` 只切换镜像，不会还原数据库或数据卷，不能单独回退不兼容的数据库迁移。部署、恢复和仅镜像回滚必须使用同一 `flock -n /var/lock/nono-deploy.lock` 锁串行执行；锁被占用时会立即失败。详细步骤见 [Compose 部署与恢复手册](docs/deployment/compose-verified-deploy.md)。

## 备份与恢复

区分两种备份：

- **账户模块备份**：NoDesk 设置中心操作，可选 NoNo、NoDesk、NoMoney、NoStar，支持本地文件、WebDAV 和定时计划。任务在后台执行，网络断开后应先查看原任务状态。
- **整站灾难恢复备份**：服务器侧操作，覆盖 PostgreSQL 和全部应用数据卷，包括账号与会话。

```bash
npm run backup:create
npm run backup:list
npm run backup:verify -- --id BACKUP_ID
npm run backup:drill -- --id BACKUP_ID
```

演练使用临时数据库和目录。真正恢复会覆盖生产数据，需要明确的备份 ID，并与部署共用操作锁：

```bash
flock -n /var/lock/nono-deploy.lock npm run backup:restore -- \
  --dir /opt/nono --base-url http://127.0.0.1:8188 \
  --id BACKUP_ID --confirm BACKUP_ID
```

整站归档本身没有额外加密，不包含 `.env`、证书和反向代理配置。请单独保存密钥，并将备份加密复制到异机。部署安全快照存放在备份卷的 `deployment-safety` 子目录，与常规保留策略分开。

完整说明见 [备份与恢复手册](docs/deployment/full-backup-restore.md)。历史数据迁移见 [NoMoney 迁移](docs/deployment/nomoney-production-migration.md) 和 [Yumi 合并回 NoMoney](docs/deployment/yumi-merge-back.md)。

## 本地开发与测试

需要 Node.js 24.15+、npm、NoDesk 使用的 pnpm（版本见 `apps/nodesk/package.json`），以及 PostgreSQL。根目录 npm workspaces 只包含 `packages/*`；三个 `apps/*` 项目分别保留锁文件。

```bash
npm run install:all
npm run prisma:generate
```

`install:all` 严格按四套锁文件安装：根 npm、NoDesk pnpm、NoMoney npm、NoStar npm。不要用其他包管理器重写这些锁文件。

仅开发 NoNo 可先运行 `npm ci`。为本地数据库填写 `.env` 的 `DATABASE_URL`，保持它与 `POSTGRES_PASSWORD` 一致，然后：

```bash
docker compose up -d postgres
node --env-file=.env node_modules/prisma/build/index.js migrate dev --config packages/server/prisma.config.ts
PORT=3000 node --env-file=.env --import tsx packages/server/src/server.ts
```

另开终端运行 `npm run dev:web`，访问 `http://localhost:5173`。Vite 默认代理 API 到 `127.0.0.1:3000`。注意 Compose 的 `PORT` 含绑定地址，直接运行 Node 服务时应覆盖为纯数字。涉及 NoDesk、NoMoney 的集成功能推荐用 Compose 验证。

| 命令 | 用途 |
| --- | --- |
| `npm test` | NoNo API、Web、扩展测试 |
| `npm run test:nodesk` | NoDesk 测试 |
| `npm run test:nomoney` | NoMoney 前后端测试 |
| `npm run test:nostar` | NoStar 测试 |
| `npm run test:gateway` | 网关、部署、备份与恢复契约测试 |
| `npm run build:all` | 全部产品构建 |
| `npm run test:e2e` | Playwright 桌面与移动端测试 |
| `npm run audit:all` | 各依赖树漏洞审计 |
| `npm run verify:all` | 测试、类型检查、构建、E2E、审计与扩展打包 |

首次运行浏览器测试前执行 `npm run test:e2e:install`。E2E 中的模拟 API 测试不能替代真实数据库集成测试或部署验收。

## Chrome 扩展

```bash
npm run build -w packages/extension
npm run package:extension
```

在 `chrome://extensions/` 开启开发者模式，加载 `packages/extension/dist`。在 NoNo 账户设置创建专用 Token，再在扩展填写服务地址和 Token；公网地址必须使用 HTTPS。

扩展仅在主动操作时读取当前页，按配置的精确 Origin 申请服务访问权限。建议每台设备使用独立、可过期的 Token，所需权限为 `bookmarks:read`、`bookmarks:write`、`ai:analyze`。

更多信息见 [扩展说明](packages/extension/README.md) 与 [商店发布说明](packages/extension/CHROME_WEB_STORE.md)。

## 安全与运行边界

- 浏览器会话使用 HttpOnly Cookie，从登录起最长有效 30 天。服务端检查权限、资源归属与跨站写入来源。Session 和 API Token 仅保存哈希。
- 出站请求默认限制私网地址，并验证重定向目标；跨域跳转不会继续发送请求正文中的敏感数据。使用重定向的 AI/WebDAV 服务时，优先填写最终地址。
- `PRIVATE_OUTBOUND_HOSTS` 会放宽指定主机的访问限制，只添加自己控制且确实需要的主机。
- 代理头默认不受信任。启用 `GATEWAY_TRUST_FORWARDED_HEADERS` 时，同时配置可信代理地址，避免客户端伪造来源。
- 保护 `.env`、Docker socket、备份和日志；不要向公网暴露 PostgreSQL 或未加密的管理入口。
- 应用升级不能替代密钥管理、依赖审计和异机恢复演练。不要把凭据、数据库副本或真实用户数据提交到仓库。

网关相关变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `GATEWAY_TRUST_FORWARDED_HEADERS` | `false` | 是否信任网关入口收到的转发头 |
| `GATEWAY_TRUSTED_PROXY_ADDRESSES` | 空 | 启用转发头信任时允许的代理 IP/CIDR，逗号分隔 |
| `GATEWAY_UPSTREAM_TIMEOUT_MS` | `30000` | 网关等待内部应用响应的最长毫秒数；超时返回 `504` |

## 常见问题

| 现象 | 检查项 |
| --- | --- |
| Compose 提示变量缺失 | `.env` 是否存在，全部占位值是否替换，首次初始化令牌是否配置 |
| 打开 NoMoney 显示“暂时无法验证登录” | 检查 NoNo 服务是否就绪，以及 `NOMONEY_INTERNAL_TOKEN` 是否已配置 |
| Passkey 无法使用 | HTTPS、访问域名、RP ID、Origin 是否匹配 |
| AI 分析回退到基础结果 | 配置加载状态、连接测试、密钥和模型、最终服务 URL、私网白名单 |
| 升级后数据库无法连接 | 环境密码与已有数据库角色密码是否一致 |
| `/readyz` 返回 503 | `docker compose ps` 与 `docker compose logs --tail=100 app postgres` |
| 设置入口找不到 | 账户能力已集中到“账户设置”，备份入口位于 NoDesk 设置中心 |

## 仓库与文档

```text
packages/server    NoNo/NoStar API、Prisma、认证、备份、后台任务
packages/web       NoNo Vue 前端
packages/extension Chrome 扩展
apps/android       Android 应用（Kotlin + WebView）
apps/nodesk        NoDesk Next.js 工作台
apps/nomoney       NoMoney Express + React
apps/nostar        NoStar React 前端
docker             网关与容器入口
scripts            部署、验收、备份、恢复与迁移
tests              E2E、集成与部署契约测试
docs               部署手册、设计约定与质量基线
```

- [共享 UI 契约](docs/design/ui-contract.md) · [外观设置](docs/design/appearance-settings.md)
- [审计日志](docs/deployment/audit-logs.md) · [质量基线](docs/quality/ui-performance-baseline.md)
- [NoMoney](apps/nomoney/README.md) · [NoStar](apps/nostar/README.md)

## 许可与社区

NoStar 基于 [AmintaCCCP/GithubStarsManager](https://github.com/AmintaCCCP/GithubStarsManager) 集成与演进，保留其 [MIT 许可](apps/nostar/LICENSE)。其他第三方信息见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。仓库目前没有根级 LICENSE，不能据此推定整个项目已授权自由复制、修改或分发。

[GitHub](https://github.com/noaul/nono) · [问题反馈](https://github.com/noaul/nono/issues) · [隐私政策](https://noaul.com/privacy) · [LINUX DO](https://linux.do/)
