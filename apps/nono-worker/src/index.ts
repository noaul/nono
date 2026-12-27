import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyCookieOptions as _FastifyCookieAugmentation } from '@fastify/cookie';
import { authRoutes } from '../../../packages/server/src/routes/auth.js';
import { passkeyRoutes } from '../../../packages/server/src/routes/passkeys.js';
import { navigationRoutes } from '../../../packages/server/src/routes/navigation.js';
import { faviconRoutes } from '../../../packages/server/src/routes/favicon.js';
import { siteRoutes } from '../../../packages/server/src/routes/admin/site.js';
import { folderRoutes } from '../../../packages/server/src/routes/admin/folders.js';
import { linkRoutes } from '../../../packages/server/src/routes/admin/links.js';
import { trashRoutes } from '../../../packages/server/src/routes/admin/trash.js';
import { bookmarkRoutes } from '../../../packages/server/src/routes/admin/bookmarks.js';
import { tokenRoutes } from '../../../packages/server/src/routes/admin/tokens.js';
import { shareRoutes } from '../../../packages/server/src/routes/admin/shares.js';
import { bookmarkExportRoutes } from '../../../packages/server/src/routes/admin/bookmark-export.js';
import { userRoutes } from '../../../packages/server/src/routes/admin/users.js';
import { accountRoutes } from '../../../packages/server/src/routes/admin/account.js';
import { backupRoutes } from '../../../packages/server/src/routes/admin/backups.js';
import { backupCenterRoutes } from '../../../packages/server/src/routes/admin/backup-center.js';
import { notificationRoutes } from '../../../packages/server/src/routes/admin/notifications.js';
import { notificationChannelRoutes } from '../../../packages/server/src/routes/admin/notification-channels.js';
import { overviewRoutes } from '../../../packages/server/src/routes/admin/overview.js';
import { auditRoutes } from '../../../packages/server/src/routes/admin/audit.js';
import { metaRoutes } from '../../../packages/server/src/routes/admin/meta.js';
import { aiRoutes } from '../../../packages/server/src/routes/ai.js';
import { nodeskRoutes } from '../../../packages/server/src/routes/nodesk.js';
import { mcpRoutes } from '../../../packages/server/src/routes/mcp.js';
import { mobileBookmarkRoutes } from '../../../packages/server/src/routes/mobile/bookmarks.js';
import { mobileDeviceRoutes } from '../../../packages/server/src/routes/mobile/devices.js';
import { mobileNotificationRoutes } from '../../../packages/server/src/routes/mobile/notifications.js';
import { mobileAppLinkRoutes } from '../../../packages/server/src/routes/mobile/app-links.js';
import { responsePlugin, sendError, sendOk } from '../../../packages/server/src/plugins/responses.js';
import { registerAuditHooks } from '../../../packages/server/src/plugins/audit.js';
import { defaultWebAuthnService } from '../../../packages/server/src/services/webauthn.service.js';
import { createAuditLogService } from '../../../packages/server/src/services/audit.service.js';
import { createBackupCenterService } from '../../../packages/server/src/services/backup-center.service.js';
import { createBackupAutomationService } from '../../../packages/server/src/services/backup-automation.service.js';
import { createBookmarkExportService } from '../../../packages/server/src/services/bookmark-export.service.js';
import { BackupOperationGate, gateBackupService } from '../../../packages/server/src/services/backup-jobs.service.js';
import { createNotificationService } from '../../../packages/server/src/services/notification.service.js';
import { createNotificationDispatcher } from '../../../packages/server/src/services/notification-dispatch.service.js';
import { createMobileDeviceService } from '../../../packages/server/src/services/mobile-devices.service.js';
import { createMobilePushOutbox } from '../../../packages/server/src/services/mobile-push-outbox.service.js';
import { checkLinksHealth, listBrokenLinks } from '../../../packages/server/src/services/link-health.service.js';
import { isLinkHealthCheckEnabled } from '../../../packages/server/src/utils/site-settings.js';
import { BookmarkToolError } from '../../../packages/server/src/services/mcp/bookmark-access.js';
import type { AppServices, ReadinessChecks } from '../../../packages/server/src/types.js';
import { WebRouter } from './runtime/web-router.js';
import {
  workerFetchPublicResource,
  workerRequestSafeResource,
  workerResolvePublicAddress,
  WorkerLlmClient,
} from './runtime/fetch-safe-requester.js';
import { createD1Repository } from './storage/d1-repository.js';
import { createD1PrismaCompat } from './storage/d1-prisma-compat.js';
import { createD1MobileStore } from './storage/d1-mobile-store.js';
import {
  isAllowedNodeskFile,
  nodeskContentTypeFor,
  normalizeNodeskLogicalPath,
  R2NodeskContentStore,
} from './storage/r2-nodesk-store.js';
import {
  createCloudflareBackupModuleAdapters,
  createCloudflareBackupService,
  createR2BackupJobService,
} from './storage/r2-backup-center.js';

