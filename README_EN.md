# NoNo

[简体中文](README.md) · [English](README_EN.md)

<p align="center"><img src="design/icons/nono-duo-512.png" width="96" height="96" alt="NoNo"></p>

NoNo hosts multi-user bookmark navigation and NoDesk. The platform owner manages users, groups, attributes, membership plans, registration, login methods and permissions at `/admin`. Everyone manages personal content at `/dashboard`. VIP membership grants no platform privileges.

The root page uses the owner's selected home space. Other owner spaces use short paths such as `/work` or `/2` when available. Existing usernames, aliases and system routes take precedence, and links with the owner's username still work. `/alice` opens Alice's default space. `/alice/1`, `/alice/2` and `/alice/work` open specific spaces. Create, switch and archive spaces at `/dashboard/spaces`. New spaces start blank and private. Public spaces show bookmarks only through explicitly public folder paths. Existing sites retain legacy visibility.

Connect a remote client to `https://your-domain/mcp` via OAuth. Choose one space and grant read, save or organize permissions. Revoke connections at `/dashboard/connections`. See the [MCP guide](docs/deployment/bookmark-mcp.md), [Cloudflare guide](docs/deployment/cloudflare-tunnel.md) and [Cloudflare validation plan](docs/superpowers/plans/2026-12-24-cloudflare-validation.md).

## Quick start

Use Docker Compose for the integrated product. Install Docker Engine, Compose v2, and Git. Images use Node.js 24 and PostgreSQL 18.

```bash
git clone https://github.com/noaul/nono.git
cd nono
cp .env.example .env
```

Replace every `replace-with-*` value in `.env`. Generate independent secrets, for example by running `openssl rand -hex 32` separately for each secret.

| Variable | Purpose |
| --- | --- |
| `POSTGRES_PASSWORD` | Database password; hexadecimal avoids connection URL escaping issues |
| `SESSION_SECRET` | NoNo session secret, at least 32 characters |
| `BOOTSTRAP_TOKEN` | Independent token required to create the first administrator |
| `ENCRYPTION_KEY` | NoNo encryption key, 64 hexadecimal characters |
| `NONO_PUBLIC_URL` | Actual browser-facing NoNo URL |
| `NODESK_PUBLIC_URL` | Same-origin NoDesk URL, usually `https://example.com/nodesk` |
| `PORT` | Compose binding, default `127.0.0.1:3000` |

For a local HTTP trial, use `NONO_PUBLIC_URL=http://localhost:3000`, `NODESK_PUBLIC_URL=http://localhost:3000/nodesk`. Production should use HTTPS.

When upgrading, rename `BLOG_PUBLIC_URL` and `BLOG_NAVIGATION_URL` in the deployment environment to `NODESK_PUBLIC_URL` and `NODESK_NAVIGATION_URL`, keeping their values. Source and runtime paths are now `apps/nodesk` and `/app/nodesk`. Articles, writing, RSS, and `/blog` redirects are retired. Existing friend content is copied to its new paths; historical articles remain in the data volume.

```bash
docker compose up -d --build
docker compose ps
curl --fail http://127.0.0.1:3000/readyz
```

Open `http://localhost:3000/setup`, supply `BOOTSTRAP_TOKEN`, and create the first administrator. Add bookmarks, configure your site and AI provider, and create a dedicated extension Token.

Registration is off by default. The owner can enable it at `/admin/registration` and configure sign-in at `/admin/login`.

Stop with `docker compose down`. **Do not add `-v` during normal upgrades: it deletes data volumes.**

## Architecture and persistence

The application container runs the gateway, NoNo API and NoDesk. PostgreSQL runs separately.

| Volume | Contents |
| --- | --- |
| `nono_pg18_data` | NoNo, users, sessions, Passkeys, audit and system settings (PostgreSQL 18) |
| `nodesk_content` | NoDesk content, images and settings |
| `nono_backups` | Full backups, manifests and deployment safety snapshots |


Keep encryption keys with your recovery materials: changing them makes existing encrypted data unreadable. Changing session secrets invalidates existing logins. Editing the PostgreSQL password in `.env` does not change the role password inside an existing database volume.

## Production deployment and upgrades

Keep the repository in a controlled directory such as `/opt/nono` and preserve the server's `.env`. Bind application and database ports to loopback and provide public HTTPS through a reverse proxy. Public URLs must match the actual domain; Passkeys also require the correct `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGIN`.

Use the quick-start Compose command for the first installation. For upgrades, use the backup-and-acceptance deployment script. The host needs Node.js 22+ and `flock`. This example assumes `PORT=127.0.0.1:8188`:

