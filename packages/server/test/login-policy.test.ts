import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { MemoryRepository } from '../src/services/repository.js';

const password = 'LoginPolicy2026';

describe('login policy', () => {
  it('restricts disabled methods and protects the owner’s final usable credential', async () => {
    const repo = new MemoryRepository(false);
    const app = await buildApp({
      repo,
      sessionSecret: 'test-login-policy-session-secret-long-enough',
      webAuthnOrigin: 'https://nono.example.test',
    });
    try {
      const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { username: 'owner', password } });
      const ownerId = setup.json().data.user.id;
      const headers = { origin: 'https://nono.example.test', cookie: setup.cookies.map(({ name, value }) => `${name}=${value}`).join('; ') };
      const setPolicy = (loginMethods: string[]) => app.inject({ method: 'PUT', url: '/api/admin/login-policy', headers, payload: { loginMethods } });
      const session = () => app.inject({ url: '/api/auth/session' });

      expect((await setPolicy([])).statusCode).toBe(400);
      expect((await setPolicy(['passkey'])).statusCode).toBe(409);
      expect((await setPolicy(['password'])).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/api/auth/passkey/options' })).statusCode).toBe(403);

      await repo.createPasskey({ id: 'owner-key', userId: ownerId, name: 'Owner key', publicKey: Uint8Array.of(1), counter: 0n, transports: [], backedUp: false, deviceType: 'singleDevice' });
      expect((await setPolicy(['passkey'])).statusCode).toBe(409);
      await repo.updatePasskeyCounter(ownerId, 'owner-key', 1n);
      await repo.updateConfig({ allowRegistration: true });
      expect((await session()).json().data.registrationOpen).toBe(true);
      expect((await setPolicy(['passkey'])).json().data).toMatchObject({ loginMethods: ['passkey'], ownerPasskeyAvailable: true });
      expect((await session()).json().data).toMatchObject({ loginMethods: ['passkey'], registrationOpen: false });
      expect((await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'owner', password } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'alice', email: 'alice@example.test', password } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'DELETE', url: '/api/admin/account/passkeys/owner-key', headers })).statusCode).toBe(409);
      expect((await setPolicy(['password', 'passkey'])).statusCode).toBe(200);
      expect((await app.inject({ method: 'DELETE', url: '/api/admin/account/passkeys/owner-key', headers })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
