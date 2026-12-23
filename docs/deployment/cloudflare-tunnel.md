# Cloudflare 接入 NoNo

完整部署使用 Docker、PostgreSQL 和 NoDesk 持久卷。Cloudflare 可通过代理 DNS 或 Tunnel 提供公网 HTTPS。使用已有反向代理时可保持现有入口。原生 Workers 适配状态见 [独立原型](../../apps/nono-worker/README.md)。

## 使用 Tunnel

1. 在 Zero Trust 创建 Tunnel。在应用宿主机以独立服务运行 cloudflared，令牌交给服务管理器的凭据存储。创建公开主机名，服务选择 `http://127.0.0.1:8188`，Compose 对应 `PORT=127.0.0.1:8188`。若 cloudflared 在另一个容器中，请使用隔离网络内的服务名。
2. 设置 `NONO_PUBLIC_URL=https://example.com`、`NODESK_PUBLIC_URL=https://example.com/nodesk`，保持 Passkey 的 RP ID 和 HTTPS 来源一致。将示例域名替换为实际域名。
3. 仅在网关能确认请求来自受信代理时启用 `GATEWAY_TRUST_FORWARDED_HEADERS=true`。按网关看到的地址填写 `GATEWAY_TRUSTED_PROXY_ADDRESSES`。若经过 Nginx，让它只信任 cloudflared 或 [Cloudflare 公布的 IP](https://www.cloudflare.com/ips/)，从 CF-Connecting-IP 还原地址并覆盖 X-Forwarded-For。客户端不得直接访问源站应用端口。
4. 对动态 HTML、用户地址、API、MCP 和 OAuth 绕过共享缓存，只对带版本号的静态文件启用长期缓存。登录和注册按真实访客 IP 限速。不要在 `/mcp`、`/oauth/*`、`/.well-known/oauth-*` 上插入浏览器挑战页面。代理访问日志省略授权查询串和令牌。
5. 先用测试域名确认根页、NoDesk、两个账号、匿名请求和私密空间的隔离。完成备份和恢复演练后再切换正式 DNS，保留原入口和记录以便恢复。

## 验收

```sh
npm run test:gateway
curl -i https://example.com/readyz
curl -i https://example.com/.well-known/oauth-authorization-server
curl -i https://example.com/.well-known/oauth-protected-resource/mcp
curl -i https://example.com/mcp
```

就绪检查与两份元数据应返回 200，未授权 MCP 应返回 401 并携带 WWW-Authenticate。连续使用不同会话请求同一地址，确认没有共享缓存命中。用 [MCP 指南](bookmark-mcp.md) 验证真实回调、收藏和撤销。Tunnel 中断时只恢复之前的路由，避免回写旧数据副本。