export interface Env {
  DB: D1Database;
  NODESK_BUCKET: R2Bucket;
  BACKUP_BUCKET?: R2Bucket;
  ASSETS?: Fetcher;
  NODESK?: Fetcher;
  SESSION_SECRET?: string;
  BOOTSTRAP_TOKEN?: string;
  ENCRYPTION_KEY?: string;
  NONO_PUBLIC_URL?: string;
  WEBAUTHN_RP_ID?: string;
  WEBAUTHN_RP_NAME?: string;
  WEBAUTHN_ORIGIN?: string;
  PRIVATE_OUTBOUND_HOSTS?: string;
  CORS_ORIGIN?: string;
  NONO_BUILD_COMMIT?: string;
  MCP_GOOGLE_CLIENT_ID?: string;
  MCP_GOOGLE_CLIENT_SECRET?: string;
  MCP_GOOGLE_REDIRECT_URI?: string;
  ANDROID_RELEASE_SHA256_FINGERPRINTS?: string;
  REGISTRATION_RELAY_URL?: string;
  REGISTRATION_RELAY_TOKEN?: string;
  REGISTRATION_FROM?: string;
  RETIRED_NOMONEY_REDIRECT_URL?: string;
  RETIRED_NOSTAR_REDIRECT_URL?: string;
  TZ?: string;
}

interface RequestContext {
  env: Env;
  requestOrigin: string;
}

function validSecrets(env: Env): boolean {
  return (env.SESSION_SECRET?.trim().length ?? 0) >= 32
    && /^[0-9a-fA-F]{64}$/.test(env.ENCRYPTION_KEY ?? '')
    && (env.BOOTSTRAP_TOKEN?.trim().length ?? 0) >= 24;
}

const envStorage = new AsyncLocalStorage<RequestContext>();

function currentCtx(): RequestContext {
  const ctx = envStorage.getStore();
  if (!ctx) throw new Error('Cloudflare Worker request context is missing');
  return ctx;
}

function currentEnv(): Env {
  return currentCtx().env;
}

