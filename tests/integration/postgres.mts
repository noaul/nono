import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildApp } from '../../packages/server/src/app.ts';
import { createPrismaClient } from '../../packages/server/src/services/prisma-client.ts';
import { createPrismaRepository } from '../../packages/server/src/services/prisma.repository.ts';
import { createPrismaMobileStore } from '../../packages/server/src/services/mobile-store.prisma.ts';
import { createMobileDeviceService } from '../../packages/server/src/services/mobile-devices.service.ts';
import { createMobilePushOutbox } from '../../packages/server/src/services/mobile-push-outbox.service.ts';
import { DISABLE_RESTORED_MOBILE_DEVICES_SQL } from '../../packages/server/src/services/backup.service.ts';
import { createBackupCenterService } from '../../packages/server/src/services/backup-center.service.ts';
import { createBackupModuleAdapters } from '../../packages/server/src/services/backup-module-adapters.ts';

const integrationKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

// Explicit disposable targets only. This suite resets public in the selected database.
const connection = process.env.NONO_INTEGRATION_DATABASE_URL;
if (!connection || process.env.NONO_INTEGRATION_ALLOW_RESET !== '1') throw new Error('Set a disposable NONO_INTEGRATION_DATABASE_URL and NONO_INTEGRATION_ALLOW_RESET=1');
const url = new URL(connection);
if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !/^\/nono_integration_[a-z0-9_]+$/.test(url.pathname) || url.search || url.hash) {
  throw new Error('Integration database must be loopback, named nono_integration_*, with no query or fragment');
}
process.env.DATABASE_URL = connection;
process.env.NODE_ENV = 'test';
const root = path.resolve(import.meta.dirname, '../..');
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'nono-postgres-integration-'));
const schema = path.join(root, 'packages/server/prisma/schema.prisma');
const prisma = createPrismaClient(connection);
function command(executable: string, args: string[], env = process.env) {
  const result = spawnSync(executable, args, { cwd: root, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(result.status, 0, result.stderr || result.stdout || String(result.error));
}
function migrate(file = schema) {
  command(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy', '--config', 'packages/server/prisma.config.ts', '--schema', file]);
}
async function reset() {
  await prisma.$executeRawUnsafe('DROP SCHEMA public CASCADE');
  await prisma.$executeRawUnsafe('CREATE SCHEMA public');
}
async function assertRetired() {
  const tables = await prisma.$queryRawUnsafe<Array<{ name: string }>>(`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('Clip','ClipTag','ClipTagOnClip','ClipHighlight')`);
  assert.deepEqual(tables, []);
}
try {
  await reset();
  migrate();
  await assertRetired();
  console.log('PASS fresh PostgreSQL migrations');

  await reset();
  await fs.copyFile(schema, path.join(temporary, 'schema.prisma'));
  await fs.cp(path.dirname(schema) + '/migrations', path.join(temporary, 'migrations'), { recursive: true, filter: source => !source.includes('20260906000000_retire_clipper') && !source.includes('20261026203000_nostar_repository_identity') });
  migrate(path.join(temporary, 'schema.prisma'));
  const user = await prisma.user.create({ data: { username: 'historic', email: 'historic@example.test', displayName: 'Historic', passwordHash: 'not-a-login', role: 'user' } });
  const folder = await prisma.folder.create({ data: { userId: user.id, name: 'Keep' } });
  const bookmark = await prisma.link.create({ data: { folderId: folder.id, name: 'Keep', url: 'https://example.test/keep' } });
  await prisma.apiToken.create({ data: { userId: user.id, name: 'Legacy', tokenHash: 'integration-only', tokenPrefix: 'test', scopes: ['bookmarks:read', 'clips:read', 'clips:write'] } });
  await prisma.appConfig.upsert({ where: { id: 1 }, update: { settings: { keep: true, navigationEntries: [{ id: 'clipper', url: '/clipper/' }, { id: 'custom', url: 'https://example.test/' }] } }, create: { id: 1, settings: { keep: true, navigationEntries: [{ id: 'clipper', url: '/clipper/' }, { id: 'custom', url: 'https://example.test/' }] } } });
  await prisma.$executeRawUnsafe(`INSERT INTO "Clip" ("userId","linkId","url","canonicalUrl","title","domain","excerpt","contentHtml","contentMd","contentHash","extractor","updatedAt") VALUES (${user.id},${bookmark.id},'https://example.test/clip','https://example.test/clip','Delete','example.test','old','<p>old</p>','old','hash','test',NOW())`);
  await prisma.trashItem.create({ data: { userId: user.id, kind: 'clip', entityId: 1, label: 'Delete', payload: { clip: { contentMd: 'old' } } } });
  await prisma.trashItem.create({ data: { userId: user.id, kind: 'bookmark', entityId: bookmark.id, label: 'Keep', payload: { link: { id: bookmark.id }, linkedClipIds: [1] } } });
  const [historicNoStar] = await prisma.$queryRaw<Array<{ id: number }>>`
    INSERT INTO "NoStarRepository" ("userId", "githubId", "name", "fullName", "htmlUrl", "ownerLogin", "aiSummary", "updatedAt")
    VALUES (${user.id}, 1800000000000, 'tool', 'historic/tool', 'https://github.com/historic/tool', 'historic', 'preserve migration data', NOW()) RETURNING id
  `;
  const [historicRelease] = await prisma.$queryRaw<Array<{ id: number }>>`
    INSERT INTO "NoStarRelease" ("userId", "githubId", "repositoryId", "tagName", "repoFullName", "repoName", "isRead", "updatedAt")
    VALUES (${user.id}, 88000, ${historicNoStar.id}, 'v1', 'historic/tool', 'tool', TRUE, NOW()) RETURNING id
  `;
  migrate();
  await assertRetired();
  const [retained] = await prisma.$queryRaw<Array<{ aiSummary: string, repositoryId: number, isRead: boolean }>>`
    SELECT repo."aiSummary", release."repositoryId", release."isRead"
    FROM "NoStarRepository" AS repo JOIN "NoStarRelease" AS release ON repo.id = release."repositoryId"
    WHERE repo.id = ${historicNoStar.id} AND release.id = ${historicRelease.id}
  `;
  assert.deepEqual(retained, { aiSummary: 'preserve migration data', repositoryId: historicNoStar.id, isRead: true });
  await prisma.$executeRaw`
    INSERT INTO "NoStarRepository" ("userId", "githubId", "name", "fullName", "htmlUrl", "ownerLogin", "updatedAt")
    VALUES (${user.id}, 42000, 'tool', 'historic/tool', 'https://github.com/historic/tool', 'historic', NOW())
  `;
  console.log('PASS NoStar identity index upgrade preserves repository/release rows and accepts reused names');
  assert.equal(await prisma.link.count(), 1);
  assert.deepEqual((await prisma.apiToken.findFirstOrThrow()).scopes, ['bookmarks:read']);
  assert.equal(await prisma.trashItem.count({ where: { kind: 'clip' } }), 0);
  assert.deepEqual((await prisma.trashItem.findFirstOrThrow()).payload, { link: { id: bookmark.id } });
  assert.deepEqual((await prisma.appConfig.findUniqueOrThrow({ where: { id: 1 } })).settings, { keep: true, navigationEntries: [{ id: 'custom', url: 'https://example.test/' }] });
  console.log('PASS upgrade deletes only clipping tables, scopes and trash payloads');

  {
    await reset();
    const legacySchema = path.join(temporary, 'pre-space', 'schema.prisma');
    await fs.mkdir(path.dirname(legacySchema));
    await fs.copyFile(schema, legacySchema);
    await fs.cp(path.dirname(schema) + '/migrations', path.join(path.dirname(legacySchema), 'migrations'), {
      recursive: true,
      filter: (source) => !/2026122300[235]000_/.test(source),
    });
    migrate(legacySchema);
    await prisma.$executeRawUnsafe(`
      INSERT INTO "User" (id, username, email, "displayName", "passwordHash", role, "isOwner", "updatedAt")
      VALUES (101, 'nono', 'nono@example.test', 'NoNo', 'legacy-hash', 'admin', true, NOW()),
             (102, 'bob', 'bob@example.test', 'Bob', 'legacy-hash', 'user', false, NOW());
      `.trim());
    await prisma.$executeRaw`
      INSERT INTO "Site" (id, "userId", name, description, slug, "guestAccessEnabled", "guestAccessPasswordHash", settings, "updatedAt")
      VALUES (201, 101, 'Original home', 'Original description', 'Nono', true, 'legacy-site-password', '{"appearance":{"density":"compact"}}', NOW())
    `;
    await prisma.$executeRaw`
      INSERT INTO "Folder" (id, "userId", name, "passwordHash", "updatedAt") VALUES
        (301, 101, 'Legacy root', 'legacy-folder-password', NOW()), (302, 101, 'Legacy child', NULL, NOW())
    `;
    await prisma.$executeRaw`UPDATE "Folder" SET "parentId" = 301 WHERE id = 302`;
    await prisma.$executeRaw`
      INSERT INTO "Link" (id, "folderId", name, url, tags, "updatedAt")
      VALUES (401, 302, 'Legacy link', 'https://legacy.example/', ARRAY['legacy'], NOW())
    `;
    await prisma.$executeRaw`
      INSERT INTO "FolderShare" (id, "userId", "folderId", "tokenHash", "tokenEncrypted")
      VALUES (501, 101, 301, 'share-hash', 'share-ciphertext')
    `;
    await prisma.$executeRaw`
      INSERT INTO "ApiToken" (id, "userId", name, token, "tokenPrefix", scopes)
      VALUES (601, 101, 'Legacy token', 'token-hash', 'prefix', ARRAY['bookmarks:read'])
    `;
    await prisma.$executeRaw`
      INSERT INTO "TrashItem" (id, "userId", kind, "entityId", label, payload)
      VALUES ('historic-trash', 101, 'bookmark', 402, 'Historical trash', '{"link":{"id":402,"folderId":302}}')
    `;
    await prisma.$executeRaw`
      INSERT INTO "MobileBookmarkRequest" (id, "userId", "requestId", "contentHash", "linkId", outcome)
      VALUES (801, 101, 'historic-request', 'payload-hash', 401, 'created')
    `;
    migrate();

    const home = await prisma.space.findFirstOrThrow({ where: { userId: 101 } });
    assert.deepEqual([home.ordinal, home.slug, home.legacySlug, home.name, home.visibility, home.isHome, home.isDefault],
      [1, '1', 'Nono', 'Original home', 'legacy', true, true]);
    const bob = await prisma.space.findFirstOrThrow({ where: { userId: 102 } });
    assert.deepEqual([bob.visibility, bob.isHome, bob.isDefault], ['private', false, true]);
    const retainedSite = await prisma.site.findUniqueOrThrow({ where: { id: 201 } });
    assert.equal(retainedSite.guestAccessPasswordHash, 'legacy-site-password');
    assert.deepEqual(retainedSite.settings, { appearance: { density: 'compact' } });
    const folder = await prisma.folder.findUniqueOrThrow({ where: { id: 302 }, include: { parent: true, links: true } });
    assert.equal(folder.spaceId, home.id);
    assert.equal(folder.parent?.passwordHash, 'legacy-folder-password');
    assert.deepEqual(folder.links.map((link) => [link.id, link.tags]), [[401, ['legacy']]]);
    assert.equal((await prisma.folderShare.findUniqueOrThrow({ where: { id: 501 } })).spaceId, home.id);
    assert.equal((await prisma.apiToken.findUniqueOrThrow({ where: { id: 601 } })).spaceId, home.id);
    assert.equal((await prisma.trashItem.findUniqueOrThrow({ where: { id: 'historic-trash' } })).spaceId, home.id);
    assert.equal((await prisma.mobileBookmarkRequest.findUniqueOrThrow({ where: { id: 801 } })).spaceId, home.id);
    assert.equal(await prisma.folder.count({ where: { spaceId: bob.id } }), 0);
    console.log('PASS existing sites, legacy addresses, folder tree, tokens, shares, trash and mobile requests backfill into original spaces');
  }

  await reset();
  migrate();
  const app = await buildApp({ prisma, sessionSecret: 'integration-only-session-secret-long-enough', nodeskContentDir: temporary });
  app.addHook('onError', async (_request, _reply, error) => { if (!error.statusCode || error.statusCode >= 500) console.error(error); });
  try {
    const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { username: 'owner', email: 'owner@example.test', displayName: 'Owner', password: 'IntegrationOnly2026!' } });
    assert.equal(setup.statusCode, 200, setup.body);
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'owner', password: 'IntegrationOnly2026!' } });
    assert.equal(login.statusCode, 200, login.body);
    const cookie = login.cookies.map(value => `${value.name}=${value.value}`).join('; ');
    assert.ok(cookie.includes('nono_session='));
    const headers = { cookie };
    const other = await prisma.user.create({ data: { username: 'other', email: 'other@example.test', displayName: 'Other', passwordHash: 'not-a-login', role: 'user' } });
    const foreignFolder = await prisma.folder.create({ data: { userId: other.id, name: 'Private' } });
    const foreignLink = await prisma.link.create({ data: { folderId: foreignFolder.id, name: 'Secret', url: 'https://example.test/private' } });
    const folderResponse = await app.inject({ method: 'POST', url: '/api/admin/folders', headers, payload: { name: 'Inbox' } });
    assert.equal(folderResponse.statusCode, 200, folderResponse.body);
    const link = await app.inject({ method: 'POST', url: '/api/admin/links', headers, payload: { folderId: folderResponse.json().data.id, name: 'Bookmark', url: 'https://example.test/saved' } });
    assert.equal(link.statusCode, 200, link.body);
    const denied = await app.inject({ method: 'DELETE', url: `/api/admin/links/${foreignLink.id}`, headers });
    assert.equal(denied.statusCode, 404, denied.body);
    assert.ok(await prisma.link.findUnique({ where: { id: foreignLink.id } }));
    const deleted = await app.inject({ method: 'DELETE', url: `/api/admin/links/${link.json().data.id}`, headers });
    assert.equal(deleted.statusCode, 200, deleted.body);
    const trash = (await app.inject({ method: 'GET', url: '/api/admin/trash', headers })).json().data;
    assert.equal(trash.items.length, 1);
    assert.equal(trash.total, 1);
    const restored = await app.inject({ method: 'POST', url: `/api/admin/trash/${trash.items[0].id}/restore`, headers });
    assert.equal(restored.statusCode, 200, restored.body);
    const token = await app.inject({ method: 'POST', url: '/api/admin/tokens', headers, payload: { name: 'Test' } });
    assert.equal(token.statusCode, 200, token.body);
    assert.deepEqual(token.json().data.scopes, ['bookmarks:read', 'bookmarks:write', 'ai:analyze']);
    const blocked = await app.inject({ method: 'GET', url: '/api/admin/backup-center/webdav/config', headers: { authorization: `Bearer ${token.json().data.token}` } });
    assert.equal(blocked.statusCode, 403);
    for (const url of ['/clipper/', '/api/clipper/clips', '/api/clipper/search?q=old', '/nomoney/', '/nostar/', '/yumi/', '/api/nostar/repositories', '/nomoney/api/readyz']) {
      assert.equal((await app.inject({ method: 'GET', url, headers })).statusCode, 404);
    }
    console.log('PASS real database setup, cookie auth, tenant isolation, bookmark trash/restore, token scopes and retired APIs');

    {
      const folderId = folderResponse.json().data.id;
      const save = async (payload: Record<string, unknown>) => {
        const response = await app.inject({ method: 'POST', url: '/api/admin/links', headers, payload: { folderId, ...payload } });
        assert.equal(response.statusCode, 200, response.body);
        return response.json().data;
      };
      const upper = await save({ name: 'Upper', url: 'https://example.test/Case', tags: ['Rust', 'rust', ' Reading '] });
      assert.deepEqual(upper.tags, ['Rust', 'Reading']);
      const lower = await save({ name: 'Lower', url: 'https://example.test/case', tags: ['Rust'] });
      assert.notEqual(lower.id, upper.id, 'path case makes a different bookmark');
      assert.equal((await save({ name: 'Again', url: 'https://EXAMPLE.test/Case' })).id, upper.id, 'host case does not');
      const tags = (await app.inject({ method: 'GET', url: '/api/admin/tags', headers })).json().data;
      assert.deepEqual(tags, [{ name: 'Rust', count: 2 }, { name: 'Reading', count: 1 }]);
      const renamed = await app.inject({ method: 'PUT', url: '/api/admin/tags/rename', headers, payload: { from: 'Rust', to: 'Reading' } });
      assert.equal(renamed.json().data.renamed, 2);
      assert.deepEqual((await prisma.link.findUniqueOrThrow({ where: { id: upper.id } })).tags, ['Reading'], 'rename merges into an existing tag');
      await app.inject({ method: 'DELETE', url: `/api/admin/links/${upper.id}`, headers });
      const trashed = (await app.inject({ method: 'GET', url: '/api/admin/trash', headers })).json().data.items[0];
      assert.equal((await app.inject({ method: 'POST', url: `/api/admin/trash/${trashed.id}/restore`, headers })).statusCode, 200);
      const back = await prisma.link.findUniqueOrThrow({ where: { id: upper.id } });
      assert.deepEqual(back.tags, ['Reading']);
      const bearer = token.json().data.token;
      assert.equal((await app.inject({ method: 'GET', url: '/api/admin/tags', headers: { authorization: `Bearer ${bearer}` } })).statusCode, 200);
      assert.ok((await prisma.apiToken.findFirstOrThrow({ where: { id: token.json().data.id } })).lastUsedAt);
    }
    console.log('PASS tags, exact URL duplicates and token last-used on PostgreSQL');

    {
      // Tag and health filters must run before ranking and LIMIT, with bound parameters, inside the owner's folders.
      const owner = await prisma.user.findUniqueOrThrow({ where: { username: 'owner' } });
      const scope = await prisma.folder.create({ data: { userId: owner.id, name: 'Health scope' } });
      const inner = (await prisma.folder.create({ data: { userId: owner.id, parentId: scope.id, name: 'Inner' } })).id;
      const outside = (await prisma.folder.create({ data: { userId: owner.id, name: 'Health outside' } })).id;
      const seed = (folderId: number, name: string, tags: string[], healthStatus: string | null, clickCount = 0) => prisma.link.create({
        data: { folderId, name, url: `https://health.example/${encodeURIComponent(name)}`, tags, healthStatus, healthCheckedAt: healthStatus ? new Date() : null, clickCount },
      });
      await seed(inner, 'Zebradocs portal', ['work'], 'ok', 50);
      await seed(inner, 'Zebradocs home', ['home'], 'broken', 40);
      await seed(inner, 'Zebradocs shop', ['workshop'], 'broken', 30);
      await seed(inner, 'Zebradocs upper', ['Work'], 'broken', 20);
      const target = await seed(inner, 'Read the zebradocs', ['work'], 'broken');
      const unchecked = await seed(inner, 'Unchecked zebradocs', ['work'], null);
      const muted = await seed(inner, 'Zebradocs muted', ['ops'], 'broken', 500);
      await prisma.link.update({ where: { id: muted.id }, data: { healthCheckEnabled: false } });
      const slow = await seed(inner, 'Slow zebradocs', ['ops'], 'timeout');
      await seed(inner, 'Zebradocs denied', ['ops'], 'restricted', 100);
      await seed(outside, 'Zebradocs outside', ['work'], 'broken', 60);
      await seed(foreignFolder.id, 'Zebradocs foreign', ['work'], 'broken', 70);
      const search = (query: string) => app.inject({ method: 'GET', url: `/api/admin/links/search?${query}`, headers });
      const ids = async (query: string) => {
        const response = await search(query);
        assert.equal(response.statusCode, 200, response.body);
        return response.json().data.items.map((item: { id: number }) => item.id);
      };

      const scoped = await search(`q=zebradocs&tag=work&health=broken&limit=1&folderId=${scope.id}`);
      assert.equal(scoped.statusCode, 200, scoped.body);
      assert.deepEqual(scoped.json().data.items.map((item: { id: number }) => item.id), [target.id], 'low-ranked match survives limit=1');
      assert.deepEqual(scoped.json().data.items[0].folderPath, ['Health scope', 'Inner']);
      assert.equal(scoped.json().data.query, 'zebradocs');
      const everywhere = await ids('q=zebradocs&tag=work&health=broken');
      assert.equal(everywhere.length, 2, 'cross-folder search still excludes the other account');
      assert.ok(everywhere.includes(target.id));
      assert.deepEqual(await ids(`q=zebradocs&health=unchecked&folderId=${scope.id}`), [unchecked.id]);
      assert.deepEqual(await ids(`q=zebradocs&health=issues&tag=ops&folderId=${scope.id}&limit=1`), [slow.id]);
      assert.deepEqual(await ids('q=zebradocs&health=broken&tag=ops'), [muted.id]);
      const ignored = await app.inject({ method: 'PUT', url: `/api/admin/links/${muted.id}`, headers, payload: { healthCheckEnabled: false } });
      assert.equal(ignored.statusCode, 200, ignored.body);
      await createPrismaRepository(prisma).updateLinkHealth(owner.id, [{ id: muted.id, url: muted.url, status: 'broken', checkedAt: new Date() }]);
      assert.deepEqual(await ids('q=zebradocs&health=ignored'), [muted.id]);
      assert.deepEqual(await ids('q=zebradocs&health=unchecked'), [unchecked.id]);
      assert.deepEqual(await ids('q=zebradocs&health=broken&tag=ops'), []);
      assert.deepEqual(await ids(`q=zebradocs&tag=${encodeURIComponent("work' OR 'x'='x")}`), [], 'tag is bound, not interpolated');
      assert.deepEqual(await ids('q=zebradocs&tag=wor'), [], 'tag is exact');
      assert.equal((await search('q=zebradocs&health=dead')).statusCode, 400);
      assert.notEqual((await ids('q=zebradocs&limit=1'))[0], target.id, 'without filters the decoys outrank the target');
    }
    console.log('PASS bookmark search tag/health filters apply before LIMIT with folder and account isolation on PostgreSQL');

    // Import runs as one transaction with createMany batches; prove it against real PostgreSQL.
    const before = { folders: await prisma.folder.count(), links: await prisma.link.count() };
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p>
      <DT><H3>Imported</H3><DL><p>
        <DT><A HREF="https://import.example/one">One</A>
        <DT><H3>Nested</H3><DL><p><DT><A HREF="https://import.example/two">Two</A></DL><p>
      </DL><p>
    </DL><p>`;
    const imported = await app.inject({ method: 'POST', url: '/api/admin/bookmarks/import', headers, payload: { html } });
    assert.equal(imported.statusCode, 200, imported.body);
    assert.equal(await prisma.folder.count(), before.folders + 2);
    assert.equal(await prisma.link.count(), before.links + 2);
    const nested = await prisma.folder.findFirst({ where: { name: 'Nested' }, include: { parent: true } });
    assert.equal(nested?.parent?.name, 'Imported');
    console.log('PASS bookmark import commits nested folders and links in one transaction');

    {
      const nodeskContentDir = path.join(temporary, 'nodesk-backup-round-trip');
      await fs.mkdir(nodeskContentDir);
      const entry = path.join(nodeskContentDir, 'notes.md');
      await fs.writeFile(entry, 'NoDesk snapshot');
      const user = await prisma.user.create({
        data: { username: 'backup-owner', email: 'backup@example.test', displayName: 'Backup Owner', passwordHash: 'not-a-login', role: 'user' },
      });
      const folder = await prisma.folder.create({ data: { userId: user.id, name: 'Backed up' } });
      const link = await prisma.link.create({ data: { folderId: folder.id, name: 'Snapshot', url: 'https://example.test/snapshot' } });
      const otherUser = await prisma.user.findUniqueOrThrow({ where: { username: 'other' } });
      const otherFolders = await prisma.folder.findMany({ where: { userId: otherUser.id }, orderBy: { id: 'asc' } });
      const center = createBackupCenterService({
        repo: createPrismaRepository(prisma),
        encryptionKey: integrationKey,
        adapters: createBackupModuleAdapters({ prisma, nodeskContentDir }),
      });

      const backup = await center.createLocalBackup(user.id, 'all');
      const bundle = JSON.parse(backup.body.toString());
      assert.deepEqual(Object.keys(bundle.modules), ['nono', 'nodesk']);
      bundle.modules.nomoney = { module: 'nomoney' };
      await fs.writeFile(entry, 'Changed NoDesk content');
      await prisma.link.update({ where: { id: link.id }, data: { name: 'Changed bookmark' } });

      assert.deepEqual(await center.restoreLocalBackup(user.id, 'all', Buffer.from(JSON.stringify(bundle))), {
        restored: ['nono', 'nodesk'],
        skippedRetiredModules: ['nomoney'],
      });
      assert.equal(await fs.readFile(entry, 'utf8'), 'NoDesk snapshot');
      const restored = await prisma.link.findFirstOrThrow({ where: { folder: { userId: user.id } } });
      assert.deepEqual({ name: restored.name, url: restored.url }, { name: link.name, url: link.url });
      assert.deepEqual(await prisma.folder.findMany({ where: { userId: otherUser.id }, orderBy: { id: 'asc' } }), otherFolders);
      console.log('PASS NoNo and NoDesk module backup round-trip with a retired module and isolated bookmarks');
    }

    // Mobile share saves: the (userId, requestId) unique key must hold under real concurrency.
    const shareFolder = folderResponse.json().data.id;
    const share = { requestId: 'c8d1e2f3-0a4b-4c5d-8e6f-7a8b9c0d1e2f', folderId: shareFolder, name: 'Shared', url: 'https://share.example/concurrent' };
    const linksBeforeShare = await prisma.link.count();
    const concurrent = await Promise.all(Array.from({ length: 6 }, () => app.inject({ method: 'POST', url: '/api/mobile/bookmarks', headers, payload: share })));
    for (const response of concurrent) assert.equal(response.statusCode, 200, response.body);
    assert.equal(new Set(concurrent.map(response => response.json().data.id)).size, 1);
    const retried = await app.inject({ method: 'POST', url: '/api/mobile/bookmarks', headers, payload: share });
    assert.equal(retried.json().data.id, concurrent[0].json().data.id);
    assert.equal(await prisma.link.count(), linksBeforeShare + 1);
    assert.equal(await prisma.mobileBookmarkRequest.count({ where: { requestId: share.requestId } }), 1);
    const conflict = await app.inject({ method: 'POST', url: '/api/mobile/bookmarks', headers, payload: { ...share, name: 'Changed' } });
    assert.equal(conflict.statusCode, 409, conflict.body);
    const foreign = await app.inject({ method: 'POST', url: '/api/mobile/bookmarks', headers, payload: { ...share, requestId: 'd9e2f3a4-1b5c-4d6e-9f7a-8b9c0d1e2f3a', folderId: foreignFolder.id } });
    assert.equal(foreign.statusCode, 404, foreign.body);
    assert.equal(await prisma.mobileBookmarkRequest.count(), 1);
    assert.equal(await prisma.link.count(), linksBeforeShare + 1);
    console.log('PASS concurrent mobile saves with one requestId create exactly one bookmark');

    {
      const owner = await prisma.user.findUniqueOrThrow({ where: { username: 'owner' } });
      const first = await prisma.space.findFirstOrThrow({ where: { userId: owner.id, isDefault: true } });
      const secondResponse = await app.inject({ method: 'POST', url: '/api/admin/spaces', headers, payload: { name: 'Work' } });
      assert.equal(secondResponse.statusCode, 200, secondResponse.body);
      const second = secondResponse.json().data;
      assert.equal(second.shortPath, '/2');
      assert.equal((await app.inject({ url: '/api/navigation/2' })).statusCode, 404);
      assert.equal((await app.inject({ url: '/api/navigation/2', headers })).json().data.space.id, second.id);
      const scoped = { ...headers, 'x-space-id': String(second.id) };
      const foreignSpace = await prisma.space.findFirstOrThrow({ where: { userId: other.id } });

      assert.equal((await app.inject({ url: '/api/admin/links', headers: { ...headers, 'x-space-id': String(foreignSpace.id) } })).statusCode, 404);
      assert.equal((await app.inject({ url: '/api/navigation/owner?space=2' })).statusCode, 404);
      assert.deepEqual((await app.inject({ url: '/api/admin/links', headers: scoped })).json().data, []);
      const folder = await prisma.folder.create({ data: { userId: owner.id, spaceId: second.id, name: 'Work directory' } });
      await assert.rejects(prisma.folder.create({ data: { userId: owner.id, spaceId: second.id, name: 'Cross-space child', parentId: shareFolder } }));
      await assert.rejects(prisma.folder.create({ data: { userId: other.id, spaceId: second.id, name: 'Cross-user folder' } }));
      await assert.rejects(prisma.folderShare.create({ data: { userId: owner.id, spaceId: second.id, folderId: shareFolder, tokenHash: 'other-space', tokenEncrypted: 'cipher' } }));

      await prisma.user.update({ where: { id: owner.id }, data: { quotaOverrides: { bookmarks: 1 } } });
      const create = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/admin/links', headers: scoped, payload: { folderId: folder.id, ...payload } });
      const duplicate = { name: 'Work multispacesentinel', nameMode: 'manual', tags: ['work-only'], url: 'https://example.test/saved' };
      const pool = await Promise.all(Array.from({ length: 4 }, () => create(duplicate)));
      for (const response of pool) assert.equal(response.statusCode, 200, response.body);
      assert.equal(new Set(pool.map((response) => response.json().data.id)).size, 1);
      const work = pool[0].json().data;
      assert.equal((await create({ url: 'https://space.example/over-limit' })).statusCode, 409);
      assert.equal((await create({ folderId: shareFolder, url: duplicate.url })).statusCode, 404);
      assert.deepEqual((await app.inject({ url: '/api/admin/tags', headers: scoped })).json().data, [{ name: 'work-only', count: 1 }]);
      assert.deepEqual((await app.inject({ url: '/api/admin/links/search?q=multispacesentinel', headers: scoped })).json().data.items.map((item: { id: number }) => item.id), [work.id]);
      assert.equal((await app.inject({ url: '/api/admin/links/search?q=multispacesentinel', headers })).json().data.items.length, 0);
      const batch = await app.inject({ method: 'POST', url: '/api/admin/links/bulk-delete', headers: scoped, payload: { ids: [work.id, link.json().data.id] } });
      assert.equal(batch.statusCode, 404, batch.body);
      assert.ok(await prisma.link.findUnique({ where: { id: work.id } }));

      const select = (id: number, payload: Record<string, unknown>) => app.inject({ method: 'PATCH', url: `/api/admin/spaces/${id}`, headers, payload });
      // The original Site and subsequent JSON appearances have independent guest controls.
      const putSite = (payload: object) => app.inject({ method: 'PUT', url: '/api/admin/site', headers: scoped, payload });
      assert.equal((await putSite({ splashEnabled: true, guestAccessEnabled: true, guestAccessPassword: 'TestOnlyGuest' })).statusCode, 200);
      assert.equal((await select(second.id, { visibility: 'public' })).statusCode, 200);
      const settings = (await app.inject({ url: '/api/admin/spaces/access', headers })).json().data.items;
      assert.equal(settings.find(s => s.id === second.id).guestAccessEnabled, true);
      assert.equal(settings.find(s => s.id === first.id).guestAccessEnabled, false);
      const guest = await app.inject({ method: 'POST', url: '/api/navigation/owner/unlock?space=2', payload: { password: 'TestOnlyGuest' } });
      assert.equal(guest.json().data.unlocked, true);
      const guestCookie = guest.cookies.map(c => c.name + '=' + c.value).join('; ');
      const guestNav = await app.inject({ url: '/api/navigation/owner?space=2', headers: { cookie: guestCookie } });
      assert.equal(guestNav.json().data.folders[0].links[0].id, work.id);
      assert.equal((await select(second.id, { visibility: 'private' })).statusCode, 200);
      const extension = await app.inject({ method: 'POST', url: '/api/admin/tokens', headers, payload: { name: 'Extension' } });
      const enabled = await app.inject({ method: 'PATCH', url: '/api/admin/tokens/' + extension.json().data.id, headers, payload: { allSpaces: true } });
      assert.equal(enabled.json().data.allSpaces, true);
      assert.deepEqual(enabled.json().data.scopes, extension.json().data.scopes);
      const multi = { ...scoped, cookie: '', authorization: 'Bearer ' + extension.json().data.token };
      assert.equal((await app.inject({ url: '/api/admin/links', headers: multi })).json().data[0].id, work.id);
      assert.equal((await select(second.id, { makeDefault: true })).statusCode, 200);
      assert.equal((await app.inject({ url: '/api/navigation/admin' })).json().data.space.id, first.id);
      assert.equal((await app.inject({ url: '/api/navigation/owner', headers })).json().data.space.id, second.id);
      const issued = await app.inject({ method: 'POST', url: '/api/mcp/tokens', headers, payload: { name: 'Phone' } });
      assert.equal(issued.statusCode, 200);
      const mcp = issued.json().data;
      const stored = await prisma.mcpToken.findUniqueOrThrow({ where: { id: mcp.item.id } });
      assert.equal(stored.userId, owner.id);
      assert.equal(JSON.stringify(stored).includes(mcp.token), false);
      const listFolders = () => app.inject({
        method: 'POST', url: '/mcp', headers: { authorization: 'Bearer ' + mcp.token, accept: 'application/json, text/event-stream' },
        payload: { id: 1, jsonrpc: '2.0', method: 'tools/call', params: { name: 'nono_list_folders', arguments: {} } },
      });
      assert.equal((await listFolders()).json().result.structuredContent.spaceId, second.id);
      assert.ok((await app.inject({ url: '/api/mcp/tokens', headers })).json().data.items[0].lastUsedAt);
      assert.equal((await app.inject({ method: 'DELETE', url: '/api/mcp/tokens/' + mcp.item.id, headers })).statusCode, 200);
      assert.equal((await listFolders()).statusCode, 401);
      const bearer = { authorization: `Bearer ${token.json().data.token}` };
      assert.ok((await app.inject({ url: '/api/admin/links', headers: bearer })).json().data.some((item: { id: number }) => item.id === link.json().data.id));
      assert.equal((await app.inject({ url: '/api/admin/links', headers: { ...bearer, 'x-space-id': String(second.id) } })).statusCode, 404);
      assert.equal((await select(first.id, { makeDefault: true })).statusCode, 200);

      await app.inject({ method: 'DELETE', url: `/api/admin/links/${work.id}`, headers: scoped });
      const trashItem = (await app.inject({ url: '/api/admin/trash', headers: scoped })).json().data.items[0];
      assert.equal((await app.inject({ method: 'POST', url: `/api/admin/trash/${trashItem.id}/restore`, headers })).statusCode, 404);
      assert.equal((await create({ url: 'https://space.example/replacement' })).statusCode, 200);
      assert.equal((await app.inject({ method: 'POST', url: `/api/admin/trash/${trashItem.id}/restore`, headers: scoped })).statusCode, 409);
      for (const allSpaces of [true, false]) {
        await prisma.mcpGrant.create({ data: {
          id: 'archive-' + allSpaces, userId: owner.id, spaceId: second.id, allSpaces,
          clientId: 'test', redirectUri: 'https://example.test/', resource: 'https://example.test/mcp',
          scopes: ['bookmarks:read'], challenge: 'test', expiresAt: new Date(Date.now() + 60000),
        } });
      }
      assert.equal((await select(second.id, { archived: true })).statusCode, 200);
      assert.equal((await create(duplicate)).statusCode, 404);
      assert.deepEqual((await prisma.mcpGrant.findMany({ where: { spaceId: second.id } })).map(g => g.id), ['archive-true']);
      assert.equal((await app.inject({ url: '/api/navigation/2', headers })).statusCode, 404);
      const named = await app.inject({ method: 'POST', url: '/api/admin/spaces', headers, payload: { name: 'Office', slug: 'work' } });
      assert.equal(named.statusCode, 200, named.body);
      const office = named.json().data;
      assert.equal(office.shortPath, '/work');
      assert.equal((await select(office.id, { visibility: 'public' })).statusCode, 200);
      for (const url of ['/api/navigation/work', '/api/navigation/owner?space=work']) {
        const nav = (await app.inject({ url })).json().data;
        assert.equal(nav.space.id, office.id);
        assert.equal(nav.space.path, '/work');
      }
      // Simulate a pre-upgrade name collision. The existing account must retain its address.
      await prisma.space.update({ where: { id: office.id }, data: { slug: other.username } });
      const previous = await app.inject({ url: '/api/navigation/owner?space=' + other.username });
      assert.equal(previous.json().data.space.path, '/owner/' + other.username);
      assert.notEqual((await app.inject({ url: '/api/navigation/' + other.username })).json().data?.space?.id, office.id);
      console.log('PASS PostgreSQL space ownership constraints, atomic quota/deduplication, search/tag isolation and fixed default/home/token bindings');
    }

  } finally { await app.close(); }

  // Phone bindings: session deletion must reach push eligibility through the real foreign keys.
  {
    const repo = createPrismaRepository(prisma);
    const store = createPrismaMobileStore(prisma);
    const devices = createMobileDeviceService({ store, encryptionKey: integrationKey });
    const owner = await prisma.user.create({ data: { username: 'phone-owner', email: 'phone@example.test', displayName: 'Phone', passwordHash: 'not-a-login', role: 'user' } });
    const intruder = await prisma.user.create({ data: { username: 'phone-intruder', email: 'intruder@example.test', displayName: 'Intruder', passwordHash: 'not-a-login', role: 'user' } });
    const expiresAt = new Date(Date.now() + 86_400_000);
    const phone = await repo.createSession(owner.id, { expiresAt });
    const desktop = await repo.createSession(owner.id, { expiresAt });
    const input = { installationId: 'integration-install', provider: 'xiaomi' as const, registrationId: 'integration-regid', appVersion: '0.2.0' };
    const bound = await devices.register(owner.id, phone.id, input);
    const rotated = await devices.register(owner.id, phone.id, { ...input, registrationId: 'integration-regid-2' });
    assert.equal(rotated.deviceId, bound.deviceId);
    assert.equal(await prisma.mobileDevice.count(), 1);
    assert.equal(devices.decryptRegistration(await prisma.mobileDevice.findUniqueOrThrow({ where: { id: bound.deviceId } })), 'integration-regid-2');
    const intruderSession = await repo.createSession(intruder.id, { expiresAt });
    await assert.rejects(devices.register(intruder.id, intruderSession.id, { ...input, registrationId: 'integration-regid-2' }), (error: any) => error.statusCode === 409);
    assert.deepEqual((await devices.getEligibleDevices(owner.id, new Date())).map(item => item.id), [bound.deviceId]);

    await repo.deleteOtherSessions(owner.id, desktop.id);
    const orphaned = await prisma.mobileDevice.findUniqueOrThrow({ where: { id: bound.deviceId } });
    assert.equal(orphaned.sessionId, null, 'deleting the session sets MobileDevice.sessionId to NULL');
    assert.deepEqual(await devices.getEligibleDevices(owner.id, new Date()), []);
    assert.deepEqual(await store.eligibleDeviceUserIds(new Date()), []);

    const again = await repo.createSession(owner.id, { expiresAt });
    await devices.register(owner.id, again.id, input);
    assert.equal((await devices.getEligibleDevices(owner.id, new Date())).length, 1);
    assert.deepEqual(await devices.getEligibleDevices(owner.id, new Date(expiresAt.getTime() + 1)), [], 'an expired session is not eligible');
    const pendingEvent = (await store.upsertEvent({ userId: owner.id, source: 'links', eventId: 'restore-event', severity: 'warning', title: 'Restored', targetPath: '/admin/links', occurredAt: new Date(), expiresAt })).event;
    await store.createAttempts(pendingEvent, [bound.deviceId], new Date());
    await prisma.$executeRawUnsafe(DISABLE_RESTORED_MOBILE_DEVICES_SQL);
    assert.equal((await store.findAttempt(pendingEvent.id, bound.deviceId))?.status, 'canceled', 'restoring cancels stale outbox work');
    assert.equal((await prisma.mobileDevice.findUniqueOrThrow({ where: { id: bound.deviceId } })).disabledReason, 'restored');
    assert.deepEqual(await devices.getEligibleDevices(owner.id, new Date()), [], 'restored devices come back disabled');
    await devices.register(owner.id, again.id, input);
    assert.equal((await devices.getEligibleDevices(owner.id, new Date())).length, 1, 're-registering re-enables a restored device');

    assert.equal((await store.findAttempt(pendingEvent.id, bound.deviceId))?.status, 'canceled', 'rebind cannot revive restored queue');
    let sends = 0;
    const outbox = createMobilePushOutbox({ store, devices, provider: { name: 'fake', async send() { sends++; await new Promise(resolve => setTimeout(resolve, 20)); return { status: 'accepted', providerMessageId: 'integration' }; } } });
    const event = { userId: owner.id, source: 'links' as const, eventId: 'concurrent-event', severity: 'warning' as const, targetPath: '/admin/links', occurredAt: new Date(), expiresAt };
    await Promise.all(Array.from({ length: 8 }, () => outbox.enqueue(event)));
    assert.equal(await prisma.mobileEvent.count({ where: { eventId: event.eventId } }), 1);
    assert.equal(await prisma.mobilePushAttempt.count({ where: { event: { eventId: event.eventId } } }), 1);
    await Promise.all(Array.from({ length: 4 }, () => outbox.runBatch()));
    assert.equal(sends, 1, 'SKIP LOCKED must prevent concurrent duplicate sends');
    const leaseEvent = (await store.upsertEvent({ ...event, eventId: 'lease-event', title: '' })).event;
    await store.createAttempts(leaseEvent, [bound.deviceId], new Date());
    const leaseTime = new Date();
    const [first] = await store.leaseAttempts(leaseTime, 1, new Date(leaseTime.getTime() + 1000), 'old-owner');
    assert.equal(await store.finishAttempt(first.attempt.id, 'old-owner', { status: 'accepted', providerMessageId: 'late' }, new Date(leaseTime.getTime() + 1001)), false, 'expired lease rejects an outcome before reclamation');
    const [second] = await store.leaseAttempts(new Date(leaseTime.getTime() + 1001), 1, new Date(leaseTime.getTime() + 2000), 'new-owner');
    assert.equal(second.attempt.id, first.attempt.id);
    assert.equal(second.attempt.attempts, 2);
    assert.equal(await store.finishAttempt(first.attempt.id, 'old-owner', { status: 'accepted', providerMessageId: 'stale' }, new Date()), false);
    assert.equal(await store.finishAttempt(first.attempt.id, 'new-owner', { status: 'accepted', providerMessageId: 'current' }, new Date()), true);
    console.log('PASS PostgreSQL concurrent enqueue, SKIP LOCKED send, lease recovery, stale owner rejection and restored queue cancellation');

    await prisma.user.delete({ where: { id: owner.id } });
    assert.equal(await prisma.mobileDevice.count({ where: { userId: owner.id } }), 0);
    console.log('PASS phone bindings follow session deletion, expiry, restore and account deletion');
  }
} finally {
  await prisma.$disconnect();
  await fs.rm(temporary, { recursive: true, force: true });
}
