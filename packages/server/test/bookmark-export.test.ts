import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { MemoryRepository } from '../src/services/repository.js';
import { createBookmarkExportService } from '../src/services/bookmark-export.service.js';
import { BackupOperationGate } from '../src/services/backup-jobs.service.js';

const sessionSecret = 'test-session-secret-that-is-long-enough';
const encryptionKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function fakeWebDav(configured = true) {
  const files = new Map<string, string>();
  return {
    files,
    isWebDavConfigured: vi.fn(async () => configured),
    writeWebDavFile: vi.fn(async (folder: string, name: string, body: Buffer) => {
      files.set(`${folder}/${name}`, body.toString('utf8'));
      return `/nono/${folder}/${name}`;
    }),
    deleteWebDavFile: vi.fn(async (folder: string, name: string) => {
      files.delete(`${folder}/${name}`);
    }),
  };
}

async function seededRepo() {
  const repo = new MemoryRepository(false);
  const user = await repo.createUser({ username: 'admin', email: 'a@x', displayName: 'A', passwordHash: 'x', role: 'admin' });
  const folder = await repo.createFolder({ userId: user.id, name: 'Tools', sortOrder: 0 });
  await repo.createLink({ folderId: folder.id, name: 'GitHub', url: 'https://github.com/', sortOrder: 0 });
  return { repo, user };
}

describe('bookmark export to WebDAV', () => {
  it('uploads a timestamped HTML file plus bookmarks-latest.html and keeps only the newest files', async () => {
    const { repo, user } = await seededRepo();
    const webdav = fakeWebDav();
    const clock = { now: new Date('2026-10-06T01:02:03Z') };
    const service = createBookmarkExportService({ repo, backupCenter: webdav, now: () => clock.now, timeZone: 'Asia/Shanghai' });
    await service.update(user.id, { enabled: true, cadence: 'daily', hour: 4, weekday: 1, keep: 2 });

    for (const time of ['2026-10-06T01:02:03Z', '2026-10-07T01:02:03Z', '2026-10-08T01:02:03Z']) {
      clock.now = new Date(time);
      await service.runNow(user.id);
    }

    expect([...webdav.files.keys()].sort()).toEqual([
      'bookmarks/bookmarks-20261007-090203.html',
      'bookmarks/bookmarks-20261008-090203.html',
      'bookmarks/bookmarks-latest.html',
    ]);
    expect(webdav.files.get('bookmarks/bookmarks-latest.html')).toContain('HREF="https://github.com/"');
    const snapshot = await service.get();
    expect(snapshot.status).toMatchObject({ lastFile: 'bookmarks-20261008-090203.html', lastError: null, webDavConfigured: true });
  });

  it('runs once per schedule slot, and only when enabled with WebDAV configured', async () => {
    const { repo, user } = await seededRepo();
    const webdav = fakeWebDav();
    const clock = { now: new Date('2026-10-06T19:30:00Z') }; // 03:30 on the 7th in Shanghai
    const service = createBookmarkExportService({ repo, backupCenter: webdav, now: () => clock.now, timeZone: 'Asia/Shanghai' });

    expect(await service.runDue()).toEqual({ ran: false });
    await service.update(user.id, { enabled: true, cadence: 'daily', hour: 4, weekday: 1, keep: 5 });
    expect(await service.runDue()).toEqual({ ran: true }); // catches up the slot on the 6th
    expect(await service.runDue()).toEqual({ ran: false });
    clock.now = new Date('2026-10-06T20:05:00Z'); // 04:05 on the 7th
    expect(await service.runDue()).toEqual({ ran: true });
    expect(webdav.writeWebDavFile).toHaveBeenCalledTimes(4);
  });

  it('records a failure, keeps the slot and does not retry it', async () => {
    const { repo, user } = await seededRepo();
    const webdav = fakeWebDav();
    webdav.writeWebDavFile.mockRejectedValue(new Error('WebDAV upload failed (HTTP 507)'));
    const service = createBookmarkExportService({ repo, backupCenter: webdav, now: () => new Date('2026-10-06T21:00:00Z') });
    await service.update(user.id, { enabled: true, cadence: 'daily', hour: 4, weekday: 1, keep: 5 });

    expect(await service.runDue()).toEqual({ ran: true });
    expect(await service.runDue()).toEqual({ ran: false });
    expect((await service.get()).status.lastError).toContain('HTTP 507');
  });

  it('does not export after the schedule owner loses administrator access', async () => {
    const { repo, user } = await seededRepo();
    await repo.createUser({ username: 'second-admin', email: 'second@x', displayName: 'Second', passwordHash: 'x', role: 'admin' });
    const webdav = fakeWebDav();
    const service = createBookmarkExportService({ repo, backupCenter: webdav });
    await service.update(user.id, { enabled: true, cadence: 'daily', hour: 4, weekday: 1, keep: 5 });
    await repo.updateUser(user.id, { role: 'user' });

    expect(await service.runDue()).toEqual({ ran: false });
    expect(webdav.files.size).toBe(0);
  });

  it('exports all active spaces grouped by space, handles archived initial spaces, same folder names, empty spaces, and preserves previous export on read failure', async () => {
    const repo = new MemoryRepository(false);
    const user = await repo.createUser({
      username: 'owner',
      email: 'owner@x',
      displayName: 'Personal',
      passwordHash: 'x',
      role: 'admin',
      membership: 'vip',
    });
    const initialSpace = (await repo.getInitialSpace(user.id))!;
    const workSpace = await repo.createSpace(user.id, { name: 'Work', slug: 'work' });
    const emptySpace = await repo.createSpace(user.id, { name: 'Scratch', slug: 'scratch' });

    const personalTools = await repo.createFolder({ userId: user.id, spaceId: initialSpace.id, name: 'Tools', sortOrder: 10 });
    await repo.createLink({ folderId: personalTools.id, name: 'Personal Site', url: 'https://personal.example/', sortOrder: 10 });
    const workTools = await repo.createFolder({ userId: user.id, spaceId: workSpace.id, name: 'Tools', sortOrder: 10 });
    await repo.createLink({ folderId: workTools.id, name: 'Work Site', url: 'https://work.example/', sortOrder: 10 });

    await repo.updateSpace({ userId: user.id, spaceId: workSpace.id }, { makeDefault: true });

    const webdav = fakeWebDav();
    const clock = { now: new Date('2026-10-10T01:00:00Z') };
    const service = createBookmarkExportService({ repo, backupCenter: webdav, now: () => clock.now, timeZone: 'Asia/Shanghai' });
    await service.runNow(user.id);

    const bothHtml = webdav.files.get('bookmarks/bookmarks-latest.html')!;
    expect(bothHtml).toContain('>Personal</H3>');
    expect(bothHtml).toContain('>Work</H3>');
    expect(bothHtml).toContain('>Scratch</H3>');
    expect(bothHtml).toContain('HREF="https://personal.example/"');
    expect(bothHtml).toContain('HREF="https://work.example/"');
    expect(bothHtml.match(/>Tools<\/H3>/g)).toHaveLength(2);
    expect(emptySpace.name).toBe('Scratch');

    // Archiving the original ordinal=1 space must succeed and exclude its bookmarks.
    await repo.updateSpace({ userId: user.id, spaceId: initialSpace.id }, { archived: true });
    clock.now = new Date('2026-10-10T02:00:00Z');
    await service.runNow(user.id);
    const afterArchiveHtml = webdav.files.get('bookmarks/bookmarks-latest.html')!;
    expect(afterArchiveHtml).not.toContain('HREF="https://personal.example/"');
    expect(afterArchiveHtml).toContain('>Work</H3>');
    expect(afterArchiveHtml).toContain('HREF="https://work.example/"');

    // A failure reading any active space must keep the last successful bookmarks-latest.html intact.
    vi.spyOn(repo, 'listLinks').mockRejectedValueOnce(new Error('transient read error'));
    clock.now = new Date('2026-10-10T03:00:00Z');
    await expect(service.runNow(user.id)).rejects.toThrow('transient read error');
    expect(webdav.files.get('bookmarks/bookmarks-latest.html')).toBe(afterArchiveHtml);
    expect((await service.get()).status.lastError).toContain('transient read error');
  });
});

