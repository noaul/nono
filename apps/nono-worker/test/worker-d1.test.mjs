import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';
import { convertPostgresExportToD1, collectNodeskFiles, reconcileD1Database } from '../../../scripts/migrate-to-cloudflare.mjs';

const scryptAsync = promisify(scryptCallback);
async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const key = await scryptAsync(password, salt, 64);
  return `${salt}:${key.toString('hex')}`;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(ROOT, '../..');
const WORKER_SCRIPT = path.join(ROOT, 'dist/index.js');
const MIGRATION_SQL = fs.readFileSync(path.join(ROOT, 'migrations/0001_init.sql'), 'utf8');
const WEB_INDEX_HTML = fs.existsSync(path.join(REPO_ROOT, 'packages/web/dist/index.html'))
  ? fs.readFileSync(path.join(REPO_ROOT, 'packages/web/dist/index.html'), 'utf8')
  : '<!doctype html><html><body><div id="app">NoNo SPA</div></body></html>';

const TEST_ORIGIN = 'https://nono.example';
const BOOTSTRAP_TOKEN = 'bootstrap-token-for-cloudflare-worker-tests-123456';
const SESSION_SECRET = 'session-secret-for-cloudflare-worker-tests-1234567890';
const ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

async function applySqlScript(db, sql) {
  const statements = sql
    .replace(/^--.*$/gm, '')
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const stmt of statements) {
    await db.prepare(stmt).run();
  }
}

async function createTestWorker(omitSecret, extraEnv = {}) {
  const mockAssetsModule = `
    const INDEX = ${JSON.stringify(WEB_INDEX_HTML)};
    export default {
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/index.html') {
          return new Response(INDEX, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
        }
        if (url.pathname === '/assets/app.js') {
          return new Response('console.log("nono");', { status: 200, headers: { 'content-type': 'application/javascript' } });
        }
        return new Response('Not found', { status: 404 });
      }
    };
  `;

  const mockNodeskModule = `
    export default {
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/nodesk/images/nodesk-ambient-wallpaper.png') {
          const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
          return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        return new Response(JSON.stringify({ nodesk: true, path: url.pathname, cookie: request.headers.get('cookie') || '' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
    };
  `;

  const mf = new Miniflare({
    workers: [
      {
        config: {
          name: 'nono-worker',
          compatibilityDate: '2026-12-01',
          compatibilityFlags: ['nodejs_compat'],
          manifest: {
            mainModule: 'index.js',
            modules: {
              'index.js': { type: 'esm', contents: fs.readFileSync(WORKER_SCRIPT, 'utf8') },
            },
          },
          exports: {
            WriteCoordinator: { type: 'durable-object', storage: 'sqlite' },
            RequestBudget: { type: 'durable-object', storage: 'sqlite' },
          },
          env: {
            WRITES: { type: 'durable-object', worker: 'nono-worker', exportName: 'WriteCoordinator' },
            RATE_LIMITS: { type: 'durable-object', worker: 'nono-worker', exportName: 'RequestBudget' },
            DB: { type: 'd1', id: 'nono-worker-test-db', name: 'nono-worker-test-db' },
            NODESK_BUCKET: { type: 'r2', name: 'nono-nodesk-test' },
            BACKUP_BUCKET: { type: 'r2', name: 'nono-backups-test' },
            ASSETS: { type: 'worker', worker: 'mock-assets' },
            NODESK: { type: 'worker', worker: 'mock-nodesk' },
            NONO_PUBLIC_URL: { type: 'text', value: TEST_ORIGIN },
            WEBAUTHN_ORIGIN: { type: 'text', value: TEST_ORIGIN },
            WEBAUTHN_RP_ID: { type: 'text', value: 'nono.example' },
            BOOTSTRAP_TOKEN: { type: 'text', value: BOOTSTRAP_TOKEN },
            SESSION_SECRET: { type: 'text', value: SESSION_SECRET },
            ENCRYPTION_KEY: { type: 'text', value: ENCRYPTION_KEY },
            ...(omitSecret ? { [omitSecret]: { type: 'text', value: '' } } : {}),
            ...Object.fromEntries(Object.entries(extraEnv).map(([k, v]) => [k, { type: 'text', value: String(v) }])),
          },
        },
      },
      {
        config: {
          name: 'mock-assets',
          compatibilityDate: '2026-12-01',
          manifest: {
            mainModule: 'assets.js',
            modules: { 'assets.js': { type: 'esm', contents: mockAssetsModule } },
          },
        },
      },
      {
        config: {
          name: 'mock-nodesk',
          compatibilityDate: '2026-12-01',
          manifest: {
            mainModule: 'nodesk.js',
            modules: { 'nodesk.js': { type: 'esm', contents: mockNodeskModule } },
          },
        },
      },
    ],
  });

  const db = await mf.getD1Database('DB');
  await applySqlScript(db, MIGRATION_SQL);

  async function req(
    urlPath,
    {
      method = 'GET',
      body,
      rawBody,
      contentType,
      cookie,
      token,
      spaceId,
      origin = TEST_ORIGIN,
      headers: extraHeaders = {},
      baseUrl = TEST_ORIGIN,
    } = {},
  ) {
    const headers = { ...extraHeaders };
    if (body !== undefined && !headers['content-type']) headers['content-type'] = contentType || 'application/json';
    if (rawBody !== undefined && contentType) headers['content-type'] = contentType;
    if (cookie) headers.cookie = cookie;
    if (token) headers.authorization = `Bearer ${token}`;
    if (spaceId !== undefined) headers['x-space-id'] = String(spaceId);
    if (origin !== null && !['GET', 'HEAD'].includes(method.toUpperCase()) && !headers.origin) {
      headers.origin = origin;
    }

    const started = performance.now();
    const res = await mf.dispatchFetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      redirect: 'manual',
      body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const elapsedMs = performance.now() - started;
    const text = await res.text();
    let jsonBody = null;
    try {
      jsonBody = JSON.parse(text);
    } catch {
      jsonBody = null;
    }
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    const sessionHeader = setCookies.find((c) => c.startsWith('nono_session='));
    const sessionCookie = sessionHeader ? sessionHeader.split(';')[0] : null;
    return {
      status: res.status,
      headers: res.headers,
      setCookies,
      sessionCookie,
      text,
      json: jsonBody,
      data: jsonBody && typeof jsonBody === 'object' && 'data' in jsonBody ? jsonBody.data : null,
      elapsedMs,
    };
  }

  return { mf, db, req };
}

