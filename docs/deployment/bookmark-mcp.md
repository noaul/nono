# 连接书签 MCP

远程入口为 `https://你的域名/mcp`。服务使用 Streamable HTTP，支持标准 OAuth 2.1（授权码 + S256 PKCE + 动态客户端注册 RFC 7591 + 客户端元数据文档 CIMD），也支持按设备签发 Bearer Token，可访问账号内多个空间并随时撤销。客户端应发出 POST 并接受 `application/json` 与 `text/event-stream`。服务采用无状态 JSON 响应。GET 连接未授权时返回 401，授权后返回 405。

## OAuth 2.1 兼容范围

服务端对外暴露以下标准元数据与端点：

- 保护资源元数据：`/.well-known/oauth-protected-resource/mcp` 与 `/.well-known/oauth-protected-resource`
- 授权服务器元数据：`/.well-known/oauth-authorization-server` 与 `/.well-known/oauth-authorization-server/mcp`
- 端点：`/oauth/register`、`/oauth/authorize`、`/oauth/token`、`/oauth/revoke`
- 认证方式：`none`（公开客户端 + PKCE）、`client_secret_post`、`client_secret_basic`
- 回调协议：HTTPS 回调、本机回环回调（`http://localhost`、`http://127.0.0.1`、`http://[::1]`，按 RFC 8252 支持动态端口），以及安全原生应用自定义协议（如 `cursor://`、`vscode://`、`vscode-insiders://`、`claude://`、`windsurf://`、`zed://`、`cherrystudio://`、`rikkahub://`、`raycast://` 等）。授权同意页会明确展示客户端名称与实际回调目标，便于核验。

## ChatGPT 网页

1. 在支持自定义应用的账号中启用开发者模式，按所在工作区的应用策略创建远程 MCP 应用。填写服务地址 `https://你的域名/mcp` 并选择 OAuth。
2. 服务支持 ChatGPT 官方回调的动态注册（`https://chatgpt.com/connector_platform_oauth_redirect` 与 `https://chatgpt.com/connector/oauth/...`），也保留预配置的公共客户端 ID `chatgpt`。
3. 登录 NoNo，检查当前用户名、申请方和回调地址。新连接覆盖本人所有未归档空间，包括之后新增的空间。默认选中客户端申请的全部权限；读取为必选，收藏与整理可分别取消。
4. 试用“查看当前空间的文件夹和容量”。允许写入后可让助手把三个网址存到收件箱，先给出移动预览，确认后再移动。
5. 在 `/dashboard/account#mcp` 查看并撤销授权。旧单空间连接保留原权限，重新授权后才能访问所有空间。