describe('bookmark export routes', () => {
  let app: FastifyInstance;
  afterEach(async () => app?.close());

  it('excludes scheduled-export mutations while a backup or restore owns the dataset', async () => {
    const gate = new BackupOperationGate();
    app = await buildApp({ repo: new MemoryRepository(false), sessionSecret, encryptionKey, backupOperationGate: gate, backupCenterService: fakeWebDav() } as any);
    const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { username: 'admin', email: 'a@nono.test', displayName: 'Admin', password: 'Password2026!' } });
    const cookie = String(setup.headers['set-cookie']).split(';', 1)[0];
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const restore = gate.runExclusive(() => pending);
    try {
      expect((await app.inject({ method: 'PUT', url: '/api/admin/config', headers: { cookie }, payload: { settings: { theme: 'dark' } } })).statusCode).toBe(409);
      expect((await app.inject({ method: 'PUT', url: '/api/admin/bookmark-export', headers: { cookie }, payload: { enabled: true, cadence: 'daily', hour: 4, weekday: 1, keep: 5 } })).statusCode).toBe(409);
      expect((await app.inject({ method: 'POST', url: '/api/admin/bookmark-export/run', headers: { cookie } })).statusCode).toBe(409);
    } finally {
      finish();
      await restore;
    }
  });

  it('protects export and WebDAV state from the general configuration API', async () => {
    const repo = new MemoryRepository(false);
    app = await buildApp({ repo, sessionSecret, encryptionKey } as any);
    const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { username: 'admin', email: 'a@nono.test', displayName: 'Admin', password: 'Password2026!' } });
    const cookie = String(setup.headers['set-cookie']).split(';', 1)[0];
    const settings = { enabled: true, cadence: 'daily', hour: 4, weekday: 1, keep: 5 };
    await app.inject({ method: 'PUT', url: '/api/admin/bookmark-export', headers: { cookie }, payload: settings });
    const saved = (await repo.getConfig()).settings.bookmarkWebdavExport;
    await repo.updateConfig({ settings: { ...(await repo.getConfig()).settings, backupCenterWebdav: { passwordEncrypted: 'keep' } } });
    const token = (await app.inject({ method: 'POST', url: '/api/admin/tokens', headers: { cookie }, payload: { name: 'All', scopes: ['*'] } })).json().data.token;

    for (const headers of [{ cookie }, { authorization: `Bearer ${token}` }]) {
      for (const key of ['bookmarkWebdavExport', 'backupCenterWebdav']) {
        const denied = await app.inject({ method: 'PUT', url: '/api/admin/config', headers, payload: { settings: { [key]: { enabled: true, userId: 999 } } } });
        expect(denied.statusCode).toBe('cookie' in headers ? 400 : 403);
      }
    }
    const updated = await app.inject({ method: 'PUT', url: '/api/admin/config', headers: { cookie }, payload: { settings: { theme: 'dark' } } });
    expect(updated.statusCode).toBe(200);
    expect((await repo.getConfig()).settings).toMatchObject({ theme: 'dark', bookmarkWebdavExport: saved, backupCenterWebdav: { passwordEncrypted: 'keep' } });
  });

  it('requires an administrator session and validates settings', async () => {
    app = await buildApp({ repo: new MemoryRepository(false), sessionSecret, encryptionKey } as any);
    const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { username: 'admin', email: 'a@nono.test', displayName: 'Admin', password: 'Password2026!' } });
    const cookie = String(setup.headers['set-cookie']).split(';', 1)[0];

    const initial = (await app.inject({ method: 'GET', url: '/api/admin/bookmark-export', headers: { cookie } })).json().data;
    expect(initial).toMatchObject({ settings: { enabled: false, cadence: 'daily' }, status: { webDavConfigured: false } });

    const saved = await app.inject({ method: 'PUT', url: '/api/admin/bookmark-export', headers: { cookie }, payload: { enabled: true, cadence: 'weekly', hour: 6, weekday: 0, keep: 8 } });
    expect(saved.json().data.settings).toEqual({ enabled: true, cadence: 'weekly', hour: 6, weekday: 0, keep: 8 });
    expect((await app.inject({ method: 'PUT', url: '/api/admin/bookmark-export', headers: { cookie }, payload: { enabled: true, cadence: 'daily', hour: 30, weekday: 0, keep: 8 } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/admin/bookmark-export/run', headers: { cookie } })).statusCode).toBe(400);

    const token = (await app.inject({ method: 'POST', url: '/api/admin/tokens', headers: { cookie }, payload: { name: 'All', scopes: ['*'] } })).json().data.token;
    expect((await app.inject({ method: 'GET', url: '/api/admin/bookmark-export', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(403);
  });
});

describe('backup center WebDAV file helpers', () => {
  it('creates the folder, uploads with basic auth, deletes, and rejects path tricks', async () => {
    const { createBackupCenterService } = await import('../src/services/backup-center.service.js');
    const repo = new MemoryRepository(false);
    const calls: Array<{ url: string; method: string; auth: string }> = [];
    const request = vi.fn(async (url: string, options: any) => {
      calls.push({ url, method: options.method, auth: options.headers.authorization });
      return { statusCode: options.method === 'MKCOL' ? 405 : options.method === 'DELETE' ? 404 : 201, headers: {}, body: Buffer.alloc(0) };
    });
    const center = createBackupCenterService({ repo, encryptionKey, adapters: {} as any, request: request as any });
    expect(await center.isWebDavConfigured()).toBe(false);
    await center.saveWebDavConfig({ url: 'https://dav.example/remote.php/dav/files/me', username: 'me', password: 'secret' });
    expect(await center.isWebDavConfigured()).toBe(true);

    await center.writeWebDavFile('bookmarks', 'bookmarks-latest.html', Buffer.from('<html>'), 'text/html');
    await center.deleteWebDavFile('bookmarks', 'bookmarks-old.html');

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'MKCOL https://dav.example/remote.php/dav/files/me/nono/',
      'MKCOL https://dav.example/remote.php/dav/files/me/nono/bookmarks/',
      'PUT https://dav.example/remote.php/dav/files/me/nono/bookmarks/bookmarks-latest.html',
      'DELETE https://dav.example/remote.php/dav/files/me/nono/bookmarks/bookmarks-old.html',
    ]);
    expect(calls[2].auth).toBe(`Basic ${Buffer.from('me:secret').toString('base64')}`);
    await expect(center.writeWebDavFile('bookmarks', '../batches/index.json', Buffer.alloc(0), 'text/plain')).rejects.toThrow('Invalid WebDAV file name');
    await expect(center.deleteWebDavFile('../', 'x.html')).rejects.toThrow('Invalid WebDAV file name');
  });
});
