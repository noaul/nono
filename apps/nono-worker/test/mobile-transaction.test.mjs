import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Miniflare } from 'miniflare';
import { tsImport } from 'tsx/esm/api';

const { createD1MobileStore } = await tsImport('../src/storage/d1-mobile-store.ts', import.meta.url);
const { createMobileDeviceService, MAX_MOBILE_DEVICES_PER_USER } =
  await tsImport('../../../packages/server/src/services/mobile-devices.service.ts', import.meta.url);

const now = new Date('2026-12-27T12:00:00Z');

async function fixture(t) {
  const mf = new Miniflare({
    workers: [{
      config: {
        name: 'mobile-test',
        compatibilityDate: '2026-12-01',
        manifest: {
          mainModule: 'index.js',
          modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response(); } };' } },
        },
        env: { DB: { type: 'd1', id: 'mobile-test', name: 'mobile-test' } },
      },
    }],
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  const sql = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8');
  const schema = sql.replace(/^--.*$/gm, '').split(/;\s*(?:\r?\n|$)/).map(s => s.trim()).filter(Boolean);
  await db.batch(schema.map(s => db.prepare(s)));
  await db.prepare(`INSERT INTO users (id, username, email, display_name, password_hash, created_at, updated_at)
    VALUES (1, 'one', 'a@example.test', 'One', 'x', ?1, ?1), (2, 'two', 'b@example.test', 'Two', 'x', ?1, ?1)`)
    .bind(now.toISOString()).run();
  await db.prepare(`INSERT INTO auth_sessions (id, user_id, token_hash, last_seen_at, expires_at, created_at)
    VALUES ('s1', 1, 'one', ?1, ?2, ?1), ('s2', 2, 'two', ?1, ?2, ?1)`)
    .bind(now.toISOString(), new Date(now.getTime() + 86400000).toISOString()).run();

  const batches = [];
  const store = createD1MobileStore(() => ({
    prepare: sql => db.prepare(sql),
    batch(statements) {
      batches.push(statements.length);
      return db.batch(statements);
    },
  }));
  const mobile = createMobileDeviceService({ store, encryptionKey: randomBytes(32).toString('hex'), now: () => now });
  const register = (userId, installationId, registrationId) => mobile.register(userId, `s${userId}`, {
    installationId, provider: 'xiaomi', registrationId, appVersion: '1.0.0',
  });
  return { store, batches, register, mobile };
}

test('quota failure preserves the other account’s revoked binding and its push attempts', async t => {
  const { store, register, batches, mobile } = await fixture(t);
  const holder = await register(2, 'old-phone', 'shared');
  await mobile.revoke(holder.deviceId, holder.revokeToken);
  const { event } = await store.upsertEvent({
    userId: 2, source: 'test', eventId: 'event', severity: 'info', title: 'Test', targetPath: '/',
    occurredAt: now, expiresAt: new Date(now.getTime() + 60000),
  });
  await store.createAttempts(event, [holder.deviceId], now);
  for (let i = 0; i < MAX_MOBILE_DEVICES_PER_USER; i++) await register(1, `phone-${i}`, `token-${i}`);
  batches.length = 0;
  await assert.rejects(register(1, 'new-phone', 'shared'), { statusCode: 409, message: /At most/ });
  assert.ok(await store.getDevice(holder.deviceId));
  assert.ok(await store.findAttempt(event.id, holder.deviceId));
  assert.deepEqual(batches, []);

  // Replacing one's own binding frees a slot before the service checks the limit.
  const replacement = await register(1, 'new-phone', 'token-0');
  assert.deepEqual(batches, [2]);
  const devices = await store.listDevices(1);
  assert.equal(devices.length, MAX_MOBILE_DEVICES_PER_USER);
  assert.ok(devices.some(d => d.id === replacement.deviceId));
  assert.ok(!devices.some(d => d.installationId === 'phone-0'));
});

test('takeover batches the delete with the update and keeps the installation ID', async t => {
  const { store, register, batches, mobile } = await fixture(t);
  const mine = await register(1, 'my-phone', 'previous');
  const holder = await register(2, 'old-phone', 'shared');
  await mobile.revoke(holder.deviceId, holder.revokeToken);
  await mobile.revoke(mine.deviceId, mine.revokeToken);
  batches.length = 0;
  const updated = await register(1, 'my-phone', 'shared');
  assert.deepEqual(batches, [2]);
  assert.equal(updated.deviceId, mine.deviceId);
  assert.equal(await store.getDevice(holder.deviceId), null);
  const saved = await store.getDevice(mine.deviceId);
  assert.equal(mobile.decryptRegistration(saved), 'shared');
  assert.equal(saved.enabled, true);
  assert.equal(saved.revokedAt, null);
  assert.equal(saved.disabledReason, null);
});

test('a failed SQL write rolls back the preceding delete in D1', async t => {
  const { store, register, batches } = await fixture(t);
  const holder = await register(1, 'old-phone', 'shared');
  const mine = await register(1, 'my-phone', 'previous');
  batches.length = 0;
  await assert.rejects(store.transaction(async tx => {
    await tx.deleteDevice(holder.deviceId);
    await tx.updateDevice(mine.deviceId, { sessionId: 'missing-session' });
  }), /FOREIGN KEY/i);
  assert.ok(await store.getDevice(holder.deviceId));
  assert.equal((await store.getDevice(mine.deviceId)).sessionId, 's1');
  assert.deepEqual(batches, [2]);
});

test('an exception after staging an update discards all writes', async t => {
  const { store, register, batches } = await fixture(t);
  const mine = await register(1, 'my-phone', 'previous');
  batches.length = 0;
  await assert.rejects(store.transaction(async tx => {
    const staged = await tx.updateDevice(mine.deviceId, { appVersion: '2.0.0' });
    assert.equal((await tx.findDeviceByInstallation(1, 'my-phone')).appVersion, '2.0.0');
    assert.equal((await tx.findDeviceByHash('xiaomi', staged.registrationHash)).appVersion, '2.0.0');
    assert.equal(await tx.countDevices(1), 1);
    await tx.deleteDevice(mine.deviceId);
    assert.equal(await tx.findDeviceByInstallation(1, 'my-phone'), null);
    assert.equal(await tx.findDeviceByHash('xiaomi', staged.registrationHash), null);
    assert.equal(await tx.countDevices(1), 0);
    assert.equal((await store.getDevice(mine.deviceId)).appVersion, '1.0.0');
    throw new Error('abort registration');
  }), /abort registration/);
  assert.equal((await store.getDevice(mine.deviceId)).appVersion, '1.0.0');
  assert.deepEqual(batches, []);
});
