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

  it('enforces invite-only, email verification, and Turnstile registration policies', async () => {
    const repo = new MemoryRepository(false);
    await repo.updateConfig({ allowRegistration: true });
    const sentCodes: Array<{ to: string; code: string }> = [];
    const turnstileCalls: Array<{ secret: string; response: string }> = [];
    const app = await buildApp({
      repo,
      sessionSecret: 'session-secret-for-registration-000000000000',
      encryptionKey: 'ab'.repeat(32),
      webAuthnOrigin: 'https://nono.example.test',
      registrationMail: async (to, code) => { sentCodes.push({ to, code }); },
      turnstileFetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        const params = new URLSearchParams(String(init?.body || ''));
        turnstileCalls.push({ secret: params.get('secret') || '', response: params.get('response') || '' });
        const ok = params.get('response') === 'valid-token';
        return new Response(JSON.stringify({ success: ok, hostname: 'nono.example.test', action: 'register' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    try {
      const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { username: 'nono', password } });
      expect(setup.statusCode).toBe(200);
      const headers = { origin: 'https://nono.example.test', cookie: setup.cookies.map((c) => `${c.name}=${c.value}`).join('; ') };

      // Reject enabling Turnstile without keys.
      const missingWidget = await app.inject({
        method: 'PUT',
        url: '/api/admin/config',
        headers,
        payload: { registrationPolicy: { inviteOnly: false, verifyEmail: false, turnstile: true } },
      });
      expect(missingWidget.statusCode).toBe(400);

      // Configure inviteOnly + verifyEmail (SMTP) + Turnstile.
      const configured = await app.inject({
        method: 'PUT',
        url: '/api/admin/config',
        headers,
        payload: {
          allowRegistration: true,
          registrationPolicy: {
            inviteOnly: true,
            verifyEmail: true,
            turnstile: true,
            smtp: { host: 'smtp.example.com', port: 587, user: 'noreply@example.test', from: 'noreply@example.test', password: 'smtp-secret-value' },
            widget: { siteKey: '0x4AAAAAAABBBBBCCCCC', secret: 'turnstile-secret-value' },
          },
        },
      });
      expect(configured.statusCode).toBe(200);
      const summary = configured.json().data.registrationPolicy;
      expect(summary).toMatchObject({
        inviteOnly: true,
        verifyEmail: true,
        turnstile: true,
        smtpConfigured: true,
        widgetConfigured: true,
        widgetSiteKey: '0x4AAAAAAABBBBBCCCCC',
      });
      expect(JSON.stringify(configured.json())).not.toContain('smtp-secret-value');
      expect(JSON.stringify(configured.json())).not.toContain('turnstile-secret-value');

      // Session exposes public options only.
      const sess = (await app.inject({ method: 'GET', url: '/api/auth/session' })).json().data;
      expect(sess.registration).toEqual({
        inviteOnly: true,
        verifyEmail: true,
        turnstileSiteKey: '0x4AAAAAAABBBBBCCCCC',
      });

      // Issue an email-bound invite and a second invite to revoke.
      const inviteRes = await app.inject({
        method: 'POST',
        url: '/api/admin/registration-invites',
        headers,
        payload: { email: 'member@example.test', days: 7 },
      });
      expect(inviteRes.statusCode).toBe(200);
      const inviteCode = inviteRes.json().data.code as string;
      expect(inviteCode.length).toBeGreaterThan(10);

      const revokedRes = await app.inject({
        method: 'POST',
        url: '/api/admin/registration-invites',
        headers,
        payload: { days: 7 },
      });
      const revokedId = revokedRes.json().data.id as number;
      const revokedCode = revokedRes.json().data.code as string;
      expect((await app.inject({ method: 'DELETE', url: `/api/admin/registration-invites/${revokedId}`, headers })).statusCode).toBe(200);

      // Sending code rejects bad Turnstile token or revoked/mismatched invite.
      expect((await app.inject({
        method: 'POST',
        url: '/api/auth/email-code',
        remoteAddress: '198.51.100.31',
        payload: { email: 'member@example.test', inviteCode, turnstileToken: 'bad-token' },
      })).statusCode).toBe(400);

      expect((await app.inject({
        method: 'POST',
        url: '/api/auth/email-code',
        remoteAddress: '198.51.100.32',
        payload: { email: 'member@example.test', inviteCode: revokedCode, turnstileToken: 'valid-token' },
      })).statusCode).toBe(400);

      // Valid request sends 6-digit code, and immediate resend hits 60s cooldown.
      const sendOk = await app.inject({
        method: 'POST',
        url: '/api/auth/email-code',
        remoteAddress: '198.51.100.33',
        payload: { email: 'member@example.test', inviteCode, turnstileToken: 'valid-token' },
      });
      expect(sendOk.statusCode).toBe(200);
      expect(sentCodes).toHaveLength(1);
      expect(sentCodes[0].code).toMatch(/^\d{6}$/);

      const cooldownHit = await app.inject({
        method: 'POST',
        url: '/api/auth/email-code',
        remoteAddress: '198.51.100.34',
        payload: { email: 'member@example.test', inviteCode, turnstileToken: 'valid-token' },
      });
      expect(cooldownHit.statusCode).toBe(429);

      // Wrong email code is rejected; right code succeeds and consumes the invite.
      expect((await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        remoteAddress: '198.51.100.35',
        payload: { username: 'member1', email: 'member@example.test', password, inviteCode, turnstileToken: 'valid-token', emailCode: sentCodes[0].code === '000000' ? '111111' : '000000' },
      })).statusCode).toBe(400);

      const registered = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        remoteAddress: '198.51.100.36',
        payload: { username: 'member1', email: 'member@example.test', password, inviteCode, turnstileToken: 'valid-token', emailCode: sentCodes[0].code },
      });
      expect(registered.statusCode).toBe(200);
      const savedUser = await repo.findUserByUsername('member1');
      expect(savedUser?.emailVerifiedAt).toBeTruthy();
      expect(turnstileCalls.every((entry) => entry.secret === 'turnstile-secret-value')).toBe(true);

      // Reusing the same invite fails.
      expect((await app.inject({
        method: 'POST',
        url: '/api/auth/email-code',
        remoteAddress: '198.51.100.37',
        payload: { email: 'member@example.test', inviteCode, turnstileToken: 'valid-token' },
      })).statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});