test('Cloudflare Worker: SPA assets, NoDesk binding, retired routes, HTTPS Secure cookies, bootstrap & CSRF', async () => {
  const { mf, req } = await createTestWorker();
  try {
    // 1. Health & readiness
    const ready = await req('/readyz');
    assert.equal(ready.status, 200);
    assert.equal(ready.data.ok, true);
    assert.equal(ready.data.checks.postgres, true);
    assert.equal(ready.data.checks.nodesk, true);

    const apiHealth = await req('/api/health');
    assert.equal(apiHealth.status, 200);
    assert.equal(apiHealth.json.status, 'ok');

    // 2. SPA serving + CSP + retired routes blocked
    const spaHome = await req('/');
    assert.equal(spaHome.status, 200);
    assert.match(spaHome.headers.get('content-type') || '', /text\/html/);
    assert.ok(spaHome.headers.get('content-security-policy'));

    const spaRoute = await req('/dashboard/links');
    assert.equal(spaRoute.status, 200);
    assert.match(spaRoute.headers.get('content-type') || '', /text\/html/);

    const staticAsset = await req('/assets/app.js');
    assert.equal(staticAsset.status, 200);
    assert.match(staticAsset.text, /console\.log/);

    for (const retired of [
      '/clipper',
      '/nomoney/api/readyz',
      '/nostar/',
      '/yumi/domains',
      '/api/internal/status',
      '/api/nostar/repositories',
      '/blog',
      '/blogs/post-1',
      '/nodesk/blog',
      '/nodesk/blogs/post-1',
      '/nodesk/write',
      '/nodesk/rss.xml',
    ]) {
      const r = await req(retired);
      assert.equal(r.status, 404, `Expected ${retired} to return 404`);
    }

    // Unauthenticated HTML navigation to /admin redirects to /login?next=...
    const adminRedirect = await req('/admin/links?tab=1', { headers: { accept: 'text/html' } });
    assert.equal(adminRedirect.status, 302);
    assert.equal(adminRedirect.headers.get('location'), '/login?next=%2Fadmin%2Flinks%3Ftab%3D1');

    // 3. NoDesk Service Binding forwards same-origin request & cookies, plus root public asset prefixes
    const nodeskRes = await req('/nodesk', { cookie: 'nono_session=test123' });
    assert.equal(nodeskRes.status, 200);
    assert.equal(nodeskRes.json.nodesk, true);
    assert.equal(nodeskRes.json.cookie, 'nono_session=test123');

    const rootWallpaper = await req('/images/nodesk-ambient-wallpaper.png');
    assert.equal(rootWallpaper.status, 200);
    assert.equal(rootWallpaper.headers.get('content-type'), 'image/png');

    const rootLive2d = await req('/live2d/model.json');
    assert.equal(rootLive2d.status, 200);
    assert.equal(rootLive2d.json.path, '/nodesk/live2d/model.json');

    const rootManifest = await req('/manifest.json');
    assert.equal(rootManifest.status, 200);
    assert.equal(rootManifest.json.path, '/nodesk/manifest.json');

    // 4. Bootstrap token protection & HTTPS Secure cookies
    const badSetup = await req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'owner', email: 'owner@example.com', displayName: 'Owner', password: 'Password123!', bootstrapToken: 'wrong' },
    });
    assert.equal(badSetup.status, 403);

    const setup = await req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'owner', email: 'owner@example.com', displayName: 'Owner', password: 'Password123!', bootstrapToken: BOOTSTRAP_TOKEN },
    });
    assert.equal(setup.status, 200);
    assert.equal(setup.data.user.isOwner, true);
    assert.ok(setup.sessionCookie);
    assert.match(setup.setCookies[0], /Secure/i);
    assert.match(setup.setCookies[0], /HttpOnly/i);
    assert.match(setup.setCookies[0], /SameSite=Lax/i);

    // Second setup must fail with 409
    const secondSetup = await req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'owner2', email: 'owner2@example.com', displayName: 'Owner2', password: 'Password123!', bootstrapToken: BOOTSTRAP_TOKEN },
    });
    assert.equal(secondSetup.status, 409);

    // 5. CSRF / Origin checks on cookie-authenticated writes
    const evilOrigin = await req('/api/admin/spaces', {
      method: 'POST',
      cookie: setup.sessionCookie,
      origin: 'https://evil.example',
      body: { name: 'Evil', slug: 'evil' },
    });
    assert.equal(evilOrigin.status, 403);

    const missingOrigin = await req('/api/admin/spaces', {
      method: 'POST',
      cookie: setup.sessionCookie,
      origin: null,
      body: { name: 'MissingOrigin', slug: 'missing-origin' },
    });
    assert.equal(missingOrigin.status, 403);

    // Authenticated HTML request to /admin serves SPA instead of redirecting
    const adminAuthed = await req('/admin/links', { cookie: setup.sessionCookie, headers: { accept: 'text/html' } });
    assert.equal(adminAuthed.status, 200);
    assert.match(adminAuthed.headers.get('content-type') || '', /text\/html/);

    const crossSite = await req('/api/admin/spaces', {
      method: 'POST',
      cookie: setup.sessionCookie,
      headers: { 'sec-fetch-site': 'cross-site' },
      body: { name: 'Cross', slug: 'cross' },
    });
    assert.equal(crossSite.status, 403);

    const extCookie = await req('/api/admin/folders', {
      method: 'GET',
      cookie: setup.sessionCookie,
      headers: { origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    });
    assert.equal(extCookie.status, 403);

    // Logout sets Secure & Max-Age=0
    const logout = await req('/api/auth/logout', { method: 'POST', cookie: setup.sessionCookie });
    assert.equal(logout.status, 200);
    assert.match(logout.setCookies[0], /Secure/i);
    assert.match(logout.setCookies[0], /Max-Age=0/i);
  } finally {
    await mf.dispose();
  }
});