[OpenAI 授权指南](https://developers.openai.com/apps-sdk/build/auth/) 介绍了回调形式和客户端要求。企业工作区可能需要管理员开通。

## Gemini 网页

Google Connected Apps 的可用性取决于账号、地区与平台审核。服务同时支持以下两种方式：

- **预配置 Google Account Linking**：部署方先取得 Google 分配的精确 HTTPS 回调（允许 `*.google.com`、`*.googleusercontent.com`、`*.googleapis.com`，多个回调可用英文逗号分隔），在服务器设置 `MCP_GOOGLE_CLIENT_ID`、`MCP_GOOGLE_CLIENT_SECRET` 与 `MCP_GOOGLE_REDIRECT_URI`，再重新创建应用容器。令牌端点同时支持 `client_secret_post` 与 `client_secret_basic`，强制 S256 PKCE，并在刷新时保留稳定的 `refresh_token`。
- **动态注册 / CIMD**：若 Gemini 客户端按标准 MCP OAuth 2.1 发起 DCR 或 CIMD，同样可直接完成授权，并在刷新时为 Google 回调保持稳定的 `refresh_token`。

[Google OAuth 要求](https://developers.google.com/connected-apps/mcp/oauth) 和 [Gemini 自定义应用说明](https://support.google.com/gemini/answer/17209137?hl=en) 以当前账号实际提供的入口为准。请勿将密钥、密码或 Token 粘贴到聊天中。

## Meta Muse（agent.meta.ai）

1. 在 Meta Muse（`agent.meta.ai`）添加远程 MCP 连接器，填写 `https://你的域名/mcp` 并选择 OAuth。
2. 服务端自动支持 Meta Muse 通过动态客户端注册（DCR）或客户端元数据文档（CIMD）接入，放行 `https://agent.meta.ai/api/hatch/oauth/callback` 等 `*.meta.ai` HTTPS 回调。
3. 登录 NoNo 并在授权同意页确认来源为 `Meta Muse`（回调 `agent.meta.ai`）后点击「允许访问」。

## 常用 Agent 客户端（Claude、Cursor、VS Code 等）

以下支持远程 MCP OAuth 2.1 的客户端只需填写服务地址 `https://你的域名/mcp`，即可自动完成元数据发现、注册（DCR 或 CIMD）与浏览器登录授权：

- **Claude.ai / Claude Desktop / Claude Code**：支持 `https://claude.ai/api/mcp/auth_callback`、`https://claude.com/api/mcp/auth_callback` 以及 Claude Code 本机回环回调。
- **Cursor**：支持 `cursor://` 原生回调、本机回环回调及 `https://www.cursor.com/agents/mcp/oauth/callback`。
- **VS Code / GitHub Copilot**：支持 `vscode://`、`vscode-insiders://`、`https://vscode.dev/redirect` 及本机回环回调。
- **Windsurf、Codex CLI、OpenCode、Zed、Raycast、Cherry Studio、RikkaHub 等**：支持标准 DCR / CIMD、多 `redirect_uris`、本机动态回环端口、`offline_access` 兼容及 Basic/Post 客户端认证。
- 如使用浏览器版 MCP 调试器（例如 MCP Inspector），可按需将其来源加入服务器 `CORS_ORIGIN` 环境变量。

## 使用 Bearer Token 的客户端

若所用客户端不支持 OAuth，可使用个人设备 Token：

1. 在 `/dashboard/account#mcp` 输入设备或应用名称，确认有效期和权限后创建 MCP Token。默认有效期为 90 天，默认允许读取、收藏和整理，可手动缩减。每台设备可单独撤销。
2. 在手机或桌面 MCP 客户端选择 Streamable HTTP，地址填 `https://你的域名/mcp`。如果有 Bearer Token 输入框，只粘贴 Token。如果需要自定义请求头，名称填 `Authorization`，值填 `Bearer <MCP Token>`。支持整行输入时可直接使用「复制请求头」。
3. 完整 Token 只显示一次，服务端保留摘要与末四位。丢失后请撤销并重新创建。不要把 Token 放入网址、聊天或截图。OAuth 登录无需手填此 Token。浏览器插件使用独立的 API Token，模型连接也在插件页设置。

## 手机和扩展

Android 客户端可接收系统分享的网页地址。先登录，再在分享面板里选择目标空间和文件夹。小米手机若未显示分享目标，检查系统分享列表和应用安装状态。Chrome 扩展在 `/dashboard/account#extension` 创建独立、可过期的令牌，配置相同的 HTTPS 服务源。在插件顶部选择目标空间。旧版单空间令牌可点击「启用所有空间」，在网站确认后重新打开插件，无需重新复制令牌。

若 ChatGPT 或 Gemini 网页没有添加自定义应用的入口，可用桌面 Chrome 扩展。先通过弹窗将一个书签保存到目标文件夹，再右键点击回复中的网址，选择“收藏这条链接到 NoNo（上次文件夹）”。该操作只保存所点链接，不提取对话内容。切换连接后需重新选择文件夹。

## 工具和权限

| 权限 | 工具 |
| --- | --- |
| `bookmarks:read` | `nono_list_spaces`、`nono_get_quota`、`nono_list_folders`、`nono_list_tags`、`nono_list_bookmarks`、`nono_search_bookmarks`、`nono_lookup_bookmark` |
| `bookmarks:write` | `nono_create_bookmark`、`nono_batch_create_bookmarks` |
| `bookmarks:organize` | `nono_create_folder`、`nono_update_bookmark`、`nono_move_bookmarks`、`nono_find_duplicates` |

新授权可调用 `nono_list_spaces` 获取可用空间，再使用 `spaceId` 指定其他工具的目标。省略时使用当前默认空间。新收藏默认进入私密收件箱。批量新增最多十条，重复网址返回已存在。整理操作需要私密且未分享的目标，移动先预览再提交。授权包含普通私密书签，密码保护的文件夹及其子目录不可见。OAuth 访问令牌有效 15 分钟，刷新有效期为 30 天。禁用账户、关闭 MCP 权限、撤销连接会使后续访问失败。归档空间不可访问。
