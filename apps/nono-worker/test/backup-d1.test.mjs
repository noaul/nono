import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tsImport } from 'tsx/esm/api';
import { Miniflare } from 'miniflare';

const { createCloudflareBackupModuleAdapters, createCloudflareBackupService } =
  await tsImport('../src/storage/r2-backup-center.ts', import.meta.url);
const { createBackupCenterService } =
  await tsImport('../../../packages/server/src/services/backup-center.service.ts', import.meta.url);
const { createBackupModuleAdapters } =
  await tsImport('../../../packages/server/src/services/backup-module-adapters.ts', import.meta.url);

const encode = (data) => Buffer.from(JSON.stringify(data));
const parse = (data) => JSON.parse(data.toString());
const hash = (data) => createHash('sha256').update(data).digest('hex');
const now = '2026-12-01T00:00:00.000Z';
const core = {
  kind: 'nono.core-backup', version: 2, module: 'nono', user: { displayName: 'Restored' },
  sites: [{ name: 'Alice', slug: 'alice', settings: { theme: 'light' } }],
  spaces: [
    { id: 1, ordinal: 1, slug: 'work', name: 'Work', isDefault: true, appearance: { theme: 'dark' } },
    { id: 2, ordinal: 3, slug: '3', name: 'Extra', visibility: 'public' },
  ],
  folders: [
    { id: 2, spaceId: 1, parentId: 1, name: 'Child' },
    { id: 1, spaceId: 1, name: 'Root' },
    { id: 3, spaceId: 2, name: 'Other' },
  ],
  links: [{ id: 1, folderId: 2, name: '恢复测试', url: 'https://a.test/A', tags: ['Index'], clickCount: 7 }],
  folderShares: [{ folderId: 2, spaceId: 1, tokenHash: 'hash', tokenEncrypted: 'encrypted' }],
  trashItems: [{ spaceId: 1, kind: 'bookmark', label: 'Deleted', entityId: 50, payload: { link: { folderId: 2, id: 50 } } }],
};