test('Cloudflare Worker: Multi-user isolation, owner root short URLs, archived space lock & atomic restore quota', async () => {
  const { mf, req } = await createTestWorker();
  try {
    // Setup owner & open registration
    const setup = await req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'nono', email: 'nono@example.com', displayName: 'Site Owner', password: 'Password123!', bootstrapToken: BOOTSTRAP_TOKEN },
    });
    const ownerCookie = setup.sessionCookie;
    const openReg = await req('/api/admin/config', {
      method: 'PUT',
      cookie: ownerCookie,
      body: { allowRegistration: true },
    });
    assert.equal(openReg.status, 200);

    // Uppercase username rejected (400); concurrent registration of same username -> exactly 1 succeeds (200 + 409)
    const upperReg = await req('/api/auth/register', { method: 'POST', body: { username: 'Alice', email: 'alice0@example.com', password: 'Password123!' } });
    assert.equal(upperReg.status, 400);
    const [r1, r2] = await Promise.all([
      req('/api/auth/register', { method: 'POST', body: { username: 'alice', email: 'alice1@example.com', password: 'Password123!' } }),
      req('/api/auth/register', { method: 'POST', body: { username: 'alice', email: 'alice2@example.com', password: 'Password123!' } }),
    ]);
    assert.deepEqual([r1.status, r2.status].sort((a, b) => a - b), [200, 409]);

    const aliceLogin = await req('/api/auth/login', { method: 'POST', body: { username: 'alice', password: 'Password123!' } });
    assert.equal(aliceLogin.status, 200);
    const aliceCookie = aliceLogin.sessionCookie;

    // Platform console rejects non-admin user
    assert.equal((await req('/api/admin/users', { cookie: aliceCookie })).status, 403);

    // Owner creates public 'work' space -> accessible at both /api/navigation/work and /api/navigation/nono?space=work
    const workSpace = await req('/api/admin/spaces', {
      method: 'POST',
      cookie: ownerCookie,
      body: { name: 'Work', slug: 'work' },
    });
    assert.equal(workSpace.status, 200);
    await req(`/api/admin/spaces/${workSpace.data.id}`, {
      method: 'PATCH',
      cookie: ownerCookie,
      body: { visibility: 'public', listed: true },
    });

    const navShort = await req('/api/navigation/work');
    const navFull = await req('/api/navigation/nono?space=work');
    assert.equal(navShort.status, 200);
    assert.equal(navFull.status, 200);
    assert.equal(navShort.data.space.id, workSpace.data.id);
    assert.equal(navFull.data.space.id, workSpace.data.id);
    assert.equal(navShort.data.space.path, '/work');
    assert.match(navShort.headers.get('cache-control') || '', /private,\s*no-store/i);

    // Owner cannot create a space conflicting with existing username 'alice'
    const conflictSpace = await req('/api/admin/spaces', {
      method: 'POST',
      cookie: ownerCookie,
      body: { name: 'Conflict', slug: 'alice' },
    });
    assert.equal(conflictSpace.status, 409);

    // Alice's private default space returns 404 to anonymous & owner
    assert.equal((await req('/api/navigation/alice')).status, 404);
    assert.equal((await req('/api/navigation/alice', { cookie: ownerCookie })).status, 404);
    assert.equal((await req('/api/navigation/alice', { cookie: aliceCookie })).status, 200);

    // Archived space protection + atomic concurrent unarchive with 1 quota slot left
    // Standard plan default space limit is 3. Alice already has space #1.
    const sp2 = await req('/api/admin/spaces', { method: 'POST', cookie: aliceCookie, body: { name: 'S2', slug: 's2' } });
    const sp3 = await req('/api/admin/spaces', { method: 'POST', cookie: aliceCookie, body: { name: 'S3', slug: 's3' } });
    assert.equal(sp2.status, 200);
    assert.equal(sp3.status, 200);

    // Archive both S2 and S3, then create S4 so 2 active spaces exist (1 slot remaining under quota 3)
    assert.equal((await req(`/api/admin/spaces/${sp2.data.id}`, { method: 'PATCH', cookie: aliceCookie, body: { archived: true } })).status, 200);
    assert.equal((await req(`/api/admin/spaces/${sp3.data.id}`, { method: 'PATCH', cookie: aliceCookie, body: { archived: true } })).status, 200);

    // Modifying archived space without unarchiving is rejected (404)
    const mutateArchived = await req(`/api/admin/spaces/${sp2.data.id}`, {
      method: 'PATCH',
      cookie: aliceCookie,
      body: { name: 'Renamed While Archived' },
    });
    assert.equal(mutateArchived.status, 404);

    // Adding bookmark to archived space is rejected (404)
    const addToArchived = await req('/api/admin/links', {
      method: 'POST',
      cookie: aliceCookie,
      spaceId: sp2.data.id,
      body: { name: 'No', url: 'https://example.com/nope' },
    });
    assert.equal(addToArchived.status, 404);

    const sp4 = await req('/api/admin/spaces', { method: 'POST', cookie: aliceCookie, body: { name: 'S4', slug: 's4' } });
    assert.equal(sp4.status, 200);

    // Now Alice has 2 active spaces (limit 3 -> 1 free slot). Concurrently unarchive S2 and S3 -> exactly 1 succeeds, 1 gets 409!
    const [u2, u3] = await Promise.all([
      req(`/api/admin/spaces/${sp2.data.id}`, { method: 'PATCH', cookie: aliceCookie, body: { archived: false } }),
      req(`/api/admin/spaces/${sp3.data.id}`, { method: 'PATCH', cookie: aliceCookie, body: { archived: false } }),
    ]);
    assert.deepEqual([u2.status, u3.status].sort((a, b) => a - b), [200, 409]);

    const finalSpaces = await req('/api/admin/spaces', { cookie: aliceCookie });
    const activeCount = finalSpaces.data.items.filter((s) => !s.archived).length;
    assert.equal(activeCount, 3);
  } finally {
    await mf.dispose();
  }
});

