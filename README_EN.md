# NoNo

[简体中文](README.md) · [English](README_EN.md)

<p align="center"><img src="design/icons/nono-duo-512.png" width="96" height="96" alt="NoNo"></p>

NoNo is a self-hosted personal workspace for bookmarks, publishing, personal assets including domains, and GitHub Stars under one domain. It is intended for individuals and small groups of trusted users.

## Products and entry points

| Product | Path | Capabilities | Identity and storage |
| --- | --- | --- | --- |
| **NoNo** | `/`, `/admin` | Public navigation, folders, bookmarks, search, import/export, trash, link checks | NoNo accounts; PostgreSQL |
| **NoDesk** | `/nodesk` | Articles, images, projects, links, snippets, schedules, home workspace | NoNo administrator session for editing; file volume |
| **NoMoney** | `/nomoney` | Phone cards, subscriptions, accounts, domains (RDAP/TLS checks), expenses, expiry reminders | NoNo administrator sign-in; SQLite |
| **NoStar** | `/nostar` | GitHub Stars sync, categories, search, README, releases, AI analysis | NoNo session; PostgreSQL |
| **Chrome extension** | Popup and context menu | Capture the current page, organize with AI, save bookmarks | Dedicated NoNo API Token |
| **Android app** | APK ([apps/android](apps/android/README.md)) | NoDesk, NoMoney, NoStar and bookmarks on the phone; save links via the system share sheet | NoNo sign-in |

NoNo supports passwords, Passkeys, session management, scoped API Tokens, and site/folder access passwords. NoNo and NoStar support OpenAI/Claude-compatible providers; analysis content is sent to the configured provider.

Current navigation:

- **Bookmarks** combines bookmark and folder management; search covers every folder (server-side trigram matching, including CJK substrings). The homepage opens the NoTab named nono (case-insensitive) or the first NoTab if there is no match. Hold “All” to organize, then tap a NoTab to switch or drag it to reorder.
- **Bookmark health filters** combine the last recorded link status with a tag and search terms across folders. Filtering does not visit any links. Run a health check to retest selected bookmarks, or all visible results if none are selected. Clear filters to return to the original folder. Choose “Ignore” on a failed check to stop checking a bookmark and keep it in place. To resume checks, select “Ignored” and choose “Resume”.
- **Today** in NoDesk and the NoNo dashboard let administrators filter for pending work and open bookmark issues, the most urgent renewals, and unread releases. Bookmark issues include broken, timed-out or invalid links with health checks enabled. Regular users see only their own bookmark summary.
- **Renewals due** in NoMoney groups overdue items and those due today, in 1–7 days or in 8–30 days. Narrow the list by asset type, name or due date. Opening it never triggers a renewal.
- **Releases** in NoStar lets you switch between all and unread releases. Opening the unread list keeps your sources, pre-release preference and search filters, and leaves read status unchanged.
- **Account settings** contains passwords, Passkeys, API Tokens, LLM configuration, and login devices. Administrators also see **Users and registration**.
- **Notification center** (NoDesk settings) lists notifications from bookmarks, NoStar, calendar, NoMoney and backups, and configures email, Telegram, Bark and webhook channels. New NoNo notifications are pushed as a digest every 5 minutes; NoMoney phone card, subscription and domain reminders go through NoNo to the administrator's channels immediately. The first start after upgrading imports the channels NoMoney used before (`NOMONEY_SMTP_*` is only read for that import).
- **NoDesk settings** contains account module backups, local downloads, WebDAV, and scheduled backups.
- **Appearance** includes Chinese/English, light/dark mode, and a reduced set of layout, typography, background, and scene controls. Same-origin apps share some browser preferences.

Separate user, LLM, Token, and folder screens have been consolidated. Music cards, clipping and Yumi (VPS management and status monitoring) are retired; Yumi's domain management moved into NoMoney, and old `/yumi` addresses redirect to NoMoney. There is no self-registration page; when an administrator enables registration, the API still creates regular users. Every app signs in through NoNo: one sign-in opens NoMoney, NoStar and the admin area; signed-out visits redirect to `/login`, and logging out of NoNo logs out everywhere. NoMoney is limited to NoNo administrators; NoStar connects GitHub after NoNo sign-in. The NoNo navigation page and NoDesk workbench stay public.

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
| `NOMONEY_INTERNAL_TOKEN` | Independent token for protected internal calls |
| `NOMONEY_ENCRYPTION_KEY` | NoMoney encryption key, 64 hexadecimal characters; generate it separately from `ENCRYPTION_KEY` |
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

Open `http://localhost:3000/setup`, supply `BOOTSTRAP_TOKEN`, and create the first administrator. Add bookmarks, configure your site and AI provider, and create a dedicated extension Token. NoMoney needs no separate account; administrators can use it right after signing in.

Registration is closed by default. Its runtime setting is stored in the database and managed through **Account settings → Users and registration**. Editing `.env` does not override saved configuration. `ALLOW_REGISTRATION` only seeds configuration when running the server directly; the current Compose file does not pass it through.

Stop with `docker compose down`. **Do not add `-v` during normal upgrades: it deletes data volumes.**

## Architecture and persistence

One application container runs the gateway, NoNo API, NoDesk, and NoMoney. NoNo serves NoStar assets and APIs. The gateway routes by path; internal service ports do not need public bindings. PostgreSQL runs in a separate container.