function parseHostList(value: string | undefined): string[] {
  return (value || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
}

function resolveOrigin(env: Env, fallback: string): string {
  const raw = env.WEBAUTHN_ORIGIN || env.NONO_PUBLIC_URL;
  if (raw) {
    try {
      return new URL(raw).origin;
    } catch {
      // Fall back to request origin when invalid.
    }
  }
  return fallback;
}

function resolveEncryptionKey(env: Env): string {
  const value = env.ENCRYPTION_KEY || '';
  if (!/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error('ENCRYPTION_KEY must be 64 hexadecimal characters');
  }
  return value;
}

function syncProcessEnv(env: Env) {
  // Disable local disk cache in favicon route on Cloudflare Workers.
  process.env.NONO_FAVICON_CACHE_DIR = '';
  const forwardKeys = [
    'MCP_GOOGLE_CLIENT_ID',
    'MCP_GOOGLE_CLIENT_SECRET',
    'MCP_GOOGLE_REDIRECT_URI',
    'CORS_ORIGIN',
    'ANDROID_RELEASE_SHA256_FINGERPRINTS',
    'REGISTRATION_RELAY_URL',
    'REGISTRATION_RELAY_TOKEN',
    'REGISTRATION_FROM',
    'NONO_PUBLIC_URL',
    'TZ',
  ] as const;
  for (const key of forwardKeys) {
    const val = env[key];
    if (val !== undefined) process.env[key] = val;
    else delete process.env[key];
  }
}

interface WorkerAppInstance {
  router: WebRouter;
  services: AppServices;
}

let cachedApp: WorkerAppInstance | null = null;
let cachedAppKey = '';

function workerAppCacheKey(env: Env, effectiveOrigin: string): string {
  return JSON.stringify([
    effectiveOrigin,
    env.ENCRYPTION_KEY || '',
    env.PRIVATE_OUTBOUND_HOSTS || '',
    env.NONO_BUILD_COMMIT || '',
    env.ANDROID_RELEASE_SHA256_FINGERPRINTS || '',
    env.MCP_GOOGLE_CLIENT_ID || '',
    env.MCP_GOOGLE_CLIENT_SECRET || '',
    env.MCP_GOOGLE_REDIRECT_URI || '',
    env.TZ || 'Asia/Shanghai',
  ]);
}

async function getWorkerApp(env: Env, requestOrigin: string): Promise<WorkerAppInstance> {
  const effectiveOrigin = resolveOrigin(env, requestOrigin);
  const appKey = workerAppCacheKey(env, effectiveOrigin);
  if (cachedApp && cachedAppKey === appKey) {
    return cachedApp;
  }

  const getDb = () => currentEnv().DB;
  const getNodeskBucket = () => currentEnv().NODESK_BUCKET;
  const getBackupBucket = () => currentEnv().BACKUP_BUCKET ?? currentEnv().NODESK_BUCKET;

  const repo = createD1Repository(getDb);
  const prisma = createD1PrismaCompat(getDb);
  const nodeskStore = new R2NodeskContentStore(getNodeskBucket);
  const mobileStore = createD1MobileStore(getDb);

  const backupOperationGate = new BackupOperationGate();
  const backupJobService = createR2BackupJobService({ getDb, getBucket: getBackupBucket });
  const encryptionKey = resolveEncryptionKey(env);
  const privateOutboundHosts = parseHostList(env.PRIVATE_OUTBOUND_HOSTS);

  const backupCenterService = gateBackupService(
    createBackupCenterService({
      repo,
      encryptionKey,
      sourceCommit: env.NONO_BUILD_COMMIT || 'cloudflare-worker',
      adapters: createCloudflareBackupModuleAdapters({ getDb, nodeskStore }),
      request: workerRequestSafeResource,
      allowPrivateHosts: privateOutboundHosts,
    }),
    backupOperationGate,
    ['backupToWebDav', 'restoreWebDavBatch', 'createLocalBackup', 'restoreLocalBackup', 'removeWebDavBatch', 'saveWebDavConfig', 'testWebDavConnection'],
  );

  const backupService = gateBackupService(
    createCloudflareBackupService({
      getDb,
      getBucket: getBackupBucket,
      backupCenter: backupCenterService,
      sourceCommit: env.NONO_BUILD_COMMIT || 'cloudflare-worker',
    }),
    backupOperationGate,
    ['create', 'restore', 'remove', 'verify'],
  );

  const backupAutomationService = gateBackupService(
    createBackupAutomationService({ repo, backupService }),
    backupOperationGate,
    ['runNow', 'runDue', 'update'],
  );

  const bookmarkExportService = gateBackupService(
    createBookmarkExportService({ repo, backupCenter: backupCenterService }),
    backupOperationGate,
    ['runNow', 'runDue', 'update'],
  );

  const auditLogService = createAuditLogService(repo);
  const notificationService = createNotificationService({
    prisma,
    nodeskReader: async (user) => {
      const [content, site] = await Promise.all([
        nodeskStore.readPublicJson('site').catch(() => null),
        repo.getSite(user.id).catch(() => null),
      ]);
      const legacy = (content as { calendarEvents?: unknown } | null)?.calendarEvents;
      const planner = (site?.settings.nodeskPlanner as { events?: unknown } | undefined)?.events;
      return { calendarEvents: [...(Array.isArray(planner) ? planner : []), ...(Array.isArray(legacy) ? legacy : [])] };
    },
    backupService,
    backupAutomationService,
    timeZone: env.TZ || 'Asia/Shanghai',
  });

  const notificationDispatcher = createNotificationDispatcher({
    prisma,
    notificationService,
    delivery: {
      encryptionKey,
      safeRequester: workerRequestSafeResource,
      publicAddressResolver: workerResolvePublicAddress,
      privateOutboundHosts,
    },
    publicUrl: effectiveOrigin,
    listBrokenLinks: (userId) => listBrokenLinks(repo, userId),
  });

  const mobileDevices = createMobileDeviceService({ store: mobileStore, encryptionKey });
  const mobilePushOutbox = createMobilePushOutbox({ store: mobileStore, devices: mobileDevices });

  const readinessCheck = async (): Promise<ReadinessChecks> => {
    const [d1, nodesk] = await Promise.allSettled([
      getDb().prepare('SELECT 1 AS ok').first(),
      nodeskStore.readPublicJson('site'),
    ]);
    return {
      postgres: d1.status === 'fulfilled',
      nodesk: nodesk.status === 'fulfilled',
    };
  };

  const services: AppServices = {
    prisma,
    repo,
    get sessionSecret() {
      return currentEnv().SESSION_SECRET!;
    },
    get bootstrapToken() {
      return currentEnv().BOOTSTRAP_TOKEN || '';
    },
    get encryptionKey() {
      return resolveEncryptionKey(currentEnv());
    },
    nodeskContentDir: '',
    nodeskStore,
    async runInSpaceLock(context, work) {
      const space = await repo.getSpace(context);
      if (!space || space.archivedAt) {
        throw new BookmarkToolError('SPACE_NOT_FOUND', 'The authorized space is unavailable.');
      }
      return work(repo, space);
    },
    llmClient: new WorkerLlmClient(workerRequestSafeResource),
    publicFetcher: workerFetchPublicResource,
    publicAddressResolver: workerResolvePublicAddress,
    safeRequester: workerRequestSafeResource,
    get privateOutboundHosts() {
      return parseHostList(currentEnv().PRIVATE_OUTBOUND_HOSTS);
    },
    webAuthn: defaultWebAuthnService,
    get webAuthnRpName() {
      return currentEnv().WEBAUTHN_RP_NAME || 'NoNo';
    },
    get webAuthnRpId() {
      return currentEnv().WEBAUTHN_RP_ID || null;
    },
    get webAuthnOrigin() {
      return resolveOrigin(currentEnv(), currentCtx().requestOrigin);
    },
    backupService,
    backupAutomationService,
    backupCenterService,
    bookmarkExportService,
    backupJobService,
    backupOperationGate,
    auditLogService,
    notificationService,
    notificationDispatcher,
    mobileStore,
    mobileDevices,
    mobilePushOutbox,
    readinessCheck,
  };

  const router = new WebRouter();
  const app = router.asFastify();

  await responsePlugin(app);

  // Security headers, CORS, and CSRF/Origin protection mirroring `packages/server/src/app.ts`.
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');

    const reqOrigin = request.headers.origin;
    if (reqOrigin) {
      const allowedOrigins = new Set(
        (currentEnv().CORS_ORIGIN || '')
          .split(',')
          .map((o) => o.trim())
          .filter(Boolean),
      );
      const isExtension = /^chrome-extension:\/\/[a-p]{32}$/.test(reqOrigin);
      const isSameOrigin = reqOrigin === resolveOrigin(currentEnv(), currentCtx().requestOrigin);
      const isPublicOAuthDiscovery = request.url.startsWith('/.well-known/oauth-');
      if (isSameOrigin || isExtension || allowedOrigins.has(reqOrigin)) {
        reply.header('Access-Control-Allow-Origin', reqOrigin);
        reply.header('Access-Control-Allow-Credentials', 'true');
        reply.header('Vary', 'Origin');
      } else if (isPublicOAuthDiscovery) {
        reply.header('Access-Control-Allow-Origin', '*');
      }
      if (request.method === 'OPTIONS') {
        reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Space-Id, X-NoNo-Locale, Idempotency-Key, MCP-Protocol-Version');
        return reply.status(204).send();
      }
    }

    if (!request.url.startsWith('/api/')) return;
    const unsafeMethod = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method);
    const bearerRequest = /^Bearer\s+/i.test(request.headers.authorization || '');
    const extensionOrigin = /^chrome-extension:\/\/[a-p]{32}$/.test(request.headers.origin || '');
    if (extensionOrigin && !bearerRequest && request.cookies.nono_session) {
      return sendError(reply, 403, 'Browser sessions are not accepted from extension origins');
    }
    if (unsafeMethod && !bearerRequest && request.cookies.nono_session) {
      const env = currentEnv();
      const explicitOrigin = Boolean(env.WEBAUTHN_ORIGIN || env.NONO_PUBLIC_URL);
      const expectedOrigin = resolveOrigin(env, currentCtx().requestOrigin);
      if (explicitOrigin ? request.headers.origin !== expectedOrigin : Boolean(request.headers.origin && request.headers.origin !== expectedOrigin)) {
        return sendError(reply, 403, 'Request origin is not allowed');
      }
      if (request.headers['sec-fetch-site'] === 'cross-site') {
        return sendError(reply, 403, 'Cross-site request blocked');
      }
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    if (request.url.startsWith('/api/') && !reply.hasHeader('cache-control')) {
      reply.header('Cache-Control', 'no-store');
    }
    return payload;
  });

  registerAuditHooks(app, services);

  // Health & readiness probes (compatible with `scripts/accept-deployment.mjs`).
  const sendLive = async (_request: unknown, reply: Parameters<typeof sendOk>[0]) => sendOk(reply, { ok: true, runtime: 'cloudflare-workers-d1' });
  app.get('/livez', sendLive);
  app.get('/healthz', sendLive);
  app.get('/api/health', async (_request, reply) => {
    const checks = await readinessCheck();
    const ok = Object.values(checks).every(Boolean);
    if (!ok) reply.status(503);
    return reply.send({ code: ok ? 0 : 503, status: ok ? 'ok' : 'degraded', runtime: 'cloudflare-workers-d1', data: { ok, checks }, message: ok ? '' : 'Service is not ready' });
  });
  app.get('/readyz', async (_request, reply) => {
    const checks = await readinessCheck();
    const ok = Object.values(checks).every(Boolean);
    if (!ok) reply.status(503);
    return reply.send({ code: ok ? 0 : 503, data: { ok, checks }, message: ok ? '' : 'Service is not ready' });
  });

  // Register ALL main-site NoNo routes with 100% contract parity.
  await app.register(async (child) => mcpRoutes(child, services));
  await authRoutes(app, services);
  await passkeyRoutes(app, services);
  await navigationRoutes(app, services);
  await faviconRoutes(app, services);
  await siteRoutes(app, services);
  await folderRoutes(app, services);
  await linkRoutes(app, services);
  await trashRoutes(app, services);
  await mobileBookmarkRoutes(app, services);
  await bookmarkRoutes(app, services);
  await tokenRoutes(app, services);
  await shareRoutes(app, services);
  await bookmarkExportRoutes(app, services);
  await userRoutes(app, services);
  await accountRoutes(app, services);
  await backupRoutes(app, services);
  await backupCenterRoutes(app, services);
  await notificationRoutes(app, services);
  await notificationChannelRoutes(app, services);
  await mobileDeviceRoutes(app, services);
  await mobileNotificationRoutes(app, services);
  await mobileAppLinkRoutes(app);
  await overviewRoutes(app, services);
  await auditRoutes(app, services);
  await metaRoutes(app, services);
  await aiRoutes(app, services);
  await nodeskRoutes(app, services);

  cachedApp = { router, services };
  cachedAppKey = appKey;
  return cachedApp;
}