test('Cloudflare Worker: Full bookmark CRUD, FTS5 CJK search, trash, shares, HTML import/export & concurrent quota', async () => {
  const { mf, req } = await createTestWorker();
  try {
    const setup = await req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'nono', email: 'nono@example.com', displayName: 'Owner', password: 'Password123!', bootstrapToken: BOOTSTRAP_TOKEN },
    });
    const cookie = setup.sessionCookie;
    const ownerId = setup.data.user.id;

    // Create folder, save CJK + mixed bookmarks, search with FTS5
    const folder = await req('/api/admin/folders', {
      method: 'POST',
      cookie,
      body: { name: '技术资料', visibility: 'public' },
    });
    assert.equal(folder.status, 200);

    const link1 = await req('/api/admin/links', {
      method: 'POST',
      cookie,
      body: {
        folderId: folder.data.id,
        name: 'Cloudflare 边缘数据库 D1 中文检索指南',
        nameMode: 'manual',
        url: 'https://developers.cloudflare.com/d1/',
        description: '面向中文检索与边缘计算的无服务器 SQLite',
        tags: ['Cloudflare', '数据库'],
      },
    });
    assert.equal(link1.status, 200);

    const cjkSearch = await req('/api/admin/links/search?q=' + encodeURIComponent('中文检索'), { cookie });
    assert.equal(cjkSearch.status, 200);
    assert.equal(cjkSearch.data.items.length, 1);
    assert.equal(cjkSearch.data.items[0].id, link1.data.id);

    const mixedSearch = await req('/api/admin/links/search?q=' + encodeURIComponent('边缘数据库 D1'), { cookie });
    assert.equal(mixedSearch.status, 200);
    assert.equal(mixedSearch.data.items.length, 1);

    // Tags list & rename
    const tags = await req('/api/admin/tags', { cookie });
    assert.equal(tags.status, 200);
    assert.equal(tags.data.length, 2);

    // Folder share + anonymous read via /api/share/:token
    const share = await req(`/api/admin/folders/${folder.data.id}/shares`, { method: 'POST', cookie, body: {} });
    assert.equal(share.status, 200);
    const shareToken = share.data.path.replace(/^\/s\//, '');
    const publicShare = await req(`/api/share/${shareToken}`);
    assert.equal(publicShare.status, 200);
    assert.equal(publicShare.data.links.length, 1);

    // Trash delete + cursor list + restore
    assert.equal((await req(`/api/admin/links/${link1.data.id}`, { method: 'DELETE', cookie })).status, 200);
    const trash = await req('/api/admin/trash', { cookie });
    assert.equal(trash.status, 200);
    assert.equal(trash.data.total, 1);
    const restored = await req(`/api/admin/trash/${trash.data.items[0].id}/restore`, { method: 'POST', cookie, body: {} });
    assert.equal(restored.status, 200);

    // HTML export & import
    const exportedHtml = await req('/api/admin/bookmarks/export', { cookie });
    assert.equal(exportedHtml.status, 200);
    assert.match(exportedHtml.text, /NETSCAPE-Bookmark-file-1/);

    const imported = await req('/api/admin/bookmarks/import', {
      method: 'POST',
      cookie,
      body: {
        html: '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><H3>Imported</H3><DL><DT><A HREF="https://example.org/imported">Imported Site</A></DL></DL>',
      },
    });
    assert.equal(imported.status, 200);
    assert.equal(imported.data.addedLinks, 1);

    // Concurrent quota cap: owner currently has 2 bookmarks. Cap owner quota to 4 (2 slots left), send 8 concurrent creates -> 2 succeed, 6 get 409!
    await req(`/api/admin/users/${ownerId}`, {
      method: 'PUT',
      cookie,
      body: { quotaOverrides: { bookmarks: 4 } },
    });
    const burst = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        req('/api/admin/links', {
          method: 'POST',
          cookie,
          body: { folderId: folder.data.id, name: `Burst ${idx}`, url: `https://burst.example/${idx}` },
        }),
      ),
    );
    const okCount = burst.filter((r) => r.status === 200).length;
    const quotaCount = burst.filter((r) => r.status === 409).length;
    assert.equal(okCount, 2);
    assert.equal(quotaCount, 6);
  } finally {
    await mf.dispose();
  }
});