```bash
cd /opt/nono
flock -n /var/lock/nono-deploy.lock node scripts/deploy-compose.mjs \
  --dir /opt/nono --base-url http://127.0.0.1:8188
```

The script fast-forwards from `origin/main` by default. Add `--skip-pull` for an already verified local commit. Images are identified by Git commit; commit the source and confirm a clean working tree before deployment.

The script checks pending migrations, builds the image, stops application writers, creates and verifies a full safety snapshot, accepts the candidate on an isolated port, switches to the normal port under maintenance, and then opens ingress. The old version stays available during the build; switching may briefly cause connection failures or HTTP 503. Destructive migrations are blocked until their SQL and recovery plan have been reviewed. The script also refuses a PostgreSQL major change; upgrade from 16 to 18 with `npm run deploy:postgres-18` as described in the [PostgreSQL 18 upgrade runbook](docs/deployment/postgres-18-upgrade.md).

Validate a running deployment:

```bash
node scripts/accept-deployment.mjs --base-url http://127.0.0.1:8188
docker compose ps
```

`/healthz` checks liveness. `/readyz` also checks the database, and NoDesk content. An HTTP 200 from the homepage alone is insufficient acceptance.

Failures before public release trigger a recovery attempt. After release, arbitrary data rollback may discard new writes. To return to an earlier version, use the immutable image recorded by the deployment:

```bash
flock -n /var/lock/nono-deploy.lock npm run deploy:rollback -- \
  --dir /opt/nono --base-url http://127.0.0.1:8188 \
  --image nono-app:<git-commit>
```

`deploy:rollback` only switches images; it does not restore the database or volumes and cannot alone reverse an incompatible migration. Serialize deployment, restore, and image-rollback operations with the same `flock -n /var/lock/nono-deploy.lock`; a busy operation fails immediately. See the [Compose deployment runbook](docs/deployment/compose-verified-deploy.md).

## Using Cloudflare

For the full site, keep Docker Compose, PostgreSQL and the NoDesk volume. Cloudflare currently proxies `noaul.com` to OpenResty at the origin, which forwards requests to the application gateway. [Cloudflare Tunnel](docs/deployment/cloudflare-tunnel.md) is an optional alternative that keeps the same data and sign-in URL.

| Goal | Where to start |
| --- | --- |
| Check a live site | Run `node scripts/accept-deployment.mjs --base-url https://example.com` with your public origin. Follow the guide to check short links, caching and MCP authorization separately. |
| Test the bookmark API | The [Workers + D1 prototype](apps/nono-worker/README.md) runs locally in Miniflare. Its D1 binding is a placeholder and the main web app is not connected. |
| Test NoDesk | The [OpenNext build](apps/nodesk/README.md) produces a Worker bundle. Sign-in, content editing, backups and notifications still need the same-origin NoNo API. |

The [validation plan](docs/superpowers/plans/2026-12-24-cloudflare-validation.md) covers account isolation, Chinese search, concurrent writes, costs and rollback using a separate test domain and synthetic data.

## Backup and restore

Two backup scopes are available:

- The NoDesk settings page supports local and WebDAV module backups. Use the matching historical image to restore v1–v3 full archives. This version can only list them.
- **Full disaster recovery backups** on the server: PostgreSQL and all application data volumes, including accounts and sessions.

```bash
npm run backup:create
npm run backup:list
npm run backup:verify -- --id BACKUP_ID
npm run backup:drill -- --id BACKUP_ID
```

Drills use temporary databases and directories. Actual restoration overwrites production data and must share the deployment lock:

```bash
flock -n /var/lock/nono-deploy.lock npm run backup:restore -- \
  --dir /opt/nono --base-url http://127.0.0.1:8188 \
  --id BACKUP_ID --confirm BACKUP_ID
```

Full archives are not additionally encrypted and do not contain `.env`, certificates, or reverse-proxy configuration. Preserve keys separately and copy encrypted backups off-host. Deployment safety snapshots live in the backup volume's `deployment-safety` subdirectory, outside ordinary retention.

[Full backup and restore](docs/deployment/full-backup-restore.md)

## Development and verification

Install Node.js 24.15+, npm, PostgreSQL, and the pnpm version declared in `apps/nodesk/package.json`. Root npm workspaces contain only `packages/*`.

```bash
npm run install:all
npm run prisma:generate
```

`install:all` installs the npm workspaces and NoDesk. The optional Worker has a separate npm lockfile. Follow the [prototype guide](apps/nono-worker/README.md) to install, test and audit it independently.

For NoNo-only development, `npm ci` is sufficient to install its dependencies. Set `.env`'s `DATABASE_URL` to your local database and keep it consistent with `POSTGRES_PASSWORD`:

