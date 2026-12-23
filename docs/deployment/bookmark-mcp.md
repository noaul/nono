# 连接书签 MCP

远程入口为 `https://你的域名/mcp`。服务使用 Streamable HTTP，支持 OAuth 授权码与 S256 PKCE，也支持按设备签发 Bearer Token，可访问账号内多个空间并随时撤销。客户端应发出 POST 并接受 `application/json` 与 `text/event-stream`。服务采用无状态 JSON 响应。GET 连接未授权时返回 401，授权后返回 405。

## ChatGPT 网页

1. 在支持自定义应用的账号中启用开发者模式，按所在工作区的应用策略创建远程 MCP 应用。填写服务地址并选择 OAuth。
2. 服务支持 ChatGPT 官方回调的动态注册，或使用预配置的公共客户端 ID `chatgpt` 和固定回调 `https://chatgpt.com/connector_platform_oauth_redirect`。动态注册只接受单个官方回调及 `none` 客户端认证。
3. 登录 NoNo，检查当前用户名和申请方。新连接覆盖本人所有未归档空间，包括之后新增的空间。默认选中客户端申请的全部权限。读取为必选，收藏与整理可分别取消。
4. 试用“查看当前空间的文件夹和容量”。允许写入后可让助手把三个网址存到收件箱，先给出移动预览，确认后再移动。
5. 在 `/dashboard/account#mcp` 查看并撤销授权。旧单空间连接保留原权限，重新授权后才能访问所有空间。

[OpenAI 授权指南](https://developers.openai.com/apps-sdk/build/auth/) 介绍了回调形式和客户端要求。企业工作区可能需要管理员开通。

## Gemini 网页

Google Connected Apps 的可用性取决于账号、地区与平台审核。部署方需先取得 Google 分配的精确 HTTPS 回调，在服务器设置 `MCP_GOOGLE_REDIRECT_URI`、`MCP_GOOGLE_CLIENT_ID` 与 `MCP_GOOGLE_CLIENT_SECRET`，再重新创建应用容器。仅允许 Google 域名下的已配置地址。授权、换取令牌与撤销分别使用 `/oauth/authorize`、`/oauth/token`、`/oauth/revoke`。令牌端点使用 `client_secret_post`，要求 PKCE。Google 的持久关联保留刷新令牌，公共客户端刷新时轮换。

[Google OAuth 要求](https://developers.google.com/connected-apps/mcp/oauth) 和 [Gemini 自定义应用说明](https://support.google.com/gemini/answer/17209137?hl=en) 以当前账号实际提供的入口为准。请勿将密钥、密码或 Token 粘贴到聊天中。

## 使用 Bearer Token 的客户端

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