test('Cloudflare Worker: Full OAuth 2.1 PKCE + 12 MCP tools + personal MCP tokens', async () => {
  const { mf, req } = await createTestWorker();
  try {
    const setup = await req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'nono', email: 'nono@example.com', displayName: 'Owner', password: 'Password123!', bootstrapToken: BOOTSTRAP_TOKEN },
    });
    const cookie = setup.sessionCookie;
    const spacesRes = await req('/api/admin/spaces', { cookie });
    const spaceId = spacesRes.data.items[0].id;

    // OAuth discovery metadata & 401 WWW-Authenticate on unauthenticated /mcp
    const prMeta = await req('/.well-known/oauth-protected-resource/mcp');
    assert.equal(prMeta.status, 200);
    assert.equal(prMeta.json.resource, `${TEST_ORIGIN}/mcp`);

    const asMeta = await req('/.well-known/oauth-authorization-server');
    assert.equal(asMeta.status, 200);
    assert.equal(asMeta.json.token_endpoint, `${TEST_ORIGIN}/oauth/token`);

    const unauthMcp = await req('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'initialize' } });
    assert.equal(unauthMcp.status, 401);
    assert.match(unauthMcp.headers.get('www-authenticate') || '', /resource_metadata=/);

    // Dynamic client registration (ChatGPT redirect) + PKCE S256 consent + token exchange
    const redirectUri = 'https://chatgpt.com/connector_platform_oauth_redirect';
    const dcr = await req('/oauth/register', {
      method: 'POST',
      body: { redirect_uris: [redirectUri], token_endpoint_auth_method: 'none' },
    });
    assert.equal(dcr.status, 201);
    const clientId = dcr.json.client_id;

    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const authParams = {
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge_method: 'S256',
      code_challenge: challenge,
      state: 'xyz',
      resource: `${TEST_ORIGIN}/mcp`,
      scope: 'bookmarks:read bookmarks:write bookmarks:organize',
    };

    const consent = await req('/api/mcp/consent', {
      method: 'POST',
      cookie,
      body: {
        params: authParams,
        spaceId,
        allowed: ['bookmarks:read', 'bookmarks:write', 'bookmarks:organize'],
      },
    });
    assert.equal(consent.status, 200);
    const code = new URL(consent.data.redirect).searchParams.get('code');
    assert.ok(code);

    const tokenRes = await req('/oauth/token', {
      method: 'POST',
      rawBody: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        code,
        resource: `${TEST_ORIGIN}/mcp`,
      }).toString(),
      contentType: 'application/x-www-form-urlencoded',
    });
    assert.equal(tokenRes.status, 200);
    const accessToken = tokenRes.json.access_token;
    assert.ok(accessToken);

    const mcpHeaders = { accept: 'application/json, text/event-stream' };
    const listTools = await req('/mcp', {
      method: 'POST',
      token: accessToken,
      headers: mcpHeaders,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    });
    assert.equal(listTools.status, 200);
    const toolNames = listTools.json.result.tools.map((t) => t.name).sort();
    assert.equal(toolNames.length, 12);
    assert.ok(toolNames.includes('nono_create_bookmark'));
    assert.ok(toolNames.includes('nono_search_bookmarks'));
    assert.ok(toolNames.includes('nono_move_bookmarks'));

    // Call nono_create_bookmark + nono_search_bookmarks via MCP
    const createCall = await req('/mcp', {
      method: 'POST',
      token: accessToken,
      headers: mcpHeaders,
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'nono_create_bookmark',
          arguments: { url: 'https://workers.cloudflare.com/', name: 'Workers 官方文档', tags: ['cf'] },
        },
      },
    });
    assert.equal(createCall.status, 200);
    assert.equal(createCall.json.result.isError, undefined);

    // Revoke OAuth token -> immediate 401
    const revoke = await req('/oauth/revoke', {
      method: 'POST',
      rawBody: new URLSearchParams({ token: accessToken }).toString(),
      contentType: 'application/x-www-form-urlencoded',
    });
    assert.equal(revoke.status, 200);
    const afterRevoke = await req('/mcp', {
      method: 'POST',
      token: accessToken,
      headers: mcpHeaders,
      body: { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
    });
    assert.equal(afterRevoke.status, 401);

    // Personal revocable MCP device token
    const devToken = await req('/api/mcp/tokens', {
      method: 'POST',
      cookie,
      body: { name: 'Claude Desktop', scopes: ['bookmarks:read'], days: 30 },
    });
    assert.equal(devToken.status, 200);
    assert.match(devToken.data.token, /^nono_mcp_/);
    const devList = await req('/mcp', {
      method: 'POST',
      token: devToken.data.token,
      headers: mcpHeaders,
      body: { jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} },
    });
    assert.equal(devList.status, 200);
  } finally {
    await mf.dispose();
  }
});