| Volume | Contents |
| --- | --- |
| `nono_pg18_data` | NoNo, NoStar, users, sessions, Passkeys, audit and system settings (PostgreSQL 18) |
| `nodesk_content` | NoDesk content, images and settings |
| `nomoney_data` | NoMoney SQLite database |
| `yumi_data` | Legacy Yumi SQLite database, kept only as the source for the one-time domain merge into NoMoney |
| `nono_backups` | Full backups, manifests and deployment safety snapshots |

NoMoney persists SQLite through `sql.js`. Never run multiple writers against the same data volume. The default architecture does not provide multi-node high availability.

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

`/healthz` checks liveness. `/readyz` also checks the database, NoDesk content, and NoMoney. An HTTP 200 from the homepage alone is insufficient acceptance.

Failures before public release trigger a recovery attempt. After release, arbitrary data rollback may discard new writes. To return to an earlier version, use the immutable image recorded by the deployment:

```bash
flock -n /var/lock/nono-deploy.lock npm run deploy:rollback -- \
  --dir /opt/nono --base-url http://127.0.0.1:8188 \
  --image nono-app:<git-commit>
```

`deploy:rollback` only switches images; it does not restore the database or volumes and cannot alone reverse an incompatible migration. Serialize deployment, restore, and image-rollback operations with the same `flock -n /var/lock/nono-deploy.lock`; a busy operation fails immediately. See the [Compose deployment runbook](docs/deployment/compose-verified-deploy.md).

## Backup and restore

Two backup scopes are available:

- **Account module backups** in NoDesk settings: NoNo, NoDesk, NoMoney, and NoStar; local files, WebDAV, and schedules. Jobs run in the background, so check the original job after a network interruption.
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

See [Full backup and restore](docs/deployment/full-backup-restore.md), [NoMoney migration](docs/deployment/nomoney-production-migration.md), and [Yumi merge back into NoMoney](docs/deployment/yumi-merge-back.md).

## Development and verification

Install Node.js 24.15+, npm, PostgreSQL, and the pnpm version declared in `apps/nodesk/package.json`. Root npm workspaces contain only `packages/*`; each `apps/*` project has its own lockfile.

```bash
npm run install:all
npm run prisma:generate
```

`install:all` installs strictly from four lockfile groups: the root npm workspace, NoDesk pnpm, NoMoney npm, and NoStar npm. Do not rewrite them with a different package manager.

For NoNo-only development, `npm ci` is sufficient to install its dependencies. Set `.env`'s `DATABASE_URL` to your local database and keep it consistent with `POSTGRES_PASSWORD`:

```bash
docker compose up -d postgres
node --env-file=.env node_modules/prisma/build/index.js migrate dev --config packages/server/prisma.config.ts
PORT=3000 node --env-file=.env --import tsx packages/server/src/server.ts
```

In another terminal, run `npm run dev:web` and open `http://localhost:5173`. Vite proxies API calls to `127.0.0.1:3000` by default. Compose's `PORT` includes a bind address; direct Node execution requires a numeric port instead. Use Compose to verify integrated NoDesk and NoMoney behavior.

| Command | Purpose |
| --- | --- |
| `npm test` | NoNo server, web and extension tests |
| `npm run test:nodesk` | NoDesk tests |
| `npm run test:nomoney` | NoMoney frontend and backend tests |
| `npm run test:nostar` | NoStar tests |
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
| NoMoney says it cannot verify sign-in | Check that NoNo is ready and `NOMONEY_INTERNAL_TOKEN` is set |
| Passkey failure | HTTPS, browser origin, RP ID, configured origin |
| AI returns fallback results | Configuration load, connection test, key, model, final service URL, private-host allowlist |
| Database connection fails after upgrade | Environment password versus the existing database role password |
| `/readyz` returns 503 | `docker compose ps` and `docker compose logs --tail=100 app postgres` |
| Missing settings screen | Account controls are consolidated in Account settings; backups are in NoDesk settings |

## Repository and documentation

```text
packages/server    NoNo/NoStar API, Prisma, authentication, backups, jobs
packages/web       NoNo Vue frontend
packages/extension Chrome extension
apps/nodesk          NoDesk Next.js content site
apps/nomoney       NoMoney Express + React
apps/nostar        NoStar React frontend
docker             Gateway and container entry
scripts            Deployment, acceptance, backups, restore, migration
tests              E2E, integration and deployment contracts
docs               Operations, design conventions and quality baselines
```

- [Shared UI contract](docs/design/ui-contract.md) · [Appearance settings](docs/design/appearance-settings.md)
- [Audit logging](docs/deployment/audit-logs.md) · [Quality baseline](docs/quality/ui-performance-baseline.md)
- [NoMoney](apps/nomoney/README.md) · [NoStar](apps/nostar/README.md)

## License and community

NoStar integrates and extends [AmintaCCCP/GithubStarsManager](https://github.com/AmintaCCCP/GithubStarsManager), retaining its [MIT license](apps/nostar/LICENSE). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for other notices. There is currently no root LICENSE granting permission to freely copy, modify, or redistribute the entire repository.

[GitHub](https://github.com/noaul/nono) · [Issues](https://github.com/noaul/nono/issues) · [Privacy](https://noaul.com/privacy) · [LINUX DO](https://linux.do/)
