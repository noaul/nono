# NoNo

[简体中文](README.md) · [English](README_EN.md)

<p align="center"><img src="design/icons/nono-duo-512.png" width="96" height="96" alt="NoNo"></p>

NoNo 是可以自托管的多用户书签导航和 NoDesk 工作台。站长在 `/admin` 管理平台，所有用户在 `/dashboard` 管理自己的书签。

| 入口 | 用途 |
| --- | --- |
| `/`、`/nodesk` | 站长指定的首页和 NoDesk |
| `/work`、`/2` | 站长的其他空间可直接使用短名或编号，原有带用户名的链接仍可访问。遇到已有用户名、旧地址或系统路径时，保留原地址。 |
| `/alice` | 用户 alice 的当前默认空间 |
| `/alice/1`、`/alice/2`、`/alice/work` | 原始空间、自动编号的新空间和自定义短名空间 |
| `/dashboard/spaces` | 创建、切换、重命名、设为默认、设置可见性和归档 |
| `/dashboard/account#splash` | 集中设置各空间开屏和访问密码 |
| `/dashboard/account#mcp` | 复制 MCP 地址、签发设备 Token 和撤销 OAuth 授权 |
| `/dashboard/account#extension` | 管理插件 API Token 和模型连接 |
| `/admin` | 用户、用户组、属性、权限、会员方案、注册、登录和审计 |
| `/mcp` | 远程书签 MCP，支持读取、收藏和整理 |

新账户的默认空间和每个新增空间都为空白私密空间。公开空间仅展示路径上所有目录都设为公开的书签。已有主页保留原展示规则。普通用户与 VIP 是会员方案，管理员是独立角色。授予 VIP 不会授予平台管理权限。

参阅 [连接 ChatGPT、Gemini、扩展和 Android](docs/deployment/bookmark-mcp.md) · [Cloudflare 接入](docs/deployment/cloudflare-tunnel.md) · [Cloudflare 验证计划](docs/superpowers/plans/2026-12-24-cloudflare-validation.md)。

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

打开 `http://localhost:3000/setup`，填写 `BOOTSTRAP_TOKEN` 并创建第一个管理员。之后可添加书签、配置站点、设置 AI，以及为扩展创建独立 Token。

注册默认关闭。站长可在 `/admin/registration` 开放注册，在 `/admin/login` 设置登录方式。

停止使用 `docker compose down`。**不要在普通升级中使用 `down -v`，它会删除数据卷。**

## 架构与数据

应用容器运行网关、NoNo API 和 NoDesk。PostgreSQL 使用独立容器。

| 数据卷 | 内容 |
| --- | --- |
| `nono_pg18_data` | NoNo、用户、会话、Passkey、审计与系统配置（PostgreSQL 18） |
| `nodesk_content` | NoDesk 内容、图片与站点配置 |
| `nono_backups` | 整站备份、清单及部署安全快照 |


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

`/healthz` 是存活检查；`/readyz` 还检查数据库、NoDesk 内容。仅收到首页 200 不能替代完整验收。

部署脚本在开放访问前失败时会尝试恢复；开放后不能任意回退数据，以免丢失新写入。需要回到旧版本时，使用部署记录中的不可变镜像：

```bash
flock -n /var/lock/nono-deploy.lock npm run deploy:rollback -- \
  --dir /opt/nono --base-url http://127.0.0.1:8188 \
  --image nono-app:<git-commit>
```

`deploy:rollback` 只切换镜像，不会还原数据库或数据卷，不能单独回退不兼容的数据库迁移。部署、恢复和仅镜像回滚必须使用同一 `flock -n /var/lock/nono-deploy.lock` 锁串行执行；锁被占用时会立即失败。详细步骤见 [Compose 部署与恢复手册](docs/deployment/compose-verified-deploy.md)。

## 使用 Cloudflare

NoNo 同时支持 Docker 自托管与 Cloudflare Workers。Cloudflare Workers 版适合个人或小规模使用，部署代码位于 `apps/nono-worker`。当前仓库不保留任何已部署的 Cloudflare 账号、域名或资源。

| 方案 | 入口与说明 |
| --- | --- |
| Docker + Cloudflare 代理 / Tunnel（完整保留） | 保留 PostgreSQL 18 与本地持久卷，按[接入手册](docs/deployment/cloudflare-tunnel.md)配置代理或 Tunnel，并用 `node scripts/accept-deployment.mjs --base-url https://example.com` 验收。 |
| Cloudflare 全栈无服务器（Workers + D1 + R2 + OpenNext） | 保留主站核心功能、NoDesk R2 持久化、用户级 JSON 备份恢复、OAuth/MCP 和 Cron 清理任务。邮件与失效链接巡检明确禁用。详见[无服务器部署与迁移手册](docs/deployment/cloudflare-serverless.md)与 [Worker 说明](apps/nono-worker/README.md)。 |

