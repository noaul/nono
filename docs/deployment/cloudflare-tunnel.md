# Cloudflare 接入 NoNo

完整部署使用 Docker、PostgreSQL 和 NoDesk 持久卷。Cloudflare 可通过代理 DNS 或 Tunnel 提供公网 HTTPS。使用已有反向代理时可保持现有入口。原生 Workers 适配状态见 [独立原型](../../apps/nono-worker/README.md)。

## 已有反向代理

`noaul.com` 当前使用 Cloudflare 代理 DNS，源站 OpenResty 将请求转发到回环地址上的 Compose 网关。可以直接沿用此方式，无需安装 `cloudflared`。

- 在 Cloudflare 启用代理，源站配置匹配域名的有效证书，选择 Full (strict)。仅信任 [Cloudflare 公布的回源地址](https://www.cloudflare.com/ips/)传入的 `CF-Connecting-IP`。由反向代理覆盖 `X-Forwarded-For` 和 `X-Forwarded-Proto`。
- 网关的 `GATEWAY_TRUSTED_PROXY_ADDRESSES` 填写它实际看到的直接代理地址。确认来源后再启用 `GATEWAY_TRUST_FORWARDED_HEADERS=true`。应用与数据库端口仅供内部使用。
- 对动态 HTML、用户地址、API、MCP 和 OAuth 绕过共享缓存。仅对带版本号的静态资源启用长期缓存。登录和注册按真实访客 IP 限速，代理日志省略授权查询串和令牌。

## 使用 Tunnel

1. 在 Zero Trust 创建 Tunnel。在应用宿主机以独立服务运行 cloudflared，令牌交给服务管理器的凭据存储。创建公开主机名，服务选择 `http://127.0.0.1:8188`，Compose 对应 `PORT=127.0.0.1:8188`。若 cloudflared 在另一个容器中，请使用隔离网络内的服务名。
2. 设置 `NONO_PUBLIC_URL=https://example.com`、`NODESK_PUBLIC_URL=https://example.com/nodesk`，保持 Passkey 的 RP ID 和 HTTPS 来源一致。将示例域名替换为实际域名。
3. 仅在网关能确认请求来自受信代理时启用 `GATEWAY_TRUST_FORWARDED_HEADERS=true`。按网关看到的地址填写 `GATEWAY_TRUSTED_PROXY_ADDRESSES`。若经过 Nginx，让它只信任 cloudflared 或 [Cloudflare 公布的 IP](https://www.cloudflare.com/ips/)，从 CF-Connecting-IP 还原地址并覆盖 X-Forwarded-For。客户端不得直接访问源站应用端口。
4. 沿用上面的缓存、限速和日志策略。两种入口都应确保 `/mcp`、`/oauth/*`、`/.well-known/oauth-*` 不出现浏览器挑战页面。
5. 先用测试域名确认根页、NoDesk、两个账号、匿名请求和私密空间的隔离。完成备份和恢复演练后再切换正式 DNS，保留原入口和记录以便恢复。

## 公网验收

在仓库根目录运行，将域名替换为实际公网地址。以下短地址示例假设站长用户名为 `nono`，且已有公开的 `work` 空间。

```sh
npm run test:gateway
BASE=https://example.com
node scripts/accept-deployment.mjs --base-url "$BASE"
for path in /work /nono/work /api/navigation/work /.well-known/oauth-authorization-server /.well-known/oauth-protected-resource/mcp /mcp; do
  printf '\n%s\n' "$path"
  curl -sS --max-time 20 -D - -o /dev/null "$BASE$path" |
    grep -Ei '^(HTTP/|content-type:|cf-cache-status:|cache-control:|www-authenticate:)'
done
```

1. 验收脚本检查就绪状态、首页、登录、NoDesk、必要资源和已下线路由。两份 OAuth 元数据应返回 200 和 JSON，未授权 MCP 应返回 401 并携带 `WWW-Authenticate`。用 [MCP 指南](bookmark-mcp.md) 单独验证真实回调、收藏和撤销。
2. 打开 `/nono/work`，浏览器应切到 `/work`，刷新后仍显示同一空间。比较 `/api/navigation/work` 和 `/api/navigation/nono?space=work` 的 `data.space.id`，两者应一致且 `data.space.path` 为 `/work`。单看 HTML 200 无法判断空间是否存在。
3. 导航 API 应返回 `Cache-Control: private, no-store`。分别用空间所有者、另一账户和匿名会话请求同一私密空间，只有所有者可读取内容，其余返回 404。出现共享缓存命中或跨会话内容时，先停用相关缓存规则并清理受影响的缓存，再复测。

Tunnel 中断时恢复之前的入口，保留原数据库和内容卷。Workers + D1 试验涉及独立数据源，另见[验证与回退计划](../superpowers/plans/2026-12-24-cloudflare-validation.md)。