const RETIRED_PRODUCT_RE = /^\/(?:clipper|nostar|nomoney|yumi)(?:\/|$)/i;
const RETIRED_API_RE = /^\/api\/(?:internal|nostar|nomoney|yumi)(?:\/|$)/i;
const RETIRED_NODESK_RE = /^\/(?:blogs?|nodesk\/(?:blogs?|write|rss\.xml))(?:\/|$)/i;
const BACKEND_PATH_RE = /^\/(?:livez|healthz|readyz|api|mcp|oauth|\.well-known)(?:\/|$)/i;
const AVATAR_IMAGE_RE = /^\/images\/avatar-[a-f0-9]{64}\.webp$/i;
const NODESK_PUBLIC_PREFIXES = ['/images/', '/live2d/', '/music/'] as const;
const NODESK_PUBLIC_FILES = new Set(['/favicon.png', '/manifest.json']);
const STATIC_EXT_RE = /\.[a-z0-9]{1,8}$/i;

const RETIRED_REDIRECT_SITES = new Map<string, { envKey: 'RETIRED_NOMONEY_REDIRECT_URL' | 'RETIRED_NOSTAR_REDIRECT_URL'; home: string }>([
  ['nomoney', { envKey: 'RETIRED_NOMONEY_REDIRECT_URL', home: 'https://money.noaul.com/' }],
  ['yumi', { envKey: 'RETIRED_NOMONEY_REDIRECT_URL', home: 'https://money.noaul.com/' }],
  ['nostar', { envKey: 'RETIRED_NOSTAR_REDIRECT_URL', home: 'https://stars.noaul.com/' }],
]);

