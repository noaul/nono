import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { MemoryRepository } from '../src/services/repository.js';

const sessionSecret = 'test-session-secret-that-is-long-enough';
const encryptionKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

describe('GET /api/admin/overview', () => {
  let app: FastifyInstance;
  afterEach(async () => { await app?.close(); });

  async function start(options: { backupDown?: boolean } = {}) {
    const repo = new MemoryRepository(false);
    app = await buildApp({
      repo,
      sessionSecret,
      encryptionKey,
      prisma: {} as any,
      notificationService: { list: vi.fn(async () => ({ items: [], unreadCount: 7, urgentUnreadCount: 2, generatedAt: '' })) } as any,
      backupAutomationService: { get: vi.fn(async () => options.backupDown ? Promise.reject(new Error('backup unavailable')) : ({ settings: { enabled: true }, status: { lastSuccessAt: '2026-10-01T03:00:00.000Z', lastFailureAt: null, lastError: null } })) } as any,
      });
    const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { username: 'nono', email: 'admin@nono.test', password: 'Password2026!' } });
    const cookie = String(setup.headers['set-cookie']).split(';', 1)[0];
    return { repo, cookie };
  }

  it('gathers every product', async () => {
    const { repo, cookie } = await start();
    const folder = await repo.createFolder({ userId: 1, name: 'F', sortOrder: 1 } as any);
    await repo.createLink({ folderId: folder.id, name: 'Dead', url: 'https://dead.test/', sortOrder: 1, healthStatus: 'broken' } as any);
    await repo.createLink({ folderId: folder.id, name: 'Muted', url: 'https://muted.test/', sortOrder: 2, healthStatus: 'broken', healthCheckEnabled: false } as any);
    await repo.createLink({ folderId: folder.id, name: 'Fine', url: 'https://ok.test/', sortOrder: 3, healthStatus: 'ok' } as any);

    await repo.createLink({ folderId: folder.id, name: 'New', url: 'https://new.test/', sortOrder: 4, healthStatus: null } as any);
    const defaultOff = await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie } });
    expect(defaultOff.statusCode).toBe(200);
    expect(defaultOff.json().data.links).toEqual({
      state: 'ok',
      data: { total: 4, healthCheckEnabled: false, unchecked: 0, broken: 0, examples: [] },
    });

    await app.inject({ method: 'PUT', url: '/api/admin/site', headers: { cookie }, payload: { settings: { linkHealthCheck: { enabled: true } } } });
    const response = await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie } });
    expect(response.statusCode).toBe(200);
    const data = response.json().data;
    expect(data.notifications).toEqual({ state: 'ok', data: { unread: 7, urgent: 2 } });
    expect(data.links).toEqual({
      state: 'ok',
      data: { total: 4, healthCheckEnabled: true, unchecked: 1, broken: 1, examples: [{ id: expect.any(Number), name: 'Dead', url: 'https://dead.test/' }] },
    });
    expect(data.backup).toMatchObject({ state: 'ok', data: { enabled: true, lastSuccessAt: '2026-10-01T03:00:00.000Z' } });
    expect(data).not.toHaveProperty('nomoney');
    expect(data).not.toHaveProperty('nostar');
  });

  it('uses the selected space for the summary and rejects a stale selection', async () => {
    const { repo, cookie } = await start();
    const work = await repo.createSpace(1, { name: 'Work', slug: 'work' });
    const folder = await repo.createFolder({ userId: 1, name: 'Root', sortOrder: 1 } as any);
    await repo.createLink({ folderId: folder.id, name: 'Personal', url: 'https://example.org/', sortOrder: 1 } as any);
    const get = (id: number) => app.inject({ url: '/api/admin/overview', headers: { cookie, 'x-space-id': String(id) } });
    expect((await get(work.id)).json().data.links.data.total).toBe(0);
    expect((await get(999999)).statusCode).toBe(404);
    const nav = (await app.inject({ url: '/api/navigation/nono', headers: { cookie } })).json().data;
    expect(nav.spaces.map((s: {path: string}) => s.path)).toEqual(['/', '/work']);
  });

  it('isolates a failing product block', async () => {
    const { cookie } = await start({ backupDown: true });
    const data = (await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie } })).json().data;
    expect(data.backup).toEqual({ state: 'unavailable', error: 'backup unavailable' });
    expect(data.notifications).toEqual({ state: 'ok', data: { unread: 7, urgent: 2 } });
  });

  it('is limited to administrators with a browser session', async () => {
    const { repo, cookie } = await start();
    expect((await app.inject({ method: 'GET', url: '/api/admin/overview' })).statusCode).toBe(401);

    await repo.updateConfig({ allowRegistration: true } as any);
    await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'reader', email: 'r@nono.test', password: 'Reader2026!' } });
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'reader', password: 'Reader2026!' } });
    const readerCookie = String(login.headers['set-cookie']).split(';', 1)[0];
    expect((await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie: readerCookie } })).statusCode).toBe(403);

    const created = await app.inject({ method: 'POST', url: '/api/admin/tokens', headers: { cookie }, payload: { name: 'cli', scopes: ['*'] } });
    const bearer = await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { authorization: `Bearer ${created.json().data.token}` } });
    expect(bearer.statusCode).toBe(403);
  });
});