Cloudflare 版会在服务端和前端同时隐藏并拒绝不受支持的能力。即使数据库中迁移了 VPS 的旧配置，邮箱验证、SMTP、失效链接巡检、健康筛选、失效链接修复和失效链接周报也不会被启用。邮箱字段仍用于账户身份和登录。

| 能力 | Cloudflare Workers | Docker + VPS |
| --- | --- | --- |
| 主站、书签、空间、分享、回收站 | 支持 | 支持 |
| 中文搜索、OAuth、MCP 12 个工具、Passkey | 支持 | 支持 |
| NoDesk | OpenNext Worker + R2 | Next.js + 持久卷 |
| 数据库 | D1 SQLite | PostgreSQL 18 |
| 备份中心 | R2 / WebDAV / JSON 快照，NoNo 恢复按用户执行 | PostgreSQL 备份、校验、演练和整库恢复 |
| 邮件和 SMTP | 禁用 | 支持 |
| 失效链接巡检和相关通知 | 禁用 | 支持 |
| 定时任务 | 清理、备份、书签导出和普通通知 | 完整调度器 |

## 备份与恢复

区分两种备份：

- NoDesk 设置中心支持 NoNo 和 NoDesk 的本地与 WebDAV 模块备份。整站归档 v1–v3 只能列出，请使用匹配的历史镜像恢复。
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

[完整备份与恢复手册](docs/deployment/full-backup-restore.md)

## 本地开发与测试

需要 Node.js 24.15+、npm、NoDesk 使用的 pnpm（版本见 `apps/nodesk/package.json`），以及 PostgreSQL。根目录 npm workspaces 只包含 `packages/*`。

```bash
npm run install:all
npm run prisma:generate
```

`install:all` 安装主项目和 NoDesk。可选的 Workers 原型有独立的 npm 锁文件，需按[原型说明](apps/nono-worker/README.md)单独安装、测试和审计。

仅开发 NoNo 可先运行 `npm ci`。为本地数据库填写 `.env` 的 `DATABASE_URL`，保持它与 `POSTGRES_PASSWORD` 一致，然后：

```bash
docker compose up -d postgres
node --env-file=.env node_modules/prisma/build/index.js migrate dev --config packages/server/prisma.config.ts
PORT=3000 node --env-file=.env --import tsx packages/server/src/server.ts
```

另开终端运行 `npm run dev:web`，访问 `http://localhost:5173`。Vite 默认代理 API 到 `127.0.0.1:3000`。注意 Compose 的 `PORT` 含绑定地址，直接运行 Node 服务时应覆盖为纯数字。涉及 NoDesk 的集成功能推荐用 Compose 验证。

| 命令 | 用途 |
| --- | --- |
| `npm test` | NoNo API、Web、扩展测试 |
| `npm run test:nodesk` | NoDesk 测试 |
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
| Passkey 无法使用 | HTTPS、访问域名、RP ID、Origin 是否匹配 |
| AI 分析回退到基础结果 | 配置加载状态、连接测试、密钥和模型、最终服务 URL、私网白名单 |
| 升级后数据库无法连接 | 环境密码与已有数据库角色密码是否一致 |
| `/readyz` 返回 503 | `docker compose ps` 与 `docker compose logs --tail=100 app postgres` |
| 设置入口找不到 | 账户能力已集中到“账户设置”，备份入口位于 NoDesk 设置中心 |

## 仓库与文档

```text
packages/server    NoNo API、Prisma、认证、备份、后台任务
packages/web       NoNo Vue 前端
packages/extension Chrome 扩展
apps/android       Android 应用（Kotlin + WebView）
apps/nodesk        NoDesk Next.js 工作台
apps/nono-worker   Cloudflare Workers + D1 书签 API 原型
docker             网关与容器入口
scripts            部署、验收、备份、恢复与迁移
tests              E2E、集成与部署契约测试
docs               部署手册、设计约定与质量基线
```

- [共享 UI 契约](docs/design/ui-contract.md) · [外观设置](docs/design/appearance-settings.md)
- [审计日志](docs/deployment/audit-logs.md) · [质量基线](docs/quality/ui-performance-baseline.md)

## 许可与社区

第三方信息见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。仓库目前没有根级 LICENSE，请分别确认各部分的许可。


[GitHub](https://github.com/noaul/nono) · [问题反馈](https://github.com/noaul/nono/issues) · [隐私政策](https://noaul.com/privacy) · [LINUX DO](https://linux.do/)