function checkRetiredResponse(request: Request, pathname: string, env: Env): Response | null {
  const lower = pathname.toLowerCase();
  if (RETIRED_API_RE.test(lower) || RETIRED_NODESK_RE.test(lower)) {
    return Response.json({ code: 404, data: null, message: 'Not found' }, { status: 404 });
  }
  if (!RETIRED_PRODUCT_RE.test(lower)) return null;

  const [root, section, ...rest] = lower.split(/[\\/]+/).filter(Boolean);
  const site = RETIRED_REDIRECT_SITES.get(root);
  if (site) {
    const acceptsHtml = (request.headers.get('accept') || '').split(',').some((range) => {
      const [type, ...parameters] = range.trim().toLowerCase().split(';');
      return type.trim() === 'text/html' && !parameters.some((param) => /^q\s*=\s*0(?:\.0*)?$/.test(param.trim()));
    });
    const destination = request.headers.get('sec-fetch-dest');
    if (
      (request.method === 'GET' || request.method === 'HEAD')
      && acceptsHtml
      && (!destination || destination === 'document' || destination === 'iframe')
      && !['api', 'internal', 'assets', 'static', 'fonts', 'images', '_next'].includes(section || '')
      && ![section, ...rest].some((segment) => segment?.includes('.'))
      && env[site.envKey] === site.home
    ) {
      return new Response(null, {
        status: 302,
        headers: {
          location: site.home,
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        },
      });
    }
  }
  return Response.json({ code: 404, data: null, message: 'Not found' }, { status: 404 });
}