test('Cloudflare Worker: NoDesk R2 content/images, planner, R2 Backup Center, mobile capture & Cron maintenance', async () => {
  const { mf, db, req } = await createTestWorker();
  try {
    const setup = await req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'nono', email: 'nono@example.com', displayName: 'Owner', password: 'Password123!', bootstrapToken: BOOTSTRAP_TOKEN },
    });
    const cookie = setup.sessionCookie;

    // NoDesk R2 batch write & read (JSON + WebP avatar + friend PNG + SVG share icon)
    const fakeWebp = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'binary');
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const fakeSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>', 'utf8');
    const avatarHash = createHash('sha256').update(fakeWebp).digest('hex');
    const avatarLogical = `public/images/avatar-${avatarHash}.webp`;
    const batchWrite = await req('/api/admin/nodesk/files/batch', {
      method: 'POST',
      cookie,
      body: {
        files: [
          {
            path: 'src/config/site-content.json',
            contentBase64: Buffer.from(JSON.stringify({ title: 'CF NoDesk', calendarEvents: [{ id: 'ev1', date: '2026-12-27', title: 'Private Event' }] })).toString('base64'),
          },
          { path: avatarLogical, contentBase64: fakeWebp.toString('base64') },
          { path: 'public/images/friends/friend-r2.png', contentBase64: fakePng.toString('base64') },
          { path: 'public/images/share/logo-r2.svg', contentBase64: fakeSvg.toString('base64') },
        ],
      },
    });
    assert.equal(batchWrite.status, 200);

    // Anonymous read strips private calendarEvents; owner sees them
    const anonSite = await req('/api/nodesk/content/site');
    assert.equal(anonSite.status, 200);
    assert.equal(anonSite.data.title, 'CF NoDesk');
    assert.equal(anonSite.data.calendarEvents, undefined);

    const ownerSite = await req('/api/nodesk/content/site', { cookie });
    assert.equal(ownerSite.status, 200);
    assert.equal(ownerSite.data.calendarEvents.length, 1);

    const avatarRes = await req(`/images/avatar-${avatarHash}.webp`);
    assert.equal(avatarRes.status, 200);
    assert.equal(avatarRes.headers.get('content-type'), 'image/webp');

    // Uploaded NoDesk images are served from R2 at both root `/images/*` and `/nodesk/images/*`
    const friendImgRoot = await req('/images/friends/friend-r2.png');
    assert.equal(friendImgRoot.status, 200);
    assert.equal(friendImgRoot.headers.get('content-type'), 'image/png');
    const friendImgPrefixed = await req('/nodesk/images/friends/friend-r2.png');
    assert.equal(friendImgPrefixed.status, 200);
    assert.equal(friendImgPrefixed.headers.get('content-type'), 'image/png');
    const shareSvg = await req('/images/share/logo-r2.svg');
    assert.equal(shareSvg.status, 200);
    assert.equal(shareSvg.headers.get('content-type'), 'image/svg+xml');
    assert.match(shareSvg.headers.get('content-security-policy') || '', /sandbox/i);

    // Seed nested folders, a link, and a mobile device/event/attempt to verify full local restore under foreign_keys = ON
    const parentF = await req('/api/admin/folders', { method: 'POST', cookie, body: { name: 'Parent Folder' } });
    assert.equal(parentF.status, 200);
    const childF = await req('/api/admin/folders', { method: 'POST', cookie, body: { name: 'Child Folder', parentId: parentF.data.id } });
    assert.equal(childF.status, 200);
    const backupLink = await req('/api/admin/links', {
      method: 'POST',
      cookie,
      body: { folderId: childF.data.id, name: '备份还原测试书签', url: 'https://restore.example/doc' },
    });
    assert.equal(backupLink.status, 200);
    await db.prepare(
      `INSERT INTO mobile_devices (id, user_id, session_id, installation_id, provider, registration_ciphertext, registration_hash, revoke_token_hash, enabled, app_version, last_registered_at, created_at, updated_at)
       VALUES ('dev-1', 1, NULL, 'inst-1', 'fcm', 'cipher', 'reghash', 'revhash', 1, '1.0.0', '2026-12-26T00:00:00.000Z', '2026-12-26T00:00:00.000Z', '2026-12-26T00:00:00.000Z')`,
    ).run();
    await db.prepare(
      `INSERT INTO mobile_events (id, user_id, source, event_id, severity, title, target_path, occurred_at, expires_at, created_at)
       VALUES (1, 1, 'links', 'ev-1', 'warning', 'Broken link', '/admin/links', '2026-12-26T00:00:00.000Z', '2099-01-01T00:00:00.000Z', '2026-12-26T00:00:00.000Z')`,
    ).run();
    await db.prepare(
      `INSERT INTO mobile_push_attempts (id, event_row_id, device_id, user_id, status, attempts, next_attempt_at, created_at, updated_at)
       VALUES ('att-1', 1, 'dev-1', 1, 'pending', 0, '2026-12-26T00:00:00.000Z', '2026-12-26T00:00:00.000Z', '2026-12-26T00:00:00.000Z')`,
    ).run();

    // NoDesk planner optimistic concurrency
    const planner1 = await req('/api/admin/nodesk/planner', {
      method: 'PUT',
      cookie,
      body: {
        tasks: [{ id: 't1', title: 'Migrate to CF', completed: false, createdAt: '2026-12-26T00:00:00.000Z' }],
        events: [],
        baseUpdatedAt: null,
      },
    });
    assert.equal(planner1.status, 200);
    const plannerStale = await req('/api/admin/nodesk/planner', {
      method: 'PUT',
      cookie,
      body: { tasks: [], events: [], baseUpdatedAt: null },
    });
    assert.equal(plannerStale.status, 409);

    // Backup Center local full backup -> D1 job + R2 download + restore
    const reqKey = `${Date.now()}_backup1`;
    const jobRes = await req('/api/admin/backup-center/local/all', {
      method: 'POST',
      cookie,
      headers: { 'idempotency-key': reqKey },
      body: {},
    });
    assert.equal(jobRes.status, 202);
    assert.equal(jobRes.data.status, 'completed');
    assert.equal(jobRes.data.downloadAvailable, true);

    const dlRes = await req(`/api/admin/backup-center/jobs/${jobRes.data.id}/download`, { cookie });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.json.kind, 'nono.local-backup-bundle');
    assert.ok(dlRes.json.modules.nono);
    assert.ok(dlRes.json.modules.nodesk);

    // Mutate state, then restore full local backup under strict foreign_keys = ON
    assert.equal((await req(`/api/admin/folders/${parentF.data.id}`, { method: 'DELETE', cookie })).status, 200);
    assert.equal((await req('/api/admin/links/search?q=' + encodeURIComponent('备份还原'), { cookie })).data.items.length, 0);

    const restoreRes = await req('/api/admin/backup-center/local/all/restore', {
      method: 'POST',
      cookie,
      headers: { 'idempotency-key': `${Date.now()}_restore1` },
      body: dlRes.json,
    });
    assert.equal(restoreRes.status, 202);
    assert.equal(restoreRes.data.status, 'completed', restoreRes.data.error);

    // Admin session survives restore (users UPSERT did not cascade-delete auth_sessions!) and nested folders/links/FTS5 are back
    const searchRestored = await req('/api/admin/links/search?q=' + encodeURIComponent('备份还原'), { cookie });
    assert.equal(searchRestored.status, 200);
    assert.equal(searchRestored.data.items.length, 1);
    assert.equal(searchRestored.data.items[0].name, backupLink.data.name);

    // User-scoped NoNo v2 restore leaves mobile bindings and push history untouched.
    const devAfter = await db.prepare("SELECT enabled, disabled_reason FROM mobile_devices WHERE id = 'dev-1'").first();
    assert.equal(devAfter.enabled, 1);
    assert.equal(devAfter.disabled_reason, null);
    const attAfter = await db.prepare("SELECT status, error_code FROM mobile_push_attempts WHERE id = 'att-1'").first();
    assert.equal(attAfter.status, 'pending');
    assert.equal(attAfter.error_code, null);

    // R2 Snapshot backup via /api/admin/backups
    const snap = await req('/api/admin/backups', { method: 'POST', cookie, body: {} });
    assert.equal(snap.status, 200);
    const listSnaps = await req('/api/admin/backups', { cookie });
    assert.equal(listSnaps.data.backups.length, 1);

    // Mobile idempotent capture
    const cap1 = await req('/api/mobile/bookmarks', {
      method: 'POST',
      cookie,
      body: { requestId: 'mob-req-1', url: 'https://mobile.example/article', name: 'Mobile Article' },
    });
    assert.equal(cap1.status, 200);
    const cap2 = await req('/api/mobile/bookmarks', {
      method: 'POST',
      cookie,
      body: { requestId: 'mob-req-1', url: 'https://mobile.example/article', name: 'Mobile Article' },
    });
    assert.equal(cap2.status, 200);
    assert.equal(cap2.data.id, cap1.data.id);

    // Seed expired session & expired backup job with R2 artifact, then trigger Cloudflare Cron scheduled() handler
    const backupBucket = await mf.getR2Bucket('BACKUP_BUCKET');
    await backupBucket.put('backup-jobs/old-job/test.json', '{}');
    await db
      .prepare("INSERT INTO backup_jobs (id, user_id, request_id, kind, fingerprint, status, created_at, artifact_key, artifact_filename) VALUES ('old-job', 1, '1000_old', 'local-backup', 'fp', 'completed', '2020-01-01T00:00:00.000Z', 'backup-jobs/old-job/test.json', 'test.json')")
      .run();
    await db
      .prepare("INSERT INTO auth_sessions (id, user_id, token_hash, last_seen_at, expires_at, created_at) VALUES ('exp-1', 1, 'deadbeef', '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z', '2020-01-01T00:00:00.000Z')")
      .run();
    const worker = await mf.getWorker('nono-worker');
    const sched = await worker.scheduled({ cron: '*/15 * * * *' });
    assert.equal(sched.outcome, 'ok');
    const expAfter = await db.prepare("SELECT id FROM auth_sessions WHERE id = 'exp-1'").first();
    assert.equal(expAfter, null);
    assert.equal(await backupBucket.get('backup-jobs/old-job/test.json'), null);
  } finally {
    await mf.dispose();
  }
});

