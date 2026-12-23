import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WORKER_SCRIPT = path.join(ROOT, 'dist/index.js');
const MIGRATION_SQL = fs.readFileSync(path.join(ROOT, 'migrations/0001_init.sql'), 'utf8');

async function createTestWorker() {
  const mf = new Miniflare({
    workers: [
      {
        config: {
          name: 'nono-worker',
          compatibilityDate: '2026-12-01',
          manifest: {
            mainModule: 'index.js',
            modules: {
              'index.js': { type: 'esm', contents: fs.readFileSync(WORKER_SCRIPT, 'utf8') },
            },
          },
          env: {
            DB: { type: 'd1', id: 'nono-worker-test-db', name: 'nono-worker-test-db' },
          },
        },
      },
    ],
  });

  const db = await mf.getD1Database('DB');
  // Execute migration DDL statement by statement against real local D1 SQLite.
  const statements = MIGRATION_SQL
    .replace(/^--.*$/gm, '')
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const stmt of statements) {
    await db.prepare(stmt).run();
  }

  async function req(urlPath, { method = 'GET', body, cookie, token } = {}) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (cookie) headers.cookie = cookie;
    if (token) headers.authorization = `Bearer ${token}`;

    const started = performance.now();
    const res = await mf.dispatchFetch(`http://nono.local${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const elapsedMs = performance.now() - started;
    const text = await res.text();
    let jsonBody = null;
    try {
      jsonBody = text ? JSON.parse(text) : null;
    } catch {
      jsonBody = { raw: text };
    }
    const setCookie = res.headers.get('set-cookie');
    return {
      status: res.status,
      headers: res.headers,
      cookie: setCookie ? setCookie.split(';')[0] : null,
      body: jsonBody,
      elapsedMs,
    };
  }

  return { mf, db, req };
}

test('dual-admin RBAC, registration concurrency/reserved slugs, and disabled-user revocation on real Miniflare + D1', async () => {
  const { mf, req } = await createTestWorker();
  try {
    // Health check hits real D1
    const health = await req('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.status, 'ok');

    // Registration closed before setup
    const preReg = await req('/api/auth/register', {
      method: 'POST',
      body: { username: 'alice', email: 'alice@example.test', password: 'Password2026!' },
    });
    assert.equal(preReg.status, 403);

    // Owner setup succeeds once; second attempt rejected with 409
    const setup = await req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'nono', email: 'owner@example.test', displayName: 'NoNo Owner', password: 'OwnerPassword2026!' },
    });
    assert.equal(setup.status, 201);
    assert.ok(setup.cookie);
    const ownerCookie = setup.cookie;

    const setupAgain = await req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'other', email: 'other@example.test', password: 'OtherPassword2026!' },
    });
    assert.equal(setupAgain.status, 409);

    // Enable registration as owner
    const openReg = await req('/api/admin/registration', {
      method: 'PUT',
      cookie: ownerCookie,
      body: { allowRegistration: true },
    });
    assert.equal(openReg.status, 200);
    assert.equal(openReg.body.allowRegistration, true);

    // Reserved system paths must be rejected
    for (const reserved of ['admin', 'dashboard', 'mcp', 'nodesk', 'nostar', 'nomoney', 'api']) {
      const r = await req('/api/auth/register', {
        method: 'POST',
        body: { username: reserved, email: `${reserved}@example.test`, password: 'Password2026!' },
      });
      assert.equal(r.status, 400, `Reserved username ${reserved} must be rejected`);
    }

    // Concurrent case-insensitive registration race (`Alice` vs `alice`): at most 1 succeeds!
    const [r1, r2] = await Promise.all([
      req('/api/auth/register', {
        method: 'POST',
        body: { username: 'Alice', email: 'alice1@example.test', password: 'AlicePassword1!' },
      }),
      req('/api/auth/register', {
        method: 'POST',
        body: { username: 'alice', email: 'alice2@example.test', password: 'AlicePassword2!' },
      }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [201, 409]);

    const aliceEmail = r1.status === 201 ? 'alice1@example.test' : 'alice2@example.test';
    const alicePass = r1.status === 201 ? 'AlicePassword1!' : 'AlicePassword2!';
    const aliceLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { username: aliceEmail, password: alicePass },
    });
    assert.equal(aliceLogin.status, 200);
    const aliceCookie = aliceLogin.cookie;
    const aliceId = aliceLogin.body.user.id;

    // Regular user CANNOT access platform admin console
    assert.equal((await req('/api/admin/users', { cookie: aliceCookie })).status, 403);
    assert.equal((await req('/api/admin/overview', { cookie: aliceCookie })).status, 403);

    // Personal space token CANNOT access platform admin console even if issued by owner!
    const ownerSpaces = await req('/api/dashboard/spaces', { cookie: ownerCookie });
    const ownerTokenRes = await req(`/api/dashboard/spaces/${ownerSpaces.body.spaces[0].id}/tokens`, {
      method: 'POST',
      cookie: ownerCookie,
      body: { name: 'Owner Ext', scopes: ['bookmarks:read', 'bookmarks:write'] },
    });
    assert.equal(ownerTokenRes.status, 201);
    assert.equal((await req('/api/admin/users', { token: ownerTokenRes.body.token })).status, 403);

    // Owner cannot disable self (owner protection)
    const disableSelf = await req(`/api/admin/users/${setup.body.user.id}`, {
      method: 'PATCH',
      cookie: ownerCookie,
      body: { status: 'disabled' },
    });
    assert.equal(disableSelf.status, 409);

    // Issue a space token for Alice, then disable Alice -> both cookie session AND token die immediately!
    const aliceSpaces = await req('/api/dashboard/spaces', { cookie: aliceCookie });
    const aliceSpaceId = aliceSpaces.body.spaces[0].id;
    const aliceTokenRes = await req(`/api/dashboard/spaces/${aliceSpaceId}/tokens`, {
      method: 'POST',
      cookie: aliceCookie,
      body: { name: 'Alice MCP', scopes: ['bookmarks:read'] },
    });
    assert.equal(aliceTokenRes.status, 201);

    const disableAlice = await req(`/api/admin/users/${aliceId}`, {
      method: 'PATCH',
      cookie: ownerCookie,
      body: { status: 'disabled' },
    });
    assert.equal(disableAlice.status, 200);

    // Existing browser session and space token are immediately rejected
    assert.equal((await req('/api/dashboard/spaces', { cookie: aliceCookie })).status, 401);
    const mcpAfterDisable = await req('/mcp', {
      method: 'POST',
      token: aliceTokenRes.body.token,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    });
    assert.equal(mcpAfterDisable.status, 401);

    // Audit log captured actions
    const audit = await req('/api/admin/audit', { cookie: ownerCookie });
    assert.equal(audit.status, 200);
    assert.ok(audit.body.items.some((item) => item.action === 'admin.user.update'));
  } finally {
    await mf.dispose();
  }
});

test('two-account multi-space isolation, visibility boundaries, archived-space protection, and MCP scopes on real D1', async () => {
  const { mf, req } = await createTestWorker();
  try {
    const setup = await req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'owner', email: 'owner@example.test', displayName: 'Owner', password: 'OwnerPassword2026!' },
    });
    const ownerCookie = setup.cookie;
    await req('/api/admin/registration', { method: 'PUT', cookie: ownerCookie, body: { allowRegistration: true } });

    await req('/api/auth/register', { method: 'POST', body: { username: 'alice', email: 'alice@example.test', password: 'AlicePassword2026!' } });
    await req('/api/auth/register', { method: 'POST', body: { username: 'bob', email: 'bob@example.test', password: 'BobPassword2026!' } });

    const aliceCookie = (await req('/api/auth/login', { method: 'POST', body: { username: 'alice', password: 'AlicePassword2026!' } })).cookie;
    const bobCookie = (await req('/api/auth/login', { method: 'POST', body: { username: 'bob', password: 'BobPassword2026!' } })).cookie;

    // Both alice and bob start with 1 blank private default space (ordinal 1)
    const aliceSpace1 = (await req('/api/dashboard/spaces', { cookie: aliceCookie })).body.spaces[0];
    const bobSpace1 = (await req('/api/dashboard/spaces', { cookie: bobCookie })).body.spaces[0];
    assert.equal(aliceSpace1.visibility, 'private');

    // Create space 2 (`work`) for BOTH alice and bob (same custom slug allowed across users!)
    const aliceWork = (await req('/api/dashboard/spaces', {
      method: 'POST',
      cookie: aliceCookie,
      body: { name: 'Alice Work', slug: 'work' },
    })).body.space;
    const bobWork = (await req('/api/dashboard/spaces', {
      method: 'POST',
      cookie: bobCookie,
      body: { name: 'Bob Work', slug: 'work' },
    })).body.space;
    assert.equal(aliceWork.slug, 'work');
    assert.equal(bobWork.slug, 'work');

    // Make Alice space 1 public with 1 public folder + 1 private folder
    await req(`/api/dashboard/spaces/${aliceSpace1.id}`, {
      method: 'PATCH',
      cookie: aliceCookie,
      body: { visibility: 'public', listed: true },
    });
    const alicePubFolder = (await req(`/api/dashboard/spaces/${aliceSpace1.id}/folders`, {
      method: 'POST',
      cookie: aliceCookie,
      body: { name: 'Public Tools', visibility: 'public' },
    })).body.folder;
    const alicePrivFolder = (await req(`/api/dashboard/spaces/${aliceSpace1.id}/folders`, {
      method: 'POST',
      cookie: aliceCookie,
      body: { name: 'Private Vault', visibility: 'private' },
    })).body.folder;
    const aliceWorkFolder = (await req(`/api/dashboard/spaces/${aliceWork.id}/folders`, {
      method: 'POST',
      cookie: aliceCookie,
      body: { name: 'Work Internal', visibility: 'private' },
    })).body.folder;

    // Bookmark the SAME URL in Alice's personal space AND work space with different titles & tags
    const bPersonal = (await req(`/api/dashboard/spaces/${aliceSpace1.id}/bookmarks`, {
      method: 'POST',
      cookie: aliceCookie,
      body: { folderId: alicePubFolder.id, name: 'Personal Docs', url: 'https://shared.example/docs', tags: ['personal'] },
    })).body.bookmark;
    await req(`/api/dashboard/spaces/${aliceSpace1.id}/bookmarks`, {
      method: 'POST',
      cookie: aliceCookie,
      body: { folderId: alicePrivFolder.id, name: 'Secret Note', url: 'https://secret.example/vault', tags: ['secret'] },
    });
    const bWork = (await req(`/api/dashboard/spaces/${aliceWork.id}/bookmarks`, {
      method: 'POST',
      cookie: aliceCookie,
      body: { folderId: aliceWorkFolder.id, name: 'Work Docs', url: 'https://shared.example/docs', tags: ['work'] },
    })).body.bookmark;
    assert.notEqual(bPersonal.id, bWork.id);

    // Cross-user isolation: Bob cannot read Alice's spaces, private pages, or folders
    assert.equal((await req(`/api/dashboard/spaces/${aliceSpace1.id}/bookmarks`, { cookie: bobCookie })).status, 404);
    assert.equal((await req('/api/nav/alice/work', { cookie: bobCookie })).status, 404);
    assert.equal((await req('/api/nav/alice/work')).status, 404);

    // Public navigation of `/alice/1` exposes ONLY public folders/links, hiding private folder & inbox
    const anonNav = await req('/api/nav/alice/1');
    assert.equal(anonNav.status, 200);
    assert.deepEqual(anonNav.body.folders.map((f) => f.name), ['Public Tools']);
    assert.deepEqual(anonNav.body.links.map((l) => l.name), ['Personal Docs']);
    assert.deepEqual(anonNav.body.spaces.map((s) => s.slug), ['1']); // private `work` space NOT listed!

    // Mixed-space batch move MUST be rejected atomically with zero partial update
    const mixedMove = await req(`/api/dashboard/spaces/${aliceWork.id}/bookmarks/move`, {
      method: 'POST',
      cookie: aliceCookie,
      body: { bookmarkIds: [bWork.id, bPersonal.id], targetFolderId: aliceWorkFolder.id },
    });
    assert.equal(mixedMove.status, 404);

    // Space-scoped MCP authorization: work token sees ONLY work space, read-only token denied on write, revoke works immediately
    const roWorkToken = (await req(`/api/dashboard/spaces/${aliceWork.id}/tokens`, {
      method: 'POST',
      cookie: aliceCookie,
      body: { name: 'Work ReadOnly', scopes: ['bookmarks:read'] },
    })).body;
    const rwWorkToken = (await req(`/api/dashboard/spaces/${aliceWork.id}/tokens`, {
      method: 'POST',
      cookie: aliceCookie,
      body: { name: 'Work RW', scopes: ['bookmarks:read', 'bookmarks:write', 'bookmarks:organize'] },
    })).body;

    const mcpList = await req('/mcp', {
      method: 'POST',
      token: roWorkToken.token,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nono_list_bookmarks', arguments: {} } },
    });
    assert.equal(mcpList.status, 200);
    assert.deepEqual(mcpList.body.result.bookmarks.map((b) => b.name), ['Work Docs']); // zero leak of personal space!

    // Passing spaceId in MCP tool arguments is explicitly rejected
    const mcpInjectSpace = await req('/mcp', {
      method: 'POST',
      token: roWorkToken.token,
      body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'nono_list_bookmarks', arguments: { spaceId: aliceSpace1.id } } },
    });
    assert.equal(mcpInjectSpace.status, 400);

    // Read-only token cannot call write tool
    const mcpRoWrite = await req('/mcp', {
      method: 'POST',
      token: roWorkToken.token,
      body: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'nono_create_bookmark', arguments: { name: 'Denied', url: 'https://denied.example' } },
      },
    });
    assert.equal(mcpRoWrite.status, 403);

    // RW token writes into work space's auto-created private inbox (never into personal space!)
    const mcpRwWrite = await req('/mcp', {
      method: 'POST',
      token: rwWorkToken.token,
      body: {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'nono_create_bookmark', arguments: { name: 'MCP Inbox Item', url: 'https://mcp.example/item', tags: ['mcp'] } },
      },
    });
    assert.equal(mcpRwWrite.status, 200);
    assert.equal(mcpRwWrite.body.result.outcome, 'created');
    assert.equal(mcpRwWrite.body.result.spaceId, aliceWork.id);

    // Revoking token takes effect immediately
    assert.equal((await req(`/api/dashboard/tokens/${roWorkToken.id}`, { method: 'DELETE', cookie: aliceCookie })).status, 200);
    assert.equal(
      (await req('/mcp', { method: 'POST', token: roWorkToken.token, body: { jsonrpc: '2.0', id: 5, method: 'tools/list' } })).status,
      401,
    );

    // Archiving `work` space blocks writes (and MCP calls) without silently falling back to default space!
    assert.equal(
      (await req(`/api/dashboard/spaces/${aliceWork.id}`, { method: 'PATCH', cookie: aliceCookie, body: { archived: true } })).status,
      200,
    );
    assert.equal(
      (await req(`/api/dashboard/spaces/${aliceWork.id}/bookmarks`, {
        method: 'POST',
        cookie: aliceCookie,
        body: { name: 'After Archive', url: 'https://after-archive.example' },
      })).status,
      404,
    );
    assert.equal(
      (await req('/mcp', { method: 'POST', token: rwWorkToken.token, body: { jsonrpc: '2.0', id: 6, method: 'tools/list' } })).status,
      403,
    );

    // Export still works on archived space and carries zero secrets
    const exported = await req(`/api/dashboard/spaces/${aliceWork.id}/export`, { cookie: aliceCookie });
    assert.equal(exported.status, 200);
    assert.equal(exported.body.bookmarks.length, 2);
    assert.equal(JSON.stringify(exported.body).includes('nono_sp_'), false);
  } finally {
    await mf.dispose();
  }
});

test('D1 concurrent writes, atomic bookmark quota enforcement, and CJK Chinese FTS5 search benchmark', async () => {
  const { mf, req } = await createTestWorker();
  try {
    const setup = await req('/api/auth/setup', {
      method: 'POST',
      body: { username: 'owner', email: 'owner@example.test', displayName: 'Owner', password: 'OwnerPassword2026!' },
    });
    const ownerCookie = setup.cookie;
    await req('/api/admin/registration', { method: 'PUT', cookie: ownerCookie, body: { allowRegistration: true } });

    const reg = await req('/api/auth/register', {
      method: 'POST',
      body: { username: 'tester', email: 'tester@example.test', password: 'TesterPassword2026!' },
    });
    const testerId = reg.body.user.id;
    const testerCookie = (await req('/api/auth/login', { method: 'POST', body: { username: 'tester', password: 'TesterPassword2026!' } })).cookie;
    const space1 = (await req('/api/dashboard/spaces', { cookie: testerCookie })).body.spaces[0];
    const space2 = (await req('/api/dashboard/spaces', { method: 'POST', cookie: testerCookie, body: { name: 'CJK Bench', slug: 'cjk' } })).body.space;

    // 1. Tighten bookmark quota to 3 and hammer space1 with 10 concurrent distinct requests + 5 duplicate retries!
    await req(`/api/admin/users/${testerId}`, {
      method: 'PATCH',
      cookie: ownerCookie,
      body: { quotaOverrides: { bookmarks: 3 } },
    });

    const duplicateBurst = await Promise.all(
      Array.from({ length: 5 }, () =>
        req(`/api/dashboard/spaces/${space1.id}/bookmarks`, {
          method: 'POST',
          cookie: testerCookie,
          body: { name: 'Idempotent Retry', url: 'https://retry.example/same' },
        }),
      ),
    );
    assert.equal(duplicateBurst.filter((r) => r.status === 201).length, 1);
    assert.equal(duplicateBurst.filter((r) => r.status === 200 && r.body.outcome === 'existing').length, 4);

    // 2 remaining quota slots; fire 10 distinct URLs concurrently -> EXACTLY 2 created, 8 rejected with 409 QUOTA_EXCEEDED!
    const concurrentDistinct = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        req(`/api/dashboard/spaces/${space1.id}/bookmarks`, {
          method: 'POST',
          cookie: testerCookie,
          body: { name: `Concurrent ${idx}`, url: `https://quota.example/item-${idx}` },
        }),
      ),
    );
    assert.equal(concurrentDistinct.filter((r) => r.status === 201).length, 2);
    assert.equal(concurrentDistinct.filter((r) => r.status === 409 && r.body.code === 'QUOTA_EXCEEDED').length, 8);

    const space1Links = (await req(`/api/dashboard/spaces/${space1.id}/bookmarks`, { cookie: testerCookie })).body.bookmarks;
    assert.equal(space1Links.length, 3);

    // 2. Lift quota and seed 60 bilingual Chinese/English bookmarks into space2 for CJK FTS5 search verification
    await req(`/api/admin/users/${testerId}`, {
      method: 'PATCH',
      cookie: ownerCookie,
      body: { quotaOverrides: { bookmarks: 500 } },
    });

    const chineseSeed = [
      { name: '深度思考书签助手', url: 'https://cn1.example', description: '支持多空间与中文检索的导航站', tags: ['效率', '书签'] },
      { name: '云原生边缘数据库指南', url: 'https://cn2.example', description: 'Cloudflare D1 SQLite 与 Hyperdrive 对比', tags: ['数据库', '云原生'] },
      { name: '前端性能优化实践', url: 'https://cn3.example', description: 'Vite 与 Vue 渲染优化笔记', tags: ['前端', '性能'] },
    ];
    for (const item of chineseSeed) {
      const r = await req(`/api/dashboard/spaces/${space2.id}/bookmarks`, { method: 'POST', cookie: testerCookie, body: item });
      assert.equal(r.status, 201);
    }
    for (let i = 0; i < 57; i += 1) {
      await req(`/api/dashboard/spaces/${space2.id}/bookmarks`, {
        method: 'POST',
        cookie: testerCookie,
        body: { name: `开发工具合集 ${i}`, url: `https://tools.example/${i}`, description: `通用参考链接条目 ${i}`, tags: ['工具'] },
      });
    }

    // Verify Chinese phrase, substring, single-character, and bilingual search accuracy & latency
    const qPhrase = await req(`/api/dashboard/spaces/${space2.id}/search?q=${encodeURIComponent('中文检索')}`, { cookie: testerCookie });
    assert.equal(qPhrase.status, 200);
    assert.equal(qPhrase.body.d1Meta.engine, 'fts5-cjk-bigram');
    assert.deepEqual(qPhrase.body.bookmarks.map((b) => b.name), ['深度思考书签助手']);

    const qMixed = await req(`/api/dashboard/spaces/${space2.id}/search?q=${encodeURIComponent('边缘数据库 D1')}`, { cookie: testerCookie });
    assert.equal(qMixed.status, 200);
    assert.deepEqual(qMixed.body.bookmarks.map((b) => b.name), ['云原生边缘数据库指南']);

    const qTag = await req(`/api/dashboard/spaces/${space2.id}/search?q=${encodeURIComponent('性能优化')}`, { cookie: testerCookie });
    assert.equal(qTag.status, 200);
    assert.deepEqual(qTag.body.bookmarks.map((b) => b.name), ['前端性能优化实践']);

    // Verify space1 search NEVER sees space2 Chinese bookmarks
    const qIsolated = await req(`/api/dashboard/spaces/${space1.id}/search?q=${encodeURIComponent('中文检索')}`, { cookie: testerCookie });
    assert.equal(qIsolated.status, 200);
    assert.deepEqual(qIsolated.body.bookmarks, []);

    // Print real local Miniflare + D1 measurements for the evaluation report
    console.log(
      JSON.stringify({
        localMiniflareD1Metrics: {
          concurrentWriteCount: 10,
          concurrentWriteAvgMs: Number((concurrentDistinct.reduce((s, r) => s + r.elapsedMs, 0) / concurrentDistinct.length).toFixed(2)),
          cjkPhraseSearchMs: Number(qPhrase.elapsedMs.toFixed(2)),
          cjkPhraseD1Meta: qPhrase.body.d1Meta,
          bilingualSearchMs: Number(qMixed.elapsedMs.toFixed(2)),
          bilingualD1Meta: qMixed.body.d1Meta,
        },
      }),
    );
  } finally {
    await mf.dispose();
  }
});
