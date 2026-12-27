import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { MemoryRepository } from '../src/services/repository.js';
import { runScheduledLinkHealthCheck } from '../src/services/link-health.scheduler.js';
import type { AppServices } from '../src/types.js';

const password = 'Test1-' + crypto.randomUUID();
const registrationPolicy = { inviteOnly: false, turnstile: false, verifyEmail: false };
const signup = { username: 'reader', password, email: 'reader@example.test' };
const health = { linkHealthCheck: { enabled: true } };

describe('deployment policies', () => {
  let app: FastifyInstance;
  afterEach(async () => {
    vi.unstubAllEnvs();
    await app?.close();
  });

  async function start(deploymentTarget?: 'cloudflare') {
    const repo = new MemoryRepository(false);
    const safeRequester = vi.fn(async () => ({ statusCode: 200, headers: {}, body: Buffer.alloc(0), finalUrl: 'https://example.test/' }));
    const registrationMail = vi.fn(async () => {});
    const findMany = vi.fn(async () => []);
    app = await buildApp({
      deploymentTarget, repo, registrationMail, safeRequester,
      prisma: { link: { findMany } } as any,
      sessionSecret: 'test-session-secret-that-is-long-enough', encryptionKey: 'ab'.repeat(32),
    });
    const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { username: 'admin', password } });
    expect(setup.statusCode).toBe(200);
    const headers = { cookie: String(setup.headers['set-cookie']).split(';')[0] };
    const request = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => app.inject({ method, url, headers, payload });
    const get = async (url: string) => (await request('GET', url)).json().data;
    return { request, get, repo, registrationMail, safeRequester, findMany };
  }

  it('blocks Cloudflare manual scans, repairs, filters and toggles even for a previously enabled site', async () => {
    const { request, repo, safeRequester } = await start('cloudflare');
    await repo.updateSite(1, { settings: health });
    const link = (await request('POST', '/api/admin/links', { url: 'https://example.test/' })).json().data;
    expect.soft(link).toMatchObject({ healthCheckEnabled: false, healthCheckUnavailable: true });
    expect.soft((await request('POST', '/api/admin/links', { url: 'https://example.test/2', healthCheckEnabled: true })).statusCode).toBe(403);
    expect.soft((await request('PUT', '/api/admin/site', { settings: health })).statusCode).toBe(403);
    for (const action of ['health-check', 'health-repair']) {
      expect.soft((await request('POST', '/api/admin/links/' + action, { ids: [link.id] })).statusCode).toBe(403);
    }
    for (const healthCheckEnabled of [true, false]) {
      expect.soft((await request('PUT', '/api/admin/links/' + link.id, { healthCheckEnabled })).statusCode).toBe(403);
    }
    expect.soft((await request('GET', '/api/admin/links/search?q=example&health=issues')).statusCode).toBe(403);
    expect(safeRequester).not.toHaveBeenCalled();
  });

  it('masks legacy Cloudflare health data and leaves unrelated changes and notifications working', async () => {
    const { request, get, repo, findMany } = await start('cloudflare');
    await repo.updateSite(1, { settings: health });
    const link = (await request('POST', '/api/admin/links', { url: 'https://example.test/' })).json().data;
    await repo.updateLink({ userId: 1, spaceId: 1 }, link.id, { healthCheckEnabled: true, healthStatus: 'broken' });
    expect.soft((await get('/api/admin/site')).settings.linkHealthCheck.enabled).toBe(false);
    expect.soft((await get('/api/admin/spaces')).items[0].linkHealthCheckEnabled).toBe(false);
    expect.soft((await get('/api/admin/overview')).links.data).toMatchObject({ healthCheckEnabled: false, total: 1, broken: 0 });
    expect.soft((await get('/api/admin/links'))[0]).toMatchObject({ healthCheckEnabled: false, healthStatus: null });
    expect.soft((await request('PUT', '/api/admin/site', { settings: { theme: 'dark' } })).json().data.settings)
      .toMatchObject({ theme: 'dark', linkHealthCheck: { enabled: false } });
    expect((await get('/api/admin/notifications?sources=links')).items).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it.each(['cloudflare', undefined] as const)('persists the correct link check default for HTML imports on %s', async (target) => {
    const { request, repo } = await start(target);
    const html = '<DL><p><DT><A HREF="https://example.test/docs">Docs</A></DL><p>';
    const imported = await request('POST', '/api/admin/bookmarks/import', { html });
    expect(imported.json().data.addedLinks).toBe(1);
    expect(repo.links[0].healthCheckEnabled).toBe(target !== 'cloudflare');
  });

  it('keeps Cloudflare mobile saves and replays free of link checks', async () => {
    const { request, repo } = await start('cloudflare');
    const body = { url: 'https://example.test/mobile', requestId: 'mobile-share-001' };
    const save = async () => (await request('POST', '/api/mobile/bookmarks', body)).json().data;
    const link = await save();
    expect.soft(link.healthCheckEnabled).toBe(false);
    await repo.updateLink({ userId: 1, spaceId: 1 }, link.id, { healthCheckEnabled: true, healthStatus: 'broken' });
    expect(await save()).toMatchObject({ healthCheckEnabled: false, healthStatus: null });
  });

  it('skips Cloudflare scheduled checks before reading users', async () => {
    const repo = new MemoryRepository(false);
    const readUsers = vi.spyOn(repo, 'listUsers');
    expect(await runScheduledLinkHealthCheck({ repo, deploymentTarget: 'cloudflare' } as AppServices, 1000)).toEqual({ checked: 0, failed: 0 });
    expect(readUsers).not.toHaveBeenCalled();
  });

  it('hides the relay, rejects SMTP and verification on Cloudflare, and keeps ordinary registration', async () => {
    vi.stubEnv('REGISTRATION_RELAY_URL', 'https://relay.example.test/');
    vi.stubEnv('REGISTRATION_RELAY_TOKEN', 'test-only');
    vi.stubEnv('REGISTRATION_FROM', 'relay@example.test');
    const { request, get, registrationMail } = await start('cloudflare');
    const smtp = { host: 'smtp.example.test', user: 'relay', port: 587, from: 'relay@example.test', password };
    for (const patch of [{ verifyEmail: true }, { smtp }]) {
      expect.soft((await request('PUT', '/api/admin/config', { registrationPolicy: { ...registrationPolicy, ...patch } })).statusCode).toBe(403);
    }
    const config = (await get('/api/admin/config')).registrationPolicy;
    expect.soft(config).toMatchObject({ verifyEmail: false, smtpConfigured: false, relayConfigured: false });
    expect.soft(config.relayFrom).toBeUndefined();
    expect((await request('PUT', '/api/admin/config', { allowRegistration: true, registrationPolicy })).statusCode).toBe(200);
    expect.soft((await request('POST', '/api/auth/register', { ...signup, emailCode: '123456' })).statusCode).toBe(403);
    expect((await request('POST', '/api/auth/register', signup)).statusCode).toBe(200);
    expect(registrationMail).not.toHaveBeenCalled();
  });

  it('fails closed on inherited Cloudflare email requirements until the admin explicitly disables verification', async () => {
    const { request, get, repo, registrationMail } = await start('cloudflare');
    await repo.updateConfig({ allowRegistration: true, registrationPolicy: { ...registrationPolicy, revision: 'old', smtp: 'stored', verifyEmail: true } });
    const reserve = vi.spyOn(repo.registration, 'reserve');
    expect.soft(await get('/api/auth/session')).toMatchObject({ registrationOpen: false, registration: { verifyEmail: false } });
    expect.soft((await get('/api/admin/config')).registrationPolicy).toMatchObject({ verifyEmail: false, smtpConfigured: false });
    expect.soft((await request('POST', '/api/auth/email-code', { email: signup.email })).statusCode).toBe(403);
    expect.soft((await request('POST', '/api/auth/register', signup)).statusCode).toBe(403);
    expect.soft(reserve).not.toHaveBeenCalled();
    expect.soft(registrationMail).not.toHaveBeenCalled();
    expect((await request('PUT', '/api/admin/config', { registrationPolicy: { ...registrationPolicy, inviteOnly: true } })).statusCode).toBe(200);
    expect(await get('/api/auth/session')).toMatchObject({ registrationOpen: true, registration: { inviteOnly: true } });
    expect((await repo.getConfig()).registrationPolicy?.smtp).toBeUndefined();
    expect((await request('POST', '/api/auth/register', signup)).statusCode).toBe(400);
  });

  it('retains the VPS defaults for link checks and registration relay', async () => {
    vi.stubEnv('REGISTRATION_RELAY_URL', 'https://relay.example.test/');
    vi.stubEnv('REGISTRATION_RELAY_TOKEN', 'test-only');
    vi.stubEnv('REGISTRATION_FROM', 'relay@example.test');
    const { request, safeRequester, registrationMail } = await start();
    expect((await request('PUT', '/api/admin/site', { settings: health })).statusCode).toBe(200);
    const link = (await request('POST', '/api/admin/links', { url: 'https://example.test/' })).json().data;
    expect(link.healthCheckEnabled).toBe(true);
    expect((await request('POST', '/api/admin/links/health-check', { ids: [link.id] })).statusCode).toBe(200);
    expect(safeRequester).toHaveBeenCalledOnce();
    const config = await request('PUT', '/api/admin/config', { allowRegistration: true, registrationPolicy: { ...registrationPolicy, verifyEmail: true } });
    expect(config.json().data.registrationPolicy).toMatchObject({ verifyEmail: true, relayConfigured: true, relayFrom: 'relay@example.test' });
    expect((await request('POST', '/api/auth/email-code', { email: signup.email })).statusCode).toBe(200);
    expect(registrationMail).toHaveBeenCalledOnce();
  });
});