function loginRedirectLocation(request: Request, pathname: string, url: URL): string | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  if (!(request.headers.get('accept') || '').includes('text/html')) return null;
  if (pathname !== '/admin' && !pathname.startsWith('/admin/')) return null;
  if (pathname.startsWith('/admin/api/') || pathname.startsWith('/admin/assets/')) return null;
  if (/(?:^|;\s*)nono_session=[^;]+/.test(request.headers.get('cookie') || '')) return null;
  return `/login?next=${encodeURIComponent(url.pathname + url.search)}`;
}

async function tryServeNodeskR2PublicAsset(request: Request, pathname: string, env: Env): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const relPath = pathname.startsWith('/nodesk/') ? pathname.slice('/nodesk'.length) : pathname;
  if (!relPath.startsWith('/images/') && relPath !== '/favicon.png') return null;
  let normalized: string;
  try {
    normalized = normalizeNodeskLogicalPath(`public${relPath}`);
  } catch {
    return null;
  }
  if (!isAllowedNodeskFile(normalized)) return null;

  const obj = await env.NODESK_BUCKET.get(`nodesk/${normalized}`);
  if (!obj) return null;

  const contentType = obj.httpMetadata?.contentType || nodeskContentTypeFor(normalized);
  const headers = new Headers({
    'content-type': contentType,
    'x-content-type-options': 'nosniff',
    'cache-control': AVATAR_IMAGE_RE.test(relPath) ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
  });
  if (contentType.toLowerCase().includes('svg')) {
    headers.set('content-security-policy', "default-src 'none'; sandbox");
  }
  if (obj.etag) headers.set('etag', obj.etag);
  return new Response(request.method === 'HEAD' ? null : obj.body, { status: 200, headers });
}

