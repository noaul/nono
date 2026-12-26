# NoNo 拆分与升级 · 上线记录与原始计划

## 2026-12-23 上线记录

实际部署以本节为准。下文保留原始设计和验收清单，便于核对计划变更。五个 Neon 和 Sol 高思考模式的任务均已结束。

| 服务 | 当前部署 | 验收和备份 |
| --- | --- | --- |
| [NoNo](https://noaul.com) 与 [NoDesk](https://noaul.com/nodesk) | nc48，应用提交 `a256ea0f`，Cloudflare 代理，Docker 和 PostgreSQL 18 | 保留 1 名站长、62 个文件夹和 384 条书签。旧版快照 `20261223T034325Z` 和新版 v4 快照 `20261223T034428Z` 均完成验证和恢复演练。沿用每周自动备份。 |
| [NoMoney](https://money.noaul.com) | 1o，独立[私有仓库](https://github.com/noaul/nomoney) `547bdf7` | 7 张表对账通过，定时任务已启用。首次访问需用独立初始化令牌创建管理员。 |
| [GithubStarsManager](https://stars.noaul.com) | 1o，上游 v0.9.4 | 重启后按 GitHub ID 重新对账，633 个仓库和 613 条 AI 摘要一致。入口用户为 `admin`。需重新配置 GitHub 和 AI 授权。 |

两个独立站由 1o 的 Certbot 续期。每日 04:17 按服务器本地时间运行 `/usr/local/sbin/nono-independent-snapshots`，分别写入对应服务 `backups/daily`，保留最近 14 份。首份 SQLite 快照完整性检查和 SHA-256 校验通过。每日快照在原机，密钥需单独保护。k22 未传业务数据库，SSH 在握手阶段超时，恢复访问后应核查并清除此次暂存的 NoMoney 配置和加密密钥副本。

平台已开放注册。原站长通过 [平台后台](https://noaul.com/admin) 管理账号和权限，在 [个人空间](https://noaul.com/dashboard/spaces) 管理自己的书签空间。新空间默认空白且私密。根首页和个人默认空间可分别设置。邀请、邮箱验证及 Turnstile 尚未接入。

[远程 MCP](../../deployment/bookmark-mcp.md) 已部署。隔离环境通过真实 HTTP 授权、收藏、空间隔离和撤销测试。公网通过 20 项检查。Chrome 扩展补丁 `87d57b27` 只涉及客户端和文档，55 项测试通过。ChatGPT 和 Gemini 真账号、小米真机尚未验收。Google 回调及应用凭据待配置。Cloudflare Workers 与 D1 仅做本地原型验证。NoNo 公共仓库未推送本轮变更。

## 原始计划（实施前）

**阶段**　2026-12-23 方案评审。已只读核对代码、nc48 运行状态、1o 与 k22 的 Docker 和资源情况、源库统计和上游发布说明。本轮只更新文档，未创建仓库、推送代码、备份或改动线上服务。

**目标**　NoNo 主项目只保留导航主页、书签、NoDesk 和必需的账号、管理及配套客户端能力。NoMoney 拆成独立 GitHub 项目。GitHub Stars 使用上游原版。NoNo 留在 nc48，NoMoney 部署到 k22，GithubStarsManager 部署到 1o。三个服务独立升级、独立备份。NoNo 后续开放注册，每个账户可创建多个隔离的书签空间，通过 MCP、扩展和手机操作。

**依据**　本次对话、用户提供的 21 项工具参考图、[现有产品说明](../../../PRODUCT.md) 和实际部署。下表中两个新域名、端口、仓库可见性、默认隐私和接入次序均为建议，实施前按可用性核实。

| 服务 | 地址 | 主机和运行方式 | 数据与身份 |
| --- | --- | --- | --- |
| NoNo + NoDesk | `noaul.com`、`noaul.com/nodesk` | `nc48` 现有 `/opt/nono`，回环 8188 | PostgreSQL 18 和 NoDesk 内容卷，继续使用 NoNo 登录 |
| NoMoney | `money.noaul.com` | `k22` 拟用 `/opt/nomoney`，回环 18096 | 专属 SQLite 卷、密钥、单管理员登录及独立提醒 |
| GithubStarsManager | `stars.noaul.com` | `1o` 拟用 `/opt/github-stars-manager`，回环 18097 | 上游全栈容器，独立数据卷、API 密钥和访问保护 |

**顺序**　先备份与恢复演练，再并行准备两个独立服务。两个服务分别验收后安排短暂停写和最终同步，随后切换精简版 NoNo。拆分稳定后单独发布多用户和空间，再发布 MCP。Cloudflare Tunnel 可配合域名上线，原生 Workers 版独立验证。任一试迁移不达标时旧服务继续工作。

## 执行总览

| 里程碑 | 可交付结果 | 通过条件 |
| --- | --- | --- |
| M1 三机拆分 | NoMoney 独立仓库与 k22 实例，1o 上游 Stars，nc48 精简版 | 隔离恢复演练通过，数据可核对，三个站点能独立重启、升级和恢复 |
| M2 双后台与多空间 | 平台控制台、个人工作台、角色和会员、用户组、属性权限、注册登录及空间隔离 | 五种账户状态、两个账号各两个空间、越权和旧链接测试通过后才开放注册 |
| M3 书签 MCP 与各端 | 12 个工具、OAuth、网页、扩展与小米分享 | 已授权空间可用，越权拒绝，撤销即时生效，按真实客户端记录支持范围 |
| M4 Cloudflare | 可先独立接入 Tunnel，再验证免自管服务器的书签版 | 对照 Docker 验证权限、中文搜索、成本、数据导出与恢复后决定是否发布 |

## 五个子代理的分工与派发

按用户指定固定 **5 个子代理**，其中 2 个 Neon、3 个 Sol，主代理不计入。本文只设计分工。执行时将独立项目及有交叉的变更放在独立分支或工作区。每批最多并行 3 项，跨阶段复用同一分工。主代理负责统一数据契约、汇总、合并、最终复核与生产操作，不增加第六个评审子代理。

| 编号 | 模型 | 工作范围 | 主要交付与复核责任 |
| --- | --- | --- | --- |
| ① | Sol · `gpt-6.2-sol` | NoMoney 拆分，独立仓库代码、身份、通知、备份及 k22 Compose | 可独立启动的仓库、SQLite 迁移与对账脚本、回退步骤。复核 ② 的持久卷和恢复说明 |
| ② | Neon · `gemini-4-neon` | 上游 GithubStarsManager、1o 部署清单、数据映射与迁移演练 | 官方镜像版本、迁移差异报告、摘要与标签校验。复核 ① 的敏感配置与迁移遗漏。M4 负责 Cloudflare 可行性与成本验证 |
| ③ | Sol · `gpt-6.2-sol` | nc48 的 NoNo 精简、网关、构建、CI、备份和旧路由，M3 负责 MCP 服务、OAuth、工具测试 | 精简版候选镜像与验收脚本、12 个工具、授权撤销和跨空间防护测试。M4 负责 Workers 接口适配 |
| ④ | Sol · `gpt-6.2-sol` | NoNo 账户与空间数据模型、服务端权限、用户组、属性、注册登录、配额与审计 | 唯一维护 Prisma 迁移和共享数据访问层，交付接口定义、旧数据迁移、权限矩阵测试。复核 ③ 的 MCP 授权 |
| ⑤ | Neon · `gemini-4-neon` | 平台与个人后台、用户授权界面、空间切换、Chrome 扩展和 Android 分享 | 两套后台、权限预览、空白空间、移动端交互和端到端测试。复核 ④ 的用户可见权限与接口行为 |

**派发次序**

1. 主代理先冻结拆分前的数据清单、备份格式、旧路由和回退条件。第一批并行派发 ①②③。③ 在隔离分支精简 NoNo，保留旧版导出能力直到两个新服务迁移完毕。①② 交叉检查产物后由主代理执行正式切换。
2. 第二批派发 ④⑤。先约定接口、错误码、角色权限和空间标识。④ 负责数据层和权限，⑤ 依据样例数据搭建界面，之后联调。③ 在只读评审中验证旧路由和权限边界，避免改写共享文件。
3. 第三批由 ③ 负责 MCP，⑤ 负责扩展、手机与授权页，④ 负责接入授权策略及数据库变更。三方用同一空间测试数据验证查重、重试、拒绝越权与撤销。
4. 第四批由 ②③ 验证 Cloudflare，④ 复用权限与隔离测试。主代理汇总资源占用、费用、部署限制、上线收益和回退成本。原生版未达到同等隔离标准时继续使用 Docker。
5. 每次回交包含变更清单、提交标识、测试命令及结果、数据差异、已知风险和回退步骤。代理只使用脱敏样例或隔离副本。生产密钥、外部推送、DNS、数据库写入和流量切换统一由主代理处理。未通过验收的服务不替换旧服务。

## 0.1　nc48 基线与迁移准备

| 只读盘点 | 2026-12-23 观察值 | 切换时的核对口径 |
| --- | --- | --- |
| NoNo | 1 个用户、1 个站点、62 个目录、384 条书签 | 按 ID、归属、层级、URL、标签、密码和分享范围复核，确认主页与 NoDesk 正常 |
| NoMoney | 17 张电话卡、7 项订阅、9 个域名、9 条关联账号、4 条支出、61 条提醒日志 | 逐表核对主键、金额和币种、到期日、续费记录、提醒去重、加密字段可读性 |
| NoStar | 1 个 GitHub 账号、633 条仓库记录，其中 613 条 AI 摘要，分类表与 Release 表各 0 条 | 用 GitHub 仓库 ID 对账，核对摘要、标签、星标日期和自定义字段。正式切换以停写后清单为准 |

- [ ] 检查 `/opt/nono` 当前提交和运行镜像。盘点时镜像为 `nono-app:3e6aa5b18a97`。记录环境变量名、卷、网络、代理规则、定时任务和当前健康状态，不在文档、Git 或日志中保存密钥。核实 DNS 控制权、子域证书、端口空闲、磁盘、内存和容器资源上限。nc48 维持现有 OpenResty。1o 与 k22 均已安装 Docker 和 Compose，80、443 已有监听，拟用回环端口在盘点时未见占用。分别接入各自主机现有反向代理，DNS 指向对应主机。1o 总内存约 963 MiB、k22 约 1.6 GiB，优先拉取预构建镜像，实测同步、导入和定时任务峰值后再切流量。
- [ ] 先用现有完整版本制作可恢复快照，覆盖 PostgreSQL、NoDesk、NoMoney、旧 Yumi 卷、备份清单和独立保管的密钥。在不同卷、隔离端口恢复演练，禁用外发通知、自动续费和外部同步。保留原镜像及配置，确认加密备份可解密。执行时遵循 [部署恢复手册](../../deployment/compose-verified-deploy.md) 的锁与维护流程。
- [ ] 新服务使用各自的 Compose 项目、回环端口、持久卷、日志轮转、健康检查、备份任务与仅主机可读的环境文件。Cookie 限各自主机，禁止共享父域会话。反向代理不缓存登录、授权、API 或私有响应。未配置 DNS 或访问控制前，保留内网预验收状态。
- [ ] 跨机迁移只通过加密通道传输各产品自己的数据副本，传输前后核对校验和。NoMoney 副本从 nc48 到 k22，Stars 导出从 nc48 到 1o。密钥单独配置，不复制原站整份环境文件或全量数据库。

## 0.2　NoMoney 独立 GitHub 仓库和 k22 部署

- [ ] 以 `apps/nomoney` 的受版本控制文件建立独立仓库，建议 `noaul/nomoney`，默认私有。先确认目标归属与是否已有仓库。排除数据库、环境文件、密钥、依赖、构建物及无关历史，保留来源、许可证与必要声明。检查历史和待推送差异，使用被授权的 GitHub 身份推送 main，核对远端 SHA。当前环境尚未确认可写权限，未推送。
- [ ] 现有 README 描述与运行代码不一致。对照统一登录前的实现，恢复独立的首次初始化、管理员登录、退出、改密、会话失效及限流。重点修改独立项目的 `backend/src/{auth,app,index,db,types}.ts` 和 `frontend/src/{App,Layout,SettingsPage}.tsx`。旧数据库启动逻辑会删除本地账户表，必须先替换此逻辑。初始化需要一次性引导凭证，禁止首位公网访客接管。沿用单管理员模式。
- [ ] 前端、API、下载、刷新和退出从域名根路径工作，移除跨产品菜单、NoNo 会话校验、内部备份接口和 NoDesk 通知依赖。为 `backend/src/notifier.ts`、提醒任务及设置页提供独立渠道配置与失败重试。保留到期、汇率、自动续费、证书检查、导入导出、加密备份和恢复。添加独立 Dockerfile、Compose、示例配置、构建测试及恢复说明。
- [ ] 在干净克隆中执行 `npm ci`、`npm test`、`npm run lint`、`npm run build` 和 Compose 启动。验证匿名拒绝、初始化互斥、改密撤销、重启仍可登录、跨站写入被拒、资产增删改查、导出、备份恢复和 `/api/readyz`。使用模拟通知接收端测试，不向实际联系人发消息。
- [ ] 将现有 `nono_nomoney_data` 的一致性副本迁入新卷，在隔离实例沿用原 NoMoney 专用加密密钥验证旧数据。保留旧库和旧密钥，不复用 NoNo 会话或全局密钥。禁止两个实例同时写同一 SQLite 文件。试运行禁用计划任务，最终切换时先停旧任务，更新最终副本并复核表和金额，再启用新任务。用重启及重复执行测试确认不会重复记账或提醒。

## 0.3　GitHub Stars 在 1o 使用原上游部署

- [ ] 上游已由仓库说明确认是 [AmintaCCCP/GithubStarsManager](https://github.com/AmintaCCCP/GithubStarsManager)。盘点时最新正式版为 [v0.9.4](https://github.com/AmintaCCCP/GithubStarsManager/releases/tag/v0.9.4)。采用 [官方全栈 Compose](https://github.com/AmintaCCCP/GithubStarsManager/blob/v0.9.4/docker-compose.fullstack.yml) 和 `ghcr.io/amintacccp/github-stars-manager-fullstack:v0.9.4`。上线前验证镜像可拉取并记录摘要。仅覆盖部署参数，保持上游代码原样，不继续维护 NoStar 分支。
- [ ] 独立挂载 `/app/data`，配置随机 API_SECRET 与上游格式的 ENCRYPTION_KEY，备份数据和密钥。入口增加身份保护，确认未授权请求无法读取私有数据，禁用未要求的公网 MCP 和代理入口。与 NoNo 书签 MCP 分开。验证上游前端连接持久化后端，清空测试浏览器缓存后仍可读取数据。
- [ ] 在旧代码仍可用时通过 `packages/server/src/routes/nostar/sync-service.ts` 导出，另存数据库快照。只转换允许迁移的字段，先试导入少量样本，再使用上游支持的 JSON 或 API 全量导入。GitHub 授权、AI 密钥和 WebDAV 凭证按需重新配置，不把 NoNo 密文直接当上游密钥。禁止向 GitHub 反向写入 Star 或 Lists。
- [ ] 在首次联网同步前按 GitHub ID 比对 633 条记录和 613 条摘要，比较摘要内容和标签。若上游不支持某字段，先保留完整可读导出并列出差异，未解决前保留旧数据访问。校验后再做只读同步、搜索、重启和备份恢复测试。区分上游实际星标变化与迁移缺失，单纯重新拉取 GitHub 不能恢复已有 AI 摘要。

## 0.4　精简 NoNo 并切换

- [ ] 先编写退役路由和部署测试。在独立分支移除 `apps/nomoney`、`apps/nostar`、服务端相关路由、内部身份和通知中继、到期及版本统计、定时任务、Web 和 Android 入口、深链、NoDesk 今日面板及备份选择项。保留 NoDesk 的其他工作台功能、书签通知、通用 GitHub 链接与正常 GitHub 网址收藏。
- [ ] 更新 `Dockerfile`、`docker-compose.yml`、`docker/gateway*.mjs`、`packages/server/src/app.ts`、`package.json`、CI、`playwright.config.ts`、`scripts/{accept-deployment,backup-compose,restore-compose,deploy-compose}.mjs` 和中英文说明。移除两个应用的构建与环境变量依赖。就绪检查只检查保留的组件，禁止精简版启动时依赖独立实例。
- [ ] 保留历史迁移和旧卷，不删历史表、不执行清卷。旧整站快照用匹配的旧镜像在隔离环境恢复。新版模块恢复遇到已拆分模块应明确报告并允许恢复其余内容。三个产品分别建立新备份并验证可恢复。
- [ ] 新域名通过验收后，旧 `/nomoney`、`/nostar`、`/yumi` 页面请求过渡期仅临时跳转至对应新站首页，不带旧参数和凭证。旧 API、写请求、静态资源和内部接口返回 404，不跨域转发。继续保留这些系统路径，避免被新用户名占用。
- [ ] 运行 `npm run test:all`、`npm run build:all`、`npm run test:e2e`、Android 导航测试及候选镜像验收。新安装和存量升级都要验证首页、登录、书签、NoDesk、备份恢复和旧入口。候选实例不得与正式实例并发写入生产卷。
- [ ] **切换顺序**　取得部署锁，关闭旧模块写入和定时任务，制作并验证最终快照，刷新两个独立服务的数据，核对差异，切换网关和精简版 NoNo，验证三个域名及权限，再开放写入和各自任务。观察首轮备份和提醒扫描，确认无重复运行。
- [ ] **回退条件**　记录、金额、摘要不符，认证失效，关键路径错误或备份不可恢复时停止切换。未开放写入前可恢复旧镜像和代理。开放后先冻结受影响服务、保存新增数据并对账补齐，禁止直接用旧快照覆盖新写入。保留原库和快照，清理另行决定。

## 全局约束

- `/` 保留现有首页，`/alice` 是 Alice 的个人导航页，`/dashboard` 管理个人空间，`/admin` 是独立的平台管理后台，`/mcp` 是所有账户共用的服务地址。个人页地址打开用户指定的默认空间，各空间均另有独立固定地址，例如 `/alice/1`、`/alice/2`。公开地址与访问权限分开校验，主页不列出私密空间。
- 新账户默认私密，用户可主动开放主页并选择展示的文件夹。已有站点的地址、密码、分享链接和访问范围保持原样。迁移前列出冲突，禁止自动覆盖或改名。
- 用户身份一律来自会话或授权凭证。禁止从工具参数接收用户 ID、角色、密码或访问令牌。MCP 授权与原有扩展 Token 分开，禁止扩大旧凭证权限。
- 开放注册由管理员控制。保留现有实例的开关值，公网实例完成隔离与防滥用验收后再启用。首期只开放个人书签能力，建议将 NoDesk 编辑和整站备份恢复留给站长。新用户不自动获得独立服务的任何访问权限。
- 按任务先写失败测试，再实现并复跑。每项独立评审。集成测试只允许使用一次性本地数据库，现有测试会重置数据库。

## 重点验收

1. 两人同时注册 `Alice` 和 `alice`，或名称与旧站点地址冲突，最多一人获得地址。系统路径保持可访问。
2. B 访问 A 的个人页、旧版 API 或猜中 A 的资源 ID 时，均无法看到私密内容。切换账户或切换主页时不闪现上一人的数据。
3. 私密收藏不能因继承公开目录、已有分享链接、搜索或移动而意外公开。
4. 令牌被撤销或只授予读取权限后，下一次写入失败。已发现的工具也必须重新校验权限。
5. 同一批网址在弱网下重复提交，重复项不占新名额，超额项有明确结果，手机与网页看到的内容一致。

6. 同一账号的“个人”和“工作”各收藏相同网址，可使用不同标题和标签。搜索、查重、回收站、导出和 AI 建议只出现当前空间的数据。工作空间授权不得看到个人空间的名称、数量或内容。
7. 两个浏览器标签页分别打开不同空间，同时保存、切换、断线重试，均写入原先明确选定的空间。归档或失去权限后拒绝写入，不自动换到默认空间。

## A　独立双后台、多用户授权、书签空间和个人导航页

### 1　恢复自助注册并统一地址

涉及 `packages/server/src/routes/auth.ts`、`services/auth.service.ts`、`utils/site-settings.ts`、`routes/admin/site.ts`、`services/prisma.repository.ts`、`services/repository.ts`（后五项相对服务端 src），以及 `packages/web/src/` 下的 `router/index.ts`、`stores/auth.ts`、`api/types.ts`、`views/{LoginView,RegisterView,admin/SiteConfigView}.vue`。

- [ ] 在 `packages/server/test/registration.test.ts`、`packages/web/test/admin-single-user-navigation.test.ts` 和 `tests/integration/postgres.mts` 覆盖开关、未初始化、抢注、既有 slug、保留字、普通用户角色及修改地址限制。先观察现有路由和保留字测试失败。
- [ ] 复用 `POST /api/auth/register` 和现有注册页面。会话响应增加 `registrationOpen: boolean`，仅在初始化完成且允许注册时显示入口，提交时在服务端再次检查。注册页实时预览地址，成功后引导登录。
- [ ] 提议新用户名使用 2–40 位小写英文字母、数字、下划线或连字符，首位为字母或数字，展示名支持中文。统一校验注册与站点改址，保留 admin、dashboard、api、register、login、setup、privacy、s、mobile、mcp、oauth、nodesk、nostar、nomoney、健康检查和静态资源等路径。旧用户名登录规则不变。
- [ ] 新账户的站点 slug 固定为用户名。用数据库唯一约束和事务保障账户、站点和一个空白默认空间同时创建，不预置分类、书签、标签、收件箱或其他模板内容。将旧用户名与现有 slug 纳入同一地址冲突检查，冲突返回 409。部署前输出只读冲突清单。
- [ ] 运行 `npm test -w packages/server -- registration`、`npm test -w packages/web -- admin-single-user-navigation` 和 `npm run test:integration`，验证并发注册无孤立记录。

### 2　站长主页与个人默认空间

nc48 现有管理员登录名为 `nono`，旧站点地址为 `Nono`。建议保留两者，将根域名的展示选择与个人默认空间分别保存，避免切换个人空间影响所有访客。

| 地址 | 计划行为 |
| --- | --- |
| `noaul.com/` | 站长指定的站点首页。初始绑定迁移后的原主页，原有可见范围和密码保持不变 |
| `noaul.com/Nono` | 兼容既有链接，始终指向原主页空间并执行该空间当前权限 |
| `noaul.com/nono` | 站长个人默认空间，初始为原主页空间 |
| `noaul.com/nono/1` | 原主页空间的固定地址，迁移已有目录和书签 |
| `noaul.com/nono/2`、`noaul.com/nono/3` | 站长后续自行创建的空白空间，默认私密 |
| `noaul.com/admin` | 平台管理后台，站长与获授权的管理员可进入 |
| `noaul.com/dashboard` | 个人后台，站长、管理员、VIP 和普通用户在这里管理自己的空间 |

- [ ] 将 `nono` 和 `Nono` 识别为同一所有者的兼容地址，禁止他人抢注任何大小写变体。若不同所有者发生冲突则列入迁移报告。旧地址兼容规则先于一般的大小写归一化。
- [ ] 站点首页绑定明确的站点和空间 ID，替换按管理员列表取第一人的回退逻辑。只有站长可显式“设为站点首页”，保存前展示访客预览并检查访问权限。设为个人默认、切换空间或新增管理员均不得改变根域名绑定。根域名不得绕过空间访问限制。
- [ ] 回归测试覆盖原主页与旧链接、设私密空间 2 为个人默认、访客访问根域名、新增管理员及未授权改绑。确保原站点和私密内容互不影响。

### 2.1　两个独立后台

两个后台各自拥有路由、布局、菜单和服务端权限检查，共用 NoNo 账号、登录会话和 Passkey。普通登录进入 `/dashboard`，管理员可从独立入口进入 `/admin`，也可切回个人后台。从公开主页点“我的后台”只进入当前登录者的个人后台。未登录访问时先验证身份，验证站内返回地址和权限后再跳转。

#### 平台控制台 `/admin`

| 页面 | 操作 | 建议权限 |
| --- | --- | --- |
| `/admin` | 全站用户、会员、空间数量和容量统计，待处理安全事件 | 已授权的管理员 |
| `/admin/users` | 搜索和筛选用户，查看基本信息、组、VIP 到期日、实际权限和用量，停用、恢复、撤销会话 | 用户查看与管理分别授权 |
| `/admin/groups` | 新建、复制、停用用户组，管理成员，设置组权限与有效期，预览变更影响 | 组管理，授权操作单独校验 |
| `/admin/attributes` | 定义用户属性的名称、类型、可选值、默认值、谁可看和谁可改 | 属性管理 |
| `/admin/permissions` | 角色和权限矩阵、组授权、个人例外、查看最终权限和来源 | 站长维护平台权限，可委派业务授权 |
| `/admin/plans` | 管理普通和 VIP 方案、空间上限、每空间书签和文件夹容量、批量操作上限 | 方案管理 |
| `/admin/registration` | 开放或关闭注册、邀请注册、默认普通用户组、邮箱验证、注册限流、Turnstile | 注册策略管理 |
| `/admin/login` | 管理密码规则、Passkey、密码找回、失败限流、会话有效期、强制退出策略 | 登录策略管理，实际登录入口仍为 `/login` |
| `/admin/settings` | 站点名称、主页绑定、全局功能开关、邮件和通知配置 | 敏感操作仅站长 |
| `/admin/audit` | 查询登录与授权变更、操作者、时间、对象、变更前后值、结果 | 审计查看 |
| `/admin/backups` | 整站备份、恢复演练、恢复记录和回退 | 站长，恢复前重新验证身份 |

**用户详情页**　分为“基本资料、用户组、会员与配额、有效权限、会话、安全记录”。管理员可从用户列表批量分组或调整期限，提交前显示受影响人数、权益变化与被阻止的对象，完成后返回逐项结果。平台只显示管理必需的数据，默认不提供用户私密书签浏览或代登录。

#### 个人工作台 `/dashboard`

| 页面 | 本人可操作范围 |
| --- | --- |
| `/dashboard`、`/dashboard/spaces` | 空间概览、切换、创建、改名、设为个人默认、访问范围和归档 |
| `/dashboard/links`、`/dashboard/notabs`、`/dashboard/site` | 当前空间的书签、标签、分类、NoTab、外观、访问密码和预览 |
| `/dashboard/import`、`/dashboard/trash` | 当前空间导入导出、回收与恢复 |
| `/dashboard/connections` | 个人 AI 配置、扩展令牌、按空间授权 MCP、查看与撤销授权 |
| `/dashboard/account` | 本人可编辑资料、密码、Passkey、登录设备、会员等级、到期日和额度 |

- [ ] 调整 `packages/web/src/router/index.ts`，新增 `packages/web/src/components/DashboardLayout.vue`，将 `AdminLayout.vue` 专用于平台。原 `AccountView.vue` 中的用户、注册与权限表单迁至独立平台页。更新导航、登录跳转、Android 深链与 NoDesk 链接。旧 `/admin/links` 等个人页面临时跳转至对应 `/dashboard/*`。旧用户和注册设置入口仅对有权限者跳至新平台页。
- [ ] 将原有个人资源 API 和平台 API 分组注册，兼容扩展使用的原书签端点。平台管理接口仅允许具备对应权限的浏览器会话，个人 API Token、MCP 和普通会话不能调用。平台路由拒绝未获授权者并返回 403，客户端隐藏菜单仅作辅助。

### 2.2　角色、会员、用户组和属性

| 维度 | 首版建议 | 生效范围 |
| --- | --- | --- |
| 站长 | 迁移时按不可变账号 ID 绑定现有 `nono` | 授予或收回管理员、管理站点首页、NoDesk 编辑和整站恢复 |
| 管理角色 | 沿用 `role = user / admin`，站长为受保护的 admin | 非站长 admin 按授权分工，可仅开放用户管理或审计 |
| 会员等级 | `standard / vip`，VIP 有到期日或长期有效 | 个人业务权益、容量与功能。管理员也可独立拥有 VIP |
| 用户组 | 一个账号可加入多个组，如内测组、只读组、运营组 | 按组授予或限制能力。移出后立即重新计算。组成员不共享书签 |
| 系统属性 | 状态、邮箱验证、会员期限、角色、用量 | 由专用接口维护，禁止通过个人资料表单或注册参数修改 |
| 自定义属性 | 文本、数字、日期、布尔、枚举，如来源、部门、内部备注 | 支持筛选、展示和批量管理。首版不把可编辑字段直接用作授权依据 |

**授权示例**　给 Alice 开通限时 VIP，再加入“内测组”以使用 MCP。她获得 VIP 配额和内测功能，无法进入平台。到期后恢复普通额度，仍在内测组期间保留该组单独授予的能力。给 Bob 启用管理员身份并仅授权用户查看后，他能查看必要账户信息，不能修改权限或查阅私密书签。

**最终权限计算**

1. 先校验账号状态、会话、资源所有者和空间归属。停用账号立即撤销会话和授权，已禁用功能不能通过组或个人例外绕开。角色、用户组、VIP 均不能绕开空间边界。
2. 平台权限需要站长身份或管理员身份加明确授权。只有站长能授予或收回 admin。业务组不能授予平台身份。受委派者禁止自我授权、修改站长或同级管理员、授出自己不具备的权限，修改自己所在组也要执行同样检查。
3. 业务功能从当前会员方案读取基础权限，再合并未过期的用户组。对于同一项业务权限，个人或组的显式禁止优先于允许，其余未配置项继承方案。敏感能力没有授权时默认关闭。最终再与令牌权限、空间授权范围取交集。
4. 数量额度按“个人覆盖值 → 有效用户组中最高的明确额度 → 会员方案默认值”逐项取值，不能超过平台硬上限。区分继承、零和无限制，不将多个组的数量相加。首期 MCP 单次新增最多 10 条。管理员可在用户详情查看每项结果、来源和到期日。
5. VIP 到期、离组或降级不删除已有内容。超额时限制增加用量，允许读取、导出和清理。保留授权与撤销记录，记录中排除密码、密钥、完整令牌和私密书签正文。首版采用人工授权，支付系统留待另行决定。

**实施与验收**

- [ ] 在 `packages/server/prisma/schema.prisma` 和两套 repository 增加站长绑定、会员与期限、用户组、成员关系、属性定义和取值、权限规则、额度和登录策略。迁移保留原身份和访问范围。保护站长和最后一名有效管理员，禁止并发操作绕过保护。
- [ ] 新增 `packages/server/src/services/access-policy.service.ts` 集中计算最终权限、额度及来源。更新 `plugins/auth.ts`、`routes/auth.ts`、`routes/admin/users.ts`，新增用户组、属性、授权和策略路由。将原 `/api/admin/config` 的泛化写入限制到明确字段，防止绕过独立策略校验。旧会话、令牌及 MCP 在下一次操作时应用最新授权。
- [ ] 注册流程校验开放状态、邀请有效期和使用次数、邮箱验证和限流。自助注册只能获得普通身份和预先审核的非特权组。登录方式调整前保障站长至少保留一个已验证且可用的登录方式。密码重置令牌一次有效，重置或封禁后验证旧会话失效。
- [ ] 新增 `packages/server/test/access-policy.test.ts` 和 `packages/web/test/platform-admin.test.ts`。覆盖多组冲突、个人例外、到期、批量授权、字段越权、最后管理员保护、撤权后已有会话和 Token、隐藏菜单后手动访问 API。运行 `npm test -w packages/server -- access-policy account-security registration` 和 `npm test -w packages/web -- platform-admin account-security-view`。
- [ ] 验证站长、受限管理员、VIP、普通用户、已停用用户五种状态。对授予和撤销做双向验证。从 Bob 的公开主页点击“我的后台”后，Alice 只能管理 Alice 自己的空间。

### 2.3　先建立空间边界，再接入各端

**产品结构**　账号 → 空间 → NoTab → 文件夹 → 书签。每个用户可以创建、切换、重命名和归档自己的空间。首版按个人空间设计，不引入团队成员。共用登录、密码、Passkey 和账号级安全设置。每个空间单独管理收件箱、NoTab、文件夹、书签、标签、回收站、导航外观、访问密码和分享范围。首版不提供跨空间搜索、批量移动或合并。

**空白空间与地址**　新用户只有一个空白的默认空间。创建更多空间时由用户自行命名，可自选地址短名，不复制任何其他空间的数据或配置。未设置短名时使用该账号内递增且永不复用的序号。示例中的 2 和 3 仅说明地址规则，不预建这些空间。

| 地址示例 | 打开内容 | 用途 |
| --- | --- | --- |
| `noaul.com/alice` | 当前指定的默认空间，初始为 1 | 个人主页，保持短地址 |
| `noaul.com/alice/1` | 第一个空间 | 即使重新指定默认空间，仍指向它 |
| `noaul.com/alice/2` | 第二个空间 | 可独立收藏与分享 |
| `noaul.com/alice/3` | 第三个空间 | 可独立收藏与分享 |
| `noaul.com/alice/work` | 用户创建时自定短名 work 的空间 | 与数字短名使用同一层级 |

- **切换**　主页左上角显示当前空间名和下拉箭头。本人可以选择空间、新建空白空间、管理空间或设为默认。手机点同一入口使用底部菜单。选择空间时跳到固定地址，刷新、直接访问和浏览器前进后退均以 URL 为准。普通切换只影响当前标签页，不改变默认空间。
- **分享**　“复制空间链接”始终复制固定地址。将 3 设为默认后，`/alice` 打开 3，`/alice/1` 仍打开 1。更改显示名不会修改地址。首版短名创建后固定，用户间可同名，同一用户名下不可重名。数字留给系统分配，用户可选字母开头的自定义短名。空白时展示创建首个分类、添加书签或导入入口，仅本人看到操作按钮。
- **可见性**　访客仅可从菜单切换至主人明确公开并列出的空间。访问私密空间或私密默认页时不泄漏名称、数量、内容和其他空间地址。单独公开的空间可直接通过固定地址访问，不受默认空间可见性影响。已有 `/s/分享令牌` 分享文件夹的入口保持独立。
- **验收**　验证账号 alice 与 bob 均有编号 2 且数据不同。新建后各项计数为零。切到 2 并刷新仍在 2，另开 `/alice` 仍是 1。将 3 设为默认并改名后，三个固定链接均不变。归档 2 后其地址不分配给后续空间。访问被拒或不存在时不回退到其他空间。

**现状与存储**　现有 Site 保存站点地址，Folder 按 userId 归属，Link 通过文件夹关联用户，标签汇总和全文搜索的 SQL 均只按用户过滤。因此需要在服务端和数据库落实空间边界。采用同库逻辑隔离，保留 Site 的用户名入口和旧地址，新增 Space 作为书签与可见性的归属单位。

- [ ] 在 `packages/server/test/space-isolation.test.ts` 和 `tests/integration/postgres.mts` 构建两名用户各两个空间的测试数据。先证明同一用户不同空间的资源 ID、嵌套目录、原生 SQL 查询、分享和恢复必须分别验证。覆盖一批 ID 混入另一空间时整批拒绝且无部分修改。
- [ ] 在 `packages/server/prisma/schema.prisma` 和配套迁移中新增 Space，记录不可变 ID、所有者、站点、显示名、地址短名、可见性、设置和归档状态。短名在所属站点内唯一，默认空间使用明确关联。为 Folder、TrashItem、FolderShare、MobileBookmarkRequest 和书签令牌补齐空间归属，Link 经 Folder 继承。用复合约束限制父子文件夹、分享目标和所有者一致。保留一个有效默认空间，禁止直接归档它。
- [ ] 先为每个存量账号建立默认空间，回填历史数据和原有凭证，保留书签 ID、分享地址、密码、导航外观和旧版访问范围。遇到同账号多个旧 Site 或归属不明确时列出冲突，禁止任取第一条。核对每个账号的记录数和分享访问结果后再收紧约束。旧凭证仅可操作迁移时绑定的空间。
- [ ] 在 `packages/server/src/services/{repository,prisma.repository}.ts` 引入必填的 `SpaceContext = { userId: number, spaceId: number }`。新增 `packages/server/src/routes/dashboard/spaces.ts` 提供个人空间列表、创建、改名和归档。账户身份来自会话，空间 ID 必须校验归属和状态。所有读写、原生 SQL、去重、标签统计、回收站恢复、导入导出、AI 上下文、通知和后台任务都限定到该空间。整站灾备仅站长可操作，并保留原空间映射。
- [ ] 在 `packages/web/src/components/DashboardLayout.vue` 增加空间选择器，新增 `packages/web/src/stores/spaces.ts`。每个标签页独立保存当前空间，请求显式绑定目标。缓存、筛选、弹窗草稿、解锁凭证、自动导出和异步结果按账号与空间分开。切换时清除旧内容，拦截迟到响应。已失效的目标提示重新选择。
- [ ] 在 `packages/web/src/router/index.ts` 和 `packages/server/src/routes/navigation.ts` 增加用户名加空间短名的导航路由。优先匹配系统路由，未知或未授权的私密空间对访客统一返回 404。个人页按当前默认空间和查看者权限展示，已有导航 API 及旧凭证保持迁移时的空间绑定，变更默认空间不会扩大旧授权。新建空间私密且空白。仅在首次实际收藏且未选择分类时按需创建私密收件箱，浏览、授权、切换空间均不产生内容。
- [ ] 新增 `packages/web/test/space-switch.test.ts` 和 `tests/e2e/space-isolation.spec.ts`。运行 `npm test -w packages/server -- space-isolation`、`npm test -w packages/web -- space-switch`、`npm run test:e2e -- space-isolation` 及隔离库集成测试。逐项验证同账号不同空间、不同账号同名空间及存量升级。

### 2.4　划清公开、私密和分享范围

涉及 `packages/server/prisma/schema.prisma`、配套迁移、两套 repository、`packages/server/src/routes/{navigation,admin/site,admin/folders,admin/shares}.ts`、`packages/web/src/stores/navigation.ts`、`packages/web/src/views/{NavigationPage,admin/SiteConfigView,admin/LinksView}.vue`。

- [ ] 新增 `packages/server/test/navigation-visibility.test.ts`、`packages/web/test/navigation-switch.test.ts`。重现匿名访问、A/B 交叉访问、父目录分享、密码保护、旧版接口和迟到响应问题。
- [ ] 为存量站点保留兼容模式。新站点默认仅本人可见，开启展示后只返回明确公开且祖先允许展示的目录。收件箱默认私密。单独的分享链接只按用户明确授予的范围生效，私密子树不可被上级分享带出。
- [ ] 统一导航、搜索、旧版 allsiteandlinks、背景、点击、解锁和分享的可见性判断。公开数据使用字段白名单。管理操作对源、目标都校验归属。检查回收站、导入导出、标签、通知、AI 设置和令牌的双账户隔离。前端切换站点时清除旧数据并丢弃迟到响应。
- [ ] 在账户页展示个人链接和访客预览。新增或移动到公开、已分享目录时明确提示可见范围。验证 `npm test -w packages/server -- navigation-visibility folder-shares` 和 `npm test -w packages/web -- navigation-switch` 全部通过。

### 3　开放注册前的防滥用与容量控制

涉及 `packages/server/src/routes/auth.ts`、`routes/admin/users.ts`、新增 `services/bookmark-policy.service.ts`、两套 repository、`packages/web/src/views/admin/PlansView.vue` 和 `tests/integration/postgres.mts`。

- [ ] 为关闭注册、邮箱验证过期、请求频率、并发超额、删除与恢复写测试。覆盖后台、扩展、手机、导入、AI 保存及后续 MCP 共用的写入路径。
- [ ] 保留现有限流和密码校验，公网开放注册建议增加邮箱验证及可配置的 Turnstile 服务端验证。按统一授权服务计算的有效额度控制账号空间数量、各空间书签和文件夹容量及批量请求限额，MCP 每批最多 10 条。最终计算为无限制时返回 null。限制普通用户可触发的外部抓取和后台检查频率。
- [ ] 从现有书签路由抽出共享写入逻辑，在事务中按已验证的用户和空间查重、核算可用量并写入。回收站恢复也检查上限。重复提交不增加计数。使用 `npm test -w packages/server` 和一次性库的 `npm run test:integration` 验证并发结果与计数一致。

## B　远程 MCP 和客户端

沿用 Vue、Fastify、Prisma 和 PostgreSQL。管理后台、扩展、Android 和 MCP 共用书签业务规则。MCP 采用官方 TypeScript SDK、Zod、Streamable HTTP 和 OAuth 2.1。

### 4　先接通授权与查询

涉及 `packages/server/src/app.ts`、新增 `routes/mcp.ts`、`routes/oauth.ts`、`services/mcp/`、数据库迁移、`packages/web/src/views/admin/AccountView.vue` 和新增授权确认页。采用维护中的 OAuth 服务端组件，接入 NoNo 登录与同意页。

- [ ] 在 `packages/server/test/mcp-auth.test.ts` 和 `mcp-tools.test.ts` 建立协议测试。先验证无凭证、错误受众、过期、撤销、跨用户访问和只读凭证调用写工具都被拒绝。
- [ ] 提供 `https://域名/mcp`、受保护资源与授权服务器发现元数据。使用授权码、PKCE S256、精确回调地址、短期访问令牌及刷新令牌轮换。先支持预注册客户端，再按客户端联调结果启用受限动态注册。在 NoNo 授权页明确选择一个空间，每个连接只绑定该空间。账户页可查看授权空间、权限并撤销连接。切换网页空间不改变授权，换空间需重新授权或另建连接。归档后拒绝旧授权及续期。
- [ ] 支持 initialize、tools/list、tools/call。按每次调用鉴权，限定读取、收藏、整理权限。默认排除设置了访问密码的目录及其子树。只返回必要字段，日志不记录密钥、聊天内容或完整查询参数。
- [ ] 验证 `npm test -w packages/server -- mcp-auth mcp-tools` 及 MCP Inspector 发现与查询。确认网关返回协议响应，错误路径不会回落到网页 HTML。

### 5　首期 12 个工具

工具统一加 `nono_` 前缀。协议适配放在 `packages/server/src/services/mcp/tools.ts`，复用 A 的归属和容量校验。查询、创建、整理分开授权。12 个工具均只面向授权空间，返回当前空间标识，不接受模型自行指定其他空间。容量只返回本空间用量。

| 能力 | 工具名（省略前缀） | 行为 |
| --- | --- | --- |
| 容量和分类 | get_quota、list_folders、list_tags | 当前用量、上限、目录路径、可见标签 |
| 查询 | list_bookmarks、search_bookmarks、lookup_bookmark | 分页浏览、中文搜索、按 URL 查重，可筛选文件夹和标签 |
| 收藏 | create_bookmark、batch_create_bookmarks | 未指定位置时在授权空间按需创建并使用私密收件箱，每批 1–10 条，逐项返回新建、已存在、失败原因 |
| 整理 | create_folder、update_bookmark、move_bookmarks、find_duplicates | 新建分类、改标题或备注、打标签、批量移动、列出重复组 |

- [ ] 先为重试、非法网址、超额、无权限、重名目录和批量部分失败编写 `packages/server/test/mcp-tools.test.ts` 用例。目录按 ID 定位，重名时提供完整路径供选择。
- [ ] 批量移动先返回影响清单，提交时验证绑定用户、空间、目标和条目版本的短期预览凭据。首版禁止 MCP 将内容写入公开或已分享目录，需在 NoNo 后台明确公开。AI 只能对获授权的数据提出分类建议。
- [ ] 运行 `npm test -w packages/server -- mcp-tools link-duplicates link-tags link-search mobile-bookmarks`。确认重复组只展示，原书签不被合并或删除。把删除进回收站、恢复和目录改名留到后续版本。参考图中的笔记、作品发布和对话传 Token 不纳入首期。

### 6　网页和小米手机验收

涉及新增 `docs/deployment/mcp-clients.md`、`packages/extension/background.js`、`packages/extension/popup/popup.js`、`packages/extension/shared/i18n.js`、`packages/extension/test/link-capture.test.js`、`apps/android/README.md`。

- [ ] 在支持自定义 MCP 的 ChatGPT 网页账户和符合条件的 Gemini 账户分别完成授权、查找、写入、撤销。验证“把这 3 个网址存进收件箱，给出分类建议，等我确认再移动”。记录实际账号、地区限制和未验收项，不把模拟测试当成真机通过。
- [ ] 验证扩展和手机的空间选择。扩展显示当前令牌绑定的空间，切换连接后清除旧角标与文件夹缓存。手机在选择文件夹前先确认空间，保存请求绑定原空间与请求 ID。将空间加入重复提交校验，重试时禁止跨空间重放。补测工作空间 MCP 凭证请求个人文件夹时无结果且无修改。
- [ ] 按 Google 当前说明，Gemini 自定义应用要求美国、年满 18 岁、个人账号、英语及开启历史记录。网页添加后可在支持的 Gemini 手机端使用。ChatGPT 取决于账户及工作区策略。
- [ ] 无原生入口时，补充 Chrome 扩展的“收藏这条链接”右键操作。用测试保证只取用户点击的链接，避免保存整个对话页、读取聊天记录或把令牌暴露给页面。运行 `npm test -w packages/extension`。
- [ ] 小米 HyperOS 先复用“分享 → 收藏到 NoNo”，验证来自浏览器和聊天应用的真实分享内容、登录续存和重试。当前发布版绑定 noaul.com，若使用其他域名需同步调整可信来源、App Links 和构建配置。系统分享只负责收藏，超级小爱原生接入需另行验证平台资格。

## C　Cloudflare 部署

### 7　完整版先用 Cloudflare Tunnel 接入

- [ ] 在 `tests/gateway-headers.test.mjs`、`tests/gateway-routing.test.mjs` 验证受信代理、真实 IP、OAuth 发现、`/mcp`、`/用户名` 和 `/用户名/空间短名` 的路由。检查 `docker/gateway*.mjs` 和 `docker-compose.yml`，新增 `docs/deployment/cloudflare-tunnel.md`。
- [ ] 现有服务器继续运行 Docker、PostgreSQL 和持久卷，cloudflared 连接应用网关，公网使用 HTTPS。仅信任已配置的代理地址。对注册和登录设置限流，避免对 MCP、OAuth 和发现端点插入交互式人机验证。动态页面默认绕过 CDN 缓存，只缓存带版本的静态资源。
- [ ] 运行 `npm run test:gateway`，在测试域名交替使用 A、B 和匿名访客请求同一地址，确认动态响应未命中共享缓存。验证真实 OAuth 回调、工具调用、断线恢复和备份还原。核查公开域名、Passkey 来源和回调地址一致，多账户和空间隔离、防滥用验收全部通过后由管理员开启注册。

### 8　可选的 Cloudflare 原生书签版

- [ ] 独立验证 `apps/nono-worker/`，以 Workers + 静态资源 + D1 为起点，附件或备份按需接 R2。复用工具定义、校验和权限规则。先跑通双后台、注册、组权限、会员期限、个人页、授权、收藏、搜索、移动和导出。
- [ ] 用同一组双账号、多空间隔离测试对比两种后端。重点测 D1 的并发限额、中文检索和延迟，记录读写量与成本。若需保留 PostgreSQL 特性，另测 Workers + Hyperdrive + 托管 PostgreSQL，该方案仍依赖外部数据库。
- [ ] 独立形成迁移、验收和回退报告。现有 PostgreSQL trigram、长驻调度和 NoDesk 文件卷需要逐项适配。Cloudflare 原生版先覆盖主页与书签，NoDesk 仍在 nc48 运行。独立的 NoMoney 与 GithubStarsManager 不纳入本次 Workers 迁移。Cloudflare Containers 默认磁盘是临时的，不能直接承载这些持久数据。未完成迁移验证前保留 Docker 完整版。

## 参考与交付边界

- [Gemini 自定义应用条件与手机使用](https://support.google.com/gemini/answer/17209137?hl=en) · [Google OAuth 2.1](https://developers.google.com/connected-apps/mcp/oauth)
- [ChatGPT 自定义 MCP](https://developers.openai.com/api/docs/guides/developer-mode/) · [OpenAI 授权指南](https://developers.openai.com/apps-sdk/build/auth/)
- [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/) · [D1](https://developers.cloudflare.com/d1/) · [Hyperdrive](https://developers.cloudflare.com/hyperdrive/) · [Containers 存储说明](https://developers.cloudflare.com/containers/faq/)

分四次交付。第一版完成 0.1–0.4 的拆分、独立部署和切换。第二版完成 A 的独立双后台、用户组与属性、角色授权、VIP 权益和多空间隔离。第三版完成 B 的 MCP 和客户端。C 的第 7 项按域名接入需要先行，第 8 项作为第四版验证，独立决定是否投产。发布前运行 `npm test`、`npm run build:nono`、`npm run test:gateway`、`npm run test:e2e` 和隔离数据库集成测试，并单列真实客户端验证结果。
