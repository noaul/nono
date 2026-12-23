import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { MemoryRepository } from '../src/services/repository.js';

const password = 'SecureRegistration2026';

describe('registration', () => {
  it('requires initialization and atomically claims an unreserved username and site address', async () => {
    const repo = new MemoryRepository(false);
    await repo.updateConfig({ allowRegistration: true, defaultRole: 'admin' });
    const app = await buildApp({
      repo,
      sessionSecret: 'session-secret-for-registration-000000000000',
      encryptionKey: 'ab'.repeat(32),
    });
    try {
      const register = (username: string, email = `${username}@example.test`, remoteAddress?: string) =>
        app.inject({ method: 'POST', url: '/api/auth/register', remoteAddress, payload: { username, email, password, role: 'admin', membership: 'vip' } });
      const session = () => app.inject({ method: 'GET', url: '/api/auth/session' });
      expect((await session()).json().data.registrationOpen).toBe(false);
      expect((await register('alice')).statusCode).toBe(403);
      const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { username: 'nono', password } });
      expect(setup.statusCode).toBe(200);
      expect((await session()).json().data.registrationOpen).toBe(true);

      expect((await register('Dashboard')).statusCode).toBe(409);
      expect((await register('Alpha')).statusCode).toBe(400);
      await repo.updateSite(setup.json().data.user.id, { slug: 'claimed' });
      expect((await register('claimed')).statusCode).toBe(409);

      const contenders = await Promise.all([register('alice', 'alice1@example.test', '198.51.100.12'), register('alice', 'alice2@example.test', '198.51.100.12')]);
      expect(contenders.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
      const created = contenders.find(({ statusCode }) => statusCode === 200)!.json().data.user;
      expect(created).toMatchObject({ role: 'user', membership: 'standard', isOwner: false });
      expect(await repo.getSite(created.id)).toMatchObject({ userId: created.id, slug: 'alice' });
    } finally {
      await app.close();
    }
  });
});