test('PostgreSQL -> Cloudflare D1 + R2 migration script: idempotent import, reconciliation & scrypt login', async () => {
  const { mf, db, req } = await createTestWorker();
  try {
    const scryptHash = await hashPassword('Nc48OriginalPass123!');
    const pgExport = {
      appConfigs: [{ id: 1, allowRegistration: true, defaultRole: 'user', initializedAt: '2026-12-23T00:00:00.000Z', settings: {} }],
      users: [
        { id: 1, username: 'nono', email: 'nono@noaul.com', displayName: 'NoNo Owner', passwordHash: scryptHash, role: 'admin', isOwner: true, status: 'active', membership: 'vip' },
      ],
      sites: [
        { id: 1, userId: 1, name: 'NoNo', description: 'Migrated from nc48', slug: 'Nono', backgroundColor: '#000000', fontColor: '#ffffff' },
      ],
      spaces: [
        { id: 1, userId: 1, ordinal: 1, slug: '1', legacySlug: 'Nono', name: '主页', visibility: 'legacy', listed: true, isDefault: true, isHome: true },
        { id: 2, userId: 1, ordinal: 2, slug: 'work', name: '工作空间', visibility: 'public', listed: true, isDefault: false, isHome: false },
      ],
      folders: [
        { id: 10, userId: 1, spaceId: 1, parentId: null, name: '常用', visibility: 'public', sortOrder: 100 },
        { id: 11, userId: 1, spaceId: 1, parentId: 10, name: '子目录', visibility: 'public', sortOrder: 90 },
      ],
      links: [
        { id: 100, folderId: 11, name: '星际书签迁移验证', url: 'https://noaul.com/', description: '从 nc48 迁移到 Cloudflare D1', tags: ['迁移', 'cf'], clickCount: 42 },
      ],
      auditLogs: [
        { id: 1, actorUserId: 1, actorUsername: 'nono', actorRole: 'admin', action: 'create', resourceType: 'link', resourceId: '100', resourceLabel: '星际书签迁移验证', result: 'success', statusCode: 200, details: { source: 'nc48' } },
      ],
      mobileBookmarkRequests: [
        { id: 1, userId: 1, spaceId: 1, requestId: 'mig-req-1', contentHash: 'abc123', linkId: 100, outcome: 'created' },
      ],
      mobileDevices: [
        { id: 'mig-dev-1', userId: 1, sessionId: 'missing-session', installationId: 'inst-nc48', provider: 'fcm', registrationCiphertext: 'cipher', registrationHash: 'hash1', revokeTokenHash: 'rev1', enabled: true, appVersion: '1.2.0' },
      ],
      mobileEvents: [
        { id: 1, userId: 1, source: 'links', eventId: 'ev-nc48', severity: 'warning', title: 'Old Event', targetPath: '/admin/links', occurredAt: '2026-12-25T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z' },
      ],
      mobilePushAttempts: [
        { id: 'mig-att-1', eventRowId: 1, deviceId: 'mig-dev-1', userId: 1, status: 'pending', attempts: 0, nextAttemptAt: '2026-12-25T00:00:00.000Z' },
      ],
    };

    const converted = convertPostgresExportToD1(pgExport);
    assert.doesNotMatch(converted.sql, /PRAGMA\s+foreign_keys\s*=\s*OFF/i);
    assert.doesNotMatch(converted.sql, /INSERT\s+OR\s+REPLACE/i);

    // Apply twice under strict PRAGMA foreign_keys = ON to prove FK-safe idempotency
    await db.prepare('PRAGMA foreign_keys = ON').run();
    await applySqlScript(db, converted.sql);
    await applySqlScript(db, converted.sql);

    const check = await reconcileD1Database(db, converted.reconciliation);
    assert.equal(check.ok, true, JSON.stringify(check.mismatches));

    // Verify migrated mobile device & push attempt safety
    const migDev = await db.prepare("SELECT enabled, disabled_reason, session_id FROM mobile_devices WHERE id = 'mig-dev-1'").first();
    assert.equal(migDev.enabled, 0);
    assert.equal(migDev.disabled_reason, 'restored');
    assert.equal(migDev.session_id, null);
    const migAtt = await db.prepare("SELECT status, error_code FROM mobile_push_attempts WHERE id = 'mig-att-1'").first();
    assert.equal(migAtt.status, 'canceled');
    assert.equal(migAtt.error_code, 'restored');

    // Migrated user logs in with original nc48 scrypt password!
    const login = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'nono', password: 'Nc48OriginalPass123!' },
    });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.isOwner, true);

    // Creating new records after explicit-ID migration advances autoincrement cleanly without ID collisions
    const newFolder = await req('/api/admin/folders', { method: 'POST', cookie: login.sessionCookie, body: { name: 'Post-Migration Folder' } });
    assert.equal(newFolder.status, 200);
    assert.ok(newFolder.data.id > 11);
    const newLink = await req('/api/admin/links', {
      method: 'POST',
      cookie: login.sessionCookie,
      body: { folderId: newFolder.data.id, name: 'Post-Migration Link', url: 'https://post.example' },
    });
    assert.equal(newLink.status, 200);
    assert.ok(newLink.data.id > 100);

    // Migrated audit log is visible in admin audit API
    const auditRes = await req('/api/admin/audit', { cookie: login.sessionCookie });
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.data.items.some((item) => item.resourceLabel === '星际书签迁移验证'));

    // Legacy slug /api/navigation/Nono and owner short slug /api/navigation/work both resolve
    assert.equal((await req('/api/navigation/Nono')).status, 200);
    assert.equal((await req('/api/navigation/work')).status, 200);

    // Migrated CJK bookmark is immediately searchable via rebuilt FTS5 index!
    const search = await req('/api/admin/links/search?q=' + encodeURIComponent('星际书签'), { cookie: login.sessionCookie });
    assert.equal(search.status, 200);
    assert.equal(search.data.items.length, 1);
    assert.equal(search.data.items[0].id, 100);
    assert.equal(search.data.items[0].clickCount, 42);

    // Verify NoDesk file collector picks up real repository files
    const nodeskFiles = collectNodeskFiles(path.join(REPO_ROOT, 'apps/nodesk'));
    assert.ok(nodeskFiles.some((f) => f.logicalPath === 'src/config/site-content.json'));
  } finally {
    await mf.dispose();
  }
});