async function fixture(t) {
  const mf = new Miniflare({ workers: [{ config: {
    name: 'backup', compatibilityDate: '2026-12-01',
    manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default {}' } } },
    env: { DB: { type: 'd1', name: 'backup', id: 'backup' }, STORE: { type: 'r2', name: 'backup' } },
  } }] });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  const bucket = await mf.getR2Bucket('STORE');
  const schema = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8');
  const statements = schema.replace(/^--.*$/gm, '').split(/;\s*(?:\r?\n|$)/).map(s => s.trim()).filter(Boolean);
  await db.batch(statements.map(sql => db.prepare(sql)));
  for (const [id, name, owner] of [[1, 'owner', 1], [2, 'alice', 0]]) {
    await db.batch([
      db.prepare("INSERT INTO users(id, username, email, display_name, password_hash, role, is_owner, created_at, updated_at) VALUES (?, ?, ?, ?, 'sensitive', 'admin', ?, ?, ?)").bind(id, name, name+'@test', name, owner, now, now),
      db.prepare('INSERT INTO sites(user_id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').bind(id, name, name, now, now),
      db.prepare("INSERT INTO spaces(id, user_id, name, ordinal, slug, is_default, is_home, created_at, updated_at) VALUES (?, ?, ?, 1, '1', 1, ?, ?, ?)").bind(id, id, name, owner, now, now),
      db.prepare('INSERT INTO folders(id, user_id, space_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, id, id, name, now, now),
      db.prepare("INSERT INTO links(id, user_id, space_id, folder_id, name, url, url_normalized, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'https://b.test', 'https://b.test', ?, ?)").bind(id, id, id, id, name, now, now),
      db.prepare('INSERT INTO links_fts(link_id, user_id, space_id, tokens) VALUES (?, ?, ?, ?)').bind(id, id, id, name),
      db.prepare("INSERT INTO api_tokens(user_id, space_id, token_hash, token_prefix, name, created_at) VALUES (?, ?, ?, 'secret', ?, ?)").bind(id, id, name, name, now),
    ]);
  }
  const options = { getDb: () => db, getBucket: () => bucket, nodeskStore: { listAllStored: async () => [] } };
  const adapters = createCloudflareBackupModuleAdapters(options);
  const backupCenter = createBackupCenterService({ adapters, repo: { getConfig: async () => ({}) } });
  return { db, bucket, ...adapters, backupCenter, snapshots: createCloudflareBackupService({ ...options, backupCenter }) };
}

test('NoNo exports portable VPS v2 content only for the caller, even for the owner', async t => {
  const { nono } = await fixture(t);
  const vps = createBackupModuleAdapters({}).nono;
  for (const id of [1, 2]) {
    const body = await nono.export(id);
    const data = parse(body);
    assert.equal(data.kind, 'nono.core-backup');
    assert.equal(data.version, 2);
    assert.deepEqual(data.user, { displayName: id === 1 ? 'owner' : 'alice' });
    assert.doesNotMatch(body.toString(), /sensitive|secret|user_id|api_tokens|@test/);
    assert.deepEqual(data.links.map(link => link.name), [data.user.displayName]);
    await vps.validate(body);
  }
  await assert.rejects(nono.export(99), { statusCode: 404 });
});

test('VPS v2 remaps IDs and trash, keeps surviving token bindings, rebuilds CJK search and leaves others intact', async t => {
  const { db, nono } = await fixture(t);
  const owner = parse(await nono.export(1));
  await nono.restore(2, encode(core));
  const data = parse(await nono.export(2));
  const child = data.folders.find(f => f.name === 'Child');
  assert.equal(data.spaces[0].id, 2);
  assert.equal(data.spaces[0].appearance.theme, 'dark');
  assert.equal(data.sites[0].settings.theme, 'light');
  assert.equal(child.parentId, data.folders.find(f => f.name === 'Root').id);
  assert.equal(data.links[0].folderId, child.id);
  assert.equal(data.links[0].clickCount, 7);
  assert.equal(data.folderShares[0].folderId, child.id);
  assert.equal(data.trashItems[0].payload.link.folderId, child.id);
  assert.equal(await db.prepare('SELECT space_id FROM api_tokens WHERE user_id = 2').first('space_id'), 2);
  assert.equal(await db.prepare('SELECT space_ordinal_high_watermark FROM users WHERE id = 2').first('space_ordinal_high_watermark'), 3);
  assert.equal(await db.prepare("SELECT link_id FROM links_fts WHERE links_fts MATCH '恢复'").first('link_id'), data.links[0].id);
  assert.equal(await db.prepare("SELECT link_id FROM links_fts WHERE links_fts MATCH 'owner'").first('link_id'), 1);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM links_fts').first('n'), 2);
  assert.deepEqual({ ...parse(await nono.export(1)), exportedAt: owner.exportedAt }, owner);
  await nono.restore(2, encode(data));
  await createBackupModuleAdapters({}).nono.validate(await nono.export(2));
});

test('rejects full D1 imports, invalid hierarchy, homepage takeover, alias collisions and unsafe legacy restore', async t => {
  const { nono } = await fixture(t);
  await assert.rejects(nono.validate(encode({ kind: 'nono.d1-snapshot', version: 1, tables: { users: [] } })), { statusCode: 400 });
  for (const mutate of [
    b => { b.folders[1].parentId = 2; }, b => { b.folders[0].spaceId = 2; },
    b => { b.spaces[1].isDefault = true; }, b => { b.links[0].folderId = 500; },
    b => { b.folderShares[0].spaceId = 2; }, b => { b.trashItems[0].spaceId = 123; },
  ]) {
    const b = structuredClone(core);
    mutate(b);
    await assert.rejects(nono.validate(encode(b)), { statusCode: 400 });
  }
  for (const mutate of [b => { b.spaces[0].isHome = true; }, b => { b.sites[0].slug = 'OWNER'; }, b => { b.spaces[0].legacySlug = 'owner'; }]) {
    const b = structuredClone(core);
    mutate(b);
    await assert.rejects(nono.restore(2, encode(b)), { statusCode: 409 });
  }
  const legacy = encode({ ...core, version: 1, spaces: undefined, folderShares: undefined, trashItems: undefined });
  await nono.restore(2, legacy);
  assert.equal(parse(await nono.export(2)).spaces.length, 1);
  await nono.restore(2, encode(core));
  await assert.rejects(nono.restore(2, legacy), { statusCode: 409 });
});

test('a late D1 failure rolls back deletions, FTS and inserts as a single transaction', async t => {
  const { nono, db } = await fixture(t);
  await db.prepare("CREATE TRIGGER fail_trash BEFORE INSERT ON trash_items BEGIN SELECT RAISE(ABORT, 'forced failure'); END").run();
  const before = parse(await nono.export(2));
  await assert.rejects(nono.restore(2, encode(core)), /forced failure/);
  assert.deepEqual({ ...parse(await nono.export(2)), exportedAt: before.exportedAt }, before);
  assert.equal(await db.prepare("SELECT link_id FROM links_fts WHERE links_fts MATCH 'alice'").first('link_id'), 2);
});

test('only the owner can access NoDesk, full R2 snapshots verify body and nested integrity and never restore via NoNo', async t => {
  const { nono, nodesk, snapshots, bucket } = await fixture(t);
  await assert.rejects(nodesk.export(2), { statusCode: 403 });
  await assert.rejects(nodesk.restore(2, await nodesk.export(1)), { statusCode: 403 });
  const record = await snapshots.create();
  assert.deepEqual(await snapshots.verify(record.id), record);
  const bundle = parse((await snapshots.resolveDownload(record.id)).body);
  const full = Buffer.from(bundle.modules.nono.body, 'base64');
  assert.equal(parse(full).tables.users.length, 2);
  await assert.rejects(nono.restore(1, full), { statusCode: 400 });
  await assert.rejects(snapshots.restore(record.id), { statusCode: 501 });
  await assert.rejects(snapshots.drill(record.id), { statusCode: 501 });
  await assert.rejects(snapshots.remove('../test'), { statusCode: 400 });
  const key = 'snapshots/' + record.id;
  await bucket.put(key + '.json', Buffer.alloc(record.size));
  await assert.rejects(snapshots.verify(record.id), { statusCode: 409 });
  await assert.rejects(snapshots.resolveDownload(record.id), { statusCode: 409 });
  bundle.modules.nono.sha256 = '0'.repeat(64);
  const bad = encode(bundle);
  await bucket.put(key + '.json', bad);
  await bucket.put(key + '.meta.json', encode({ ...record, size: bad.length, sha256: hash(bad) }));
  await assert.rejects(snapshots.verify(record.id), { statusCode: 409 });
  await bucket.delete(key + '.json');
  await assert.rejects(snapshots.verify(record.id), { statusCode: 404 });
});