```bash
docker compose up -d postgres
node --env-file=.env node_modules/prisma/build/index.js migrate dev --config packages/server/prisma.config.ts
PORT=3000 node --env-file=.env --import tsx packages/server/src/server.ts
```

In another terminal, run `npm run dev:web` and open `http://localhost:5173`. Vite proxies API calls to `127.0.0.1:3000` by default. Compose's `PORT` includes a bind address; direct Node execution requires a numeric port instead. Use Compose to verify integrated NoDesk behavior.

| Command | Purpose |
| --- | --- |
| `npm test` | NoNo server, web and extension tests |
| `npm run test:nodesk` | NoDesk tests |
| `npm run test:gateway` | Gateway, deployment, backup and restore contracts |
| `npm run build:all` | All product builds |
| `npm run test:e2e` | Desktop and mobile Playwright tests |
| `npm run audit:all` | Dependency audits |
| `npm run verify:all` | Tests, type checks, builds, E2E, audits and extension packaging |

Run `npm run test:e2e:install` before the first browser test. Mocked-API E2E tests do not replace real database integration tests or deployment acceptance.

## Chrome extension

```bash
npm run build -w packages/extension
npm run package:extension
```

Enable Developer mode in `chrome://extensions/` and load `packages/extension/dist`. Create a dedicated Token in NoNo account settings, then configure the service origin and Token in the extension. Public origins must use HTTPS.

The extension reads the current page only after user action and requests service access for the exact configured origin. Use separate expiring Tokens per device with `bookmarks:read`, `bookmarks:write`, and `ai:analyze` scopes.

See [Extension documentation](packages/extension/README.md) and [Store publishing](packages/extension/CHROME_WEB_STORE.md).

## Security and operational boundaries

- Browser sessions use HttpOnly cookies and expire 30 days after sign-in. The server checks permissions, resource ownership, and cross-site write origins. Sessions and API Tokens are stored as hashes.
- Outbound requests restrict private addresses and validate redirect destinations. Cross-origin redirects cannot replay sensitive request bodies. Configure final AI/WebDAV URLs where possible.
- `PRIVATE_OUTBOUND_HOSTS` relaxes restrictions for named hosts; allow only required hosts under your control.
- Forwarded headers are untrusted by default. Enabling `GATEWAY_TRUST_FORWARDED_HEADERS` also requires a trusted proxy address configuration.
- Protect `.env`, the Docker socket, backups, and logs. Do not expose PostgreSQL or unencrypted management endpoints publicly.
- Maintain secrets, audit dependencies, and rehearse off-host recovery. Do not commit credentials, database copies, or real user data.

Gateway variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `GATEWAY_TRUST_FORWARDED_HEADERS` | `false` | Trust forwarded headers received by the gateway |
| `GATEWAY_TRUSTED_PROXY_ADDRESSES` | Empty | Comma-separated proxy IPs/CIDRs allowed to send forwarded headers |
| `GATEWAY_UPSTREAM_TIMEOUT_MS` | `30000` | Maximum wait for an internal app response; timeouts return `504` |

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Missing Compose variables | `.env`, placeholder values, bootstrap token |
| Passkey failure | HTTPS, browser origin, RP ID, configured origin |
| AI returns fallback results | Configuration load, connection test, key, model, final service URL, private-host allowlist |
| Database connection fails after upgrade | Environment password versus the existing database role password |
| `/readyz` returns 503 | `docker compose ps` and `docker compose logs --tail=100 app postgres` |
| Missing settings screen | Account controls are consolidated in Account settings; backups are in NoDesk settings |

## Repository and documentation

```text
packages/server    NoNo API, Prisma, authentication, backups, jobs
packages/web       NoNo Vue frontend
packages/extension Chrome extension
apps/nodesk        NoDesk Next.js workspace
apps/nono-worker   Cloudflare Workers + D1 bookmark API prototype
docker             Gateway and container entry
scripts            Deployment, acceptance, backups, restore, migration
tests              E2E, integration and deployment contracts
docs               Operations, design conventions and quality baselines
```

- [Shared UI contract](docs/design/ui-contract.md) · [Appearance settings](docs/design/appearance-settings.md)
- [Audit logging](docs/deployment/audit-logs.md) · [Quality baseline](docs/quality/ui-performance-baseline.md)

## License and community

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The repository has no root license. Check each component’s license before redistribution.


[GitHub](https://github.com/noaul/nono) · [Issues](https://github.com/noaul/nono/issues) · [Privacy](https://noaul.com/privacy) · [LINUX DO](https://linux.do/)