test('Worker exposes Android App Links via ANDROID_RELEASE_SHA256_FINGERPRINTS', async () => {
  const fp = 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
  const { mf, req } = await createTestWorker(undefined, { ANDROID_RELEASE_SHA256_FINGERPRINTS: fp });
  try {
    const res = await req('/.well-known/assetlinks.json');
    assert.equal(res.status, 200);
    assert.equal(res.json.length, 1);
    assert.deepEqual(res.json[0].target.sha256_cert_fingerprints, [fp]);
  } finally {
    await mf.dispose();
  }
});

test('Worker refuses setup when any required secret is empty', async () => {
  for (const secret of ['SESSION_SECRET', 'ENCRYPTION_KEY', 'BOOTSTRAP_TOKEN']) {
    const { mf, req } = await createTestWorker(secret);
    try {
      const result = await req('/api/auth/setup', { method: 'POST', body: {} });
      assert.equal(result.status, 503, secret);
    } finally {
      await mf.dispose();
    }
  }
});


test('Worker enforces per-route limits across simultaneous requests', async () => {
  const { mf, req } = await createTestWorker();
  try {
    const login = () => req('/api/auth/login', { method: 'POST', body: {} });
    const results = await Promise.all(Array.from({ length: 6 }, login));
    const limited = results.filter(r => r.status === 429);
    assert.equal(limited.length, 1);
    assert.ok(Number(limited[0].headers.get('retry-after')) > 0);
    assert.equal((await req('/api/auth/session')).status, 200);
  } finally {
    await mf.dispose();
  }
});

test('Worker blocks VPS-only actions and serializes mobile bindings', async () => {
  const { mf, req } = await createTestWorker();
  try {
    const setup = await req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'nono', email: 'nono@example.com', displayName: 'Owner', password: 'Password123!', bootstrapToken: BOOTSTRAP_TOKEN },
    });
    const cookie = setup.sessionCookie;
    assert.ok(cookie);
    for (const [path, body] of [
      ['/api/auth/email-code', { email: 'test@example.org' }],
      ['/api/admin/links/health-check', {}],
      ['/api/admin/links/health-repair', {}],
      ['/api/admin/notification-channels', { type: 'email', name: 'SMTP', config: {} }],
    ]) {
      const response = await req(path, { method: 'POST', cookie, body });
      assert.ok([403, 404, 501].includes(response.status), path + ' ' + response.status);
    }
    const register = () => req('/api/mobile/devices', {
      method: 'POST', cookie, body: { installationId: 'phone-001', provider: 'xiaomi', registrationId: 'new-device', appVersion: '1' },
    });
    const bindings = await Promise.all([register(), register(), register()]);
    assert.deepEqual(bindings.map(r => r.status), [200, 200, 200]);
    assert.equal(new Set(bindings.map(r => r.data.deviceId)).size, 1);
  } finally {
    await mf.dispose();
  }
});

test('Worker preserves invitation if the user, site or space cannot be created', async () => {
  const { mf, req, db } = await createTestWorker();
  try {
    const setup = await req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'nono', email: 'nono@example.com', displayName: 'Owner', password: 'Password123!', bootstrapToken: BOOTSTRAP_TOKEN },
    });
    const cookie = setup.sessionCookie;
    const policy = await req('/api/admin/config', { method: 'PUT', cookie, body: {
      allowRegistration: true, registrationPolicy: { inviteOnly: true, verifyEmail: false, turnstile: false },
    } });
    assert.equal(policy.status, 200);
    const invite = await req('/api/admin/registration-invites', { method: 'POST', cookie, body: {} });
    assert.equal(invite.status, 200);
    const register = () => req('/api/auth/register', { method: 'POST', body: {
      username: 'alice', email: 'alice@example.org', inviteCode: invite.data.code, password: randomBytes(20).toString('base64url') + 'aA7!',
    } });
    await db.prepare("CREATE TRIGGER unavailable BEFORE INSERT ON spaces BEGIN SELECT RAISE(ABORT, 'write failed'); END").run();
    assert.ok((await register()).status >= 400);
    assert.equal(await db.prepare('SELECT used_at FROM registration_invites').first('used_at'), null);
    assert.equal(await db.prepare("SELECT id FROM users WHERE username = 'alice'").first(), null);
    await db.prepare('DROP TRIGGER unavailable').run();
    assert.equal((await register()).status, 200);
    assert.ok(await db.prepare('SELECT used_at FROM registration_invites').first('used_at'));
  } finally {
    await mf.dispose();
  }
});