function applySpaSecurityHeaders(response: Response, isHtml: boolean): Response {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (isHtml) {
    headers.set('Cache-Control', 'no-store');
    headers.set(
      'Content-Security-Policy',
      "default-src 'self'; base-uri 'self'; connect-src 'self'; font-src 'self' https: data:; form-action 'self'; frame-ancestors 'none'; img-src 'self' https: http: data: blob:; object-src 'none'; script-src 'self' https://challenges.cloudflare.com; frame-src 'self' https://challenges.cloudflare.com; script-src-attr 'none'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:",
    );
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function runScheduledMaintenance(env: Env) {
  const origin = resolveOrigin(env, 'https://localhost');
  syncProcessEnv(env);
  await envStorage.run({ env, requestOrigin: origin }, async () => {
    const { services } = await getWorkerApp(env, origin);
    const now = new Date();
    const nowIso = now.toISOString();

    // 1. Clean up expired sessions, challenges, OAuth grants, registration codes, backup jobs (including R2 artifacts), and mobile push records.
    const backupJobCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const expiredArtifacts = await env.DB
      .prepare('SELECT artifact_key FROM backup_jobs WHERE created_at < ? AND artifact_key IS NOT NULL')
      .bind(backupJobCutoff)
      .all<{ artifact_key: string }>();
    const backupBucket = env.BACKUP_BUCKET ?? env.NODESK_BUCKET;
    for (const row of expiredArtifacts.results ?? []) {
      await backupBucket.delete(row.artifact_key).catch(() => undefined);
    }

    const mobileReqCutoff = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').bind(nowIso),
      env.DB.prepare('DELETE FROM webauthn_challenges WHERE expires_at <= ?').bind(nowIso),
      env.DB.prepare('DELETE FROM mcp_grants WHERE expires_at <= ?').bind(nowIso),
      env.DB.prepare('DELETE FROM registration_codes WHERE expires_at <= ?').bind(nowIso),
      env.DB.prepare('DELETE FROM backup_jobs WHERE created_at < ?').bind(backupJobCutoff),
      env.DB.prepare('DELETE FROM mobile_bookmark_requests WHERE created_at < ?').bind(mobileReqCutoff),
    ]);
    await services.mobileStore.expireAttempts(now).catch(() => undefined);
    await services.mobileStore.purgeEvents(new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)).catch(() => undefined);

    // 2. Purge trash older than 30 days & old audit logs.
    await services.repo.purgeTrashBefore(new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000));
    const auditConfig = await services.repo.getAuditConfig();
    await services.repo.deleteAuditLogsBefore(new Date(now.getTime() - auditConfig.retentionDays * 24 * 60 * 60 * 1000));

    // 3. Batched link health checks (up to 15 stalest links per Cron tick to respect Worker subrequest limits).
    // Only spaces that explicitly enabled linkHealthCheck participate (off by default).
    const staleCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const staleRows = await env.DB
      .prepare(
        `SELECT l.id, l.user_id, l.space_id, l.folder_id, l.name, l.url, l.sort_order, l.health_check_enabled, l.created_at, l.updated_at,
                s.ordinal AS space_ordinal, s.appearance_json AS space_appearance, st.settings_json AS site_settings
           FROM links l
           JOIN spaces s ON s.id = l.space_id AND s.user_id = l.user_id
           LEFT JOIN sites st ON st.user_id = s.user_id AND s.ordinal = 1
          WHERE l.health_check_enabled = 1 AND s.archived_at IS NULL
            AND (l.health_checked_at IS NULL OR l.health_checked_at < ?)
          ORDER BY COALESCE(l.health_checked_at, '') ASC, l.id ASC
          LIMIT 40`,
      )
      .bind(staleCutoff)
      .all<Record<string, unknown>>();

    const bySpace = new Map<string, { userId: number; spaceId: number; links: Array<Parameters<typeof checkLinksHealth>[0][number]> }>();
    let scheduledLinksCount = 0;
    for (const row of staleRows.results ?? []) {
      if (scheduledLinksCount >= 15) break;
      const ordinal = Number(row.space_ordinal ?? 0);
      let parsedSettings: Record<string, unknown> = {};
      if (ordinal === 1 && typeof row.site_settings === 'string' && row.site_settings) {
        try { parsedSettings = JSON.parse(row.site_settings) as Record<string, unknown>; } catch { parsedSettings = {}; }
      } else if (typeof row.space_appearance === 'string' && row.space_appearance) {
        try {
          const parsedAppearance = JSON.parse(row.space_appearance) as { settings?: Record<string, unknown> };
          parsedSettings = parsedAppearance?.settings && typeof parsedAppearance.settings === 'object' ? parsedAppearance.settings : {};
        } catch { parsedSettings = {}; }
      }
      if (!isLinkHealthCheckEnabled(parsedSettings)) continue;
      const key = `${row.user_id}:${row.space_id}`;
      const bucket = bySpace.get(key) ?? { userId: Number(row.user_id), spaceId: Number(row.space_id), links: [] };
      bucket.links.push({
        id: Number(row.id),
        folderId: Number(row.folder_id),
        name: String(row.name),
        url: String(row.url),
        sortOrder: Number(row.sort_order),
        healthCheckEnabled: true,
        createdAt: new Date(String(row.created_at)),
        updatedAt: new Date(String(row.updated_at)),
      });
      bySpace.set(key, bucket);
      scheduledLinksCount += 1;
    }
    for (const batch of bySpace.values()) {
      const checked = await checkLinksHealth(batch.links, workerRequestSafeResource, { concurrency: 3 });
      await services.repo.updateLinkHealth(
        { userId: batch.userId, spaceId: batch.spaceId },
        checked.results.map((item) => ({
          id: item.id,
          url: item.url,
          status: item.status,
          statusCode: item.statusCode,
          reason: item.reason,
          finalUrl: item.finalUrl,
          checkedAt: new Date(item.checkedAt),
        })),
      );
    }

    // 4. Scheduled backups, scheduled bookmark exports, and notification dispatch.
    await services.backupAutomationService.runDue().catch(() => undefined);
    await services.bookmarkExportService.runDue().catch(() => undefined);
    await services.notificationDispatcher.runDue().catch(() => undefined);
    await services.notificationDispatcher.runLinkDigests().catch(() => undefined);
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!validSecrets(env)) {
      return Response.json({ code: 503, data: null, message: 'Worker secrets are missing or invalid' }, { status: 503 });
    }
    const url = new URL(request.url);
    let pathname = url.pathname;
    try {
      pathname = decodeURIComponent(pathname);
    } catch {
      return Response.json({ code: 400, data: null, message: 'Invalid path' }, { status: 400 });
    }

    // 1. Block retired product, internal API, and retired NoDesk routes before static assets or SPA fallback.
    const retiredRes = checkRetiredResponse(request, pathname, env);
    if (retiredRes) return retiredRes;

    // 2. Mirror Docker gateway fast-path login redirect for unauthenticated `/admin` page loads.
    const loginRedirect = loginRedirectLocation(request, pathname, url);
    if (loginRedirect) {
      return new Response(null, {
        status: 302,
        headers: { location: loginRedirect, 'cache-control': 'no-store' },
      });
    }

    // 3. Route backend API, MCP, OAuth, health probes, and versioned avatar images to NoNo backend.
    const isOAuthConsentPage = pathname === '/oauth/consent' && (request.method === 'GET' || request.method === 'HEAD');
    const isBackendRoute = !isOAuthConsentPage && (BACKEND_PATH_RE.test(pathname) || AVATAR_IMAGE_RE.test(pathname));

    if (isBackendRoute) {
      syncProcessEnv(env);
      return envStorage.run({ env, requestOrigin: url.origin }, async () => {
        const { router } = await getWorkerApp(env, url.origin);
        return router.handle(request);
      });
    }

    // 4. Serve R2-persisted NoDesk images/favicon first (both `/images/*` and `/nodesk/images/*`),
    //    then forward `/nodesk/*` and root NoDesk public assets (`/images/*`, `/live2d/*`, `/music/*`,
    //    `/favicon.png`, `/manifest.json`) to companion NoDesk OpenNext Worker via Service Binding.
    const isNodeskPath = pathname === '/nodesk' || pathname.startsWith('/nodesk/');
    const isRootNodeskPublic = NODESK_PUBLIC_FILES.has(pathname) || NODESK_PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
    if (isNodeskPath || isRootNodeskPublic) {
      const r2Asset = await tryServeNodeskR2PublicAsset(request, pathname, env);
      if (r2Asset) return r2Asset;
      if (env.NODESK) {
        if (isRootNodeskPublic) {
          const rewritten = new URL(url.toString());
          rewritten.pathname = `/nodesk${url.pathname}`;
          return env.NODESK.fetch(new Request(rewritten.toString(), request));
        }
        return env.NODESK.fetch(request);
      }
      if (isNodeskPath) {
        return Response.json(
          { code: 503, data: null, message: 'NoDesk Worker service binding (NODESK) is not configured' },
          { status: 503 },
        );
      }
      return Response.json({ code: 404, data: null, message: 'Not found' }, { status: 404 });
    }

    // 5. Serve Vue SPA static assets from Cloudflare Workers Static Assets (`env.ASSETS`).
    if (env.ASSETS && (request.method === 'GET' || request.method === 'HEAD')) {
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.status !== 404) {
        const contentType = assetRes.headers.get('content-type') || '';
        return applySpaSecurityHeaders(assetRes, contentType.includes('text/html'));
      }
      // Static file with an extension under `/assets/` stays 404; SPA routes fall back to `/index.html`.
      if (!pathname.startsWith('/assets/') && !STATIC_EXT_RE.test(pathname)) {
        const indexUrl = new URL('/index.html', url.origin);
        const indexRes = await env.ASSETS.fetch(new Request(indexUrl.toString(), { method: request.method, headers: request.headers }));
        if (indexRes.ok) {
          return applySpaSecurityHeaders(indexRes, true);
        }
      }
    }

    return Response.json({ code: 404, data: null, message: 'Not found' }, { status: 404 });
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (!validSecrets(env)) throw new Error('Worker secrets are missing or invalid');
    ctx.waitUntil(runScheduledMaintenance(env));
  },
};
