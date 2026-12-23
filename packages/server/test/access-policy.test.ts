import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { computeAccess, defaultAccessPolicy } from '../src/services/access-policy.service.js';
import { MemoryRepository } from '../src/services/repository.js';

const password = 'SecurePolicy2026';
const sessionSecret = 'session-secret-access-policy-test-000000000000';
const encryptionKey = 'ab'.repeat(32);

function cookie(response: { headers: Record<string, unknown> }) {
  return String(response.headers['set-cookie']).split(';', 1)[0];
}

describe('access policy', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => { await app?.close(); });

  it('evaluates conflicts, expiration, overrides and hard caps', async () => {
    const repo = new MemoryRepository(false);
    const user = await repo.createUser({
      username: 'alice', email: 'alice@example.test', displayName: 'Alice', passwordHash: '', role: 'user',
      membership: 'vip', vipExpiresAt: new Date('2026-12-24'),
      groupMemberships: [{ groupId: 'testers' }, { groupId: 'readonly', expiresAt: '2026-12-24T00:00:00Z' }],
      businessRules: { 'bookmarks:write': 'allow' },
      quotaOverrides: { batch: null, folders: 0 },
    });
    const policy = defaultAccessPolicy();
    policy.groups = [
      { id: 'testers', name: 'Testers', businessRules: { 'mcp:access': 'allow' }, quotaOverrides: { spaces: 6 } },
      { id: 'readonly', name: 'Readers', businessRules: { 'bookmarks:write': 'deny' }, quotaOverrides: { spaces: 9 } },
    ];
    const before = computeAccess(user, policy, Date.parse('2026-12-23'));
    expect(before).toMatchObject({
      membership: 'vip', platformPermissions: [],
      permissions: { 'bookmarks:write': { allowed: false, source: 'group:readonly' }, 'mcp:access': { allowed: true, source: 'group:testers' } },
      quotas: { batch: { limit: 10, source: 'personal' }, folders: { limit: 0, source: 'personal' }, spaces: { limit: 9, source: 'group:readonly' } },
    });
    const expired = computeAccess(user, policy, Date.parse('2026-12-24'));
    expect(expired).toMatchObject({
      membership: 'standard',
      permissions: { 'bookmarks:write': { allowed: true, source: 'personal' }, 'mcp:access': { allowed: true, source: 'group:testers' } },
      quotas: { spaces: { limit: 6, source: 'group:testers' } },
    });
    policy.disabledBusinessPermissions = ['mcp:access'];
    expect(computeAccess(user, policy).permissions['mcp:access']).toMatchObject({ allowed: false, source: 'site' });
  });

  it('allows MCP in both default plans and honors a platform disable', async () => {
    const repo = new MemoryRepository();
    const owner = (await repo.findUserById(1))!;
    const policy = defaultAccessPolicy();
    expect(computeAccess(owner, policy).permissions['mcp:access']).toMatchObject({ allowed: true, source: 'plan:standard' });
    expect(computeAccess({ ...owner, membership: 'vip' }, policy).permissions['mcp:access']).toMatchObject({ allowed: true, source: 'plan:vip' });
    delete policy.plans.standard.businessRules['mcp:access'];
    expect(computeAccess(owner, policy).permissions['mcp:access']).toMatchObject({ allowed: true, source: 'plan:standard' });
    policy.plans.standard.businessRules['mcp:access'] = 'deny';
    expect(computeAccess(owner, policy).permissions['mcp:access']).toMatchObject({ allowed: false, source: 'plan:standard' });
    policy.disabledBusinessPermissions = ['mcp:access'];
    expect(computeAccess(owner, policy).permissions['mcp:access']).toMatchObject({ allowed: false, source: 'site' });
  });

  it('enforces platform and business permissions on already issued credentials', async () => {
    const repo = new MemoryRepository(false);
    app = await buildApp({ repo, sessionSecret, encryptionKey });
    const server = app;
    const owner = await server.inject({ method: 'POST', url: '/api/auth/setup', payload: { username: 'nono', password } });
    expect(owner.statusCode).toBe(200);
    const ownerId = owner.json().data.user.id;
    const ownerHeaders = { cookie: cookie(owner) };
    expect((await server.inject({ method: 'PUT', url: '/api/admin/config', headers: ownerHeaders, payload: { allowRegistration: true } })).statusCode).toBe(200);
    const create = async (username: string) => {
      const registration = await server.inject({ method: 'POST', url: '/api/auth/register', payload: { username, email: `${username}@example.test`, password } });
      expect(registration.statusCode).toBe(200);
      const login = await server.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
      return { id: registration.json().data.user.id as number, headers: { cookie: cookie(login) } };
    };
    const member = await create('alice');
    const operator = await create('bob');
    const change = (id: number, payload: Record<string, unknown>, headers = ownerHeaders) =>
      server.inject({ method: 'PUT', url: `/api/admin/users/${id}`, headers, payload });
    const list = (headers: Record<string, string>) => server.inject({ method: 'GET', url: '/api/admin/users', headers });

    const ownerToken = await server.inject({ method: 'POST', url: '/api/admin/tokens', headers: ownerHeaders, payload: { name: 'Owner token', scopes: ['*'] } });
    const ownerBearer = { authorization: `Bearer ${ownerToken.json().data.token}` };
    expect((await list(ownerBearer)).statusCode).toBe(403);
    expect((await change(member.id, { role: 'admin' }, ownerBearer)).statusCode).toBe(403);
    expect((await server.inject({ method: 'GET', url: '/api/admin/audit', headers: ownerBearer })).statusCode).toBe(403);
    expect((await list(member.headers)).statusCode).toBe(403);
    expect((await change(operator.id, { role: 'admin', platformPermissions: ['users:read', 'audit:read'] })).statusCode).toBe(200);
    expect((await list(operator.headers)).statusCode).toBe(200);
    for (const url of ['/api/admin/audit', '/api/admin/audit/settings']) {
      expect((await server.inject({ method: 'GET', url, headers: operator.headers })).statusCode).toBe(200);
    }
    expect((await server.inject({ method: 'PUT', url: '/api/admin/audit/settings', headers: operator.headers, payload: { retentionDays: 20 } })).statusCode).toBe(403);
    expect((await change(member.id, { status: 'disabled' }, operator.headers)).statusCode).toBe(403);
    expect((await change(operator.id, { platformPermissions: ['users:manage'] })).statusCode).toBe(200);
    expect((await change(member.id, { membership: 'vip' }, operator.headers)).statusCode).toBe(403);
    expect((await change(operator.id, { status: 'disabled' }, operator.headers)).statusCode).toBe(403);
    expect((await change(ownerId, { status: 'disabled' })).statusCode).toBe(409);
    expect((await change(ownerId, { role: 'user' })).statusCode).toBe(409);

    const tokenResponse = await server.inject({ method: 'POST', url: '/api/admin/tokens', headers: member.headers, payload: { name: 'Extension' } });
    const bearer = { authorization: `Bearer ${tokenResponse.json().data.token}` };
    const links = (headers: Record<string, string>) => server.inject({ method: 'GET', url: '/api/admin/links', headers });
    expect((await links(bearer)).statusCode).toBe(200);
    expect((await change(member.id, { businessRules: { 'bookmarks:read': 'deny' } })).statusCode).toBe(200);
    expect((await links(bearer)).statusCode).toBe(403);
    expect((await links(member.headers)).statusCode).toBe(403);

    expect((await change(member.id, { status: 'disabled' }, operator.headers)).statusCode).toBe(200);
    expect((await links(bearer)).statusCode).toBe(401);
    expect((await links(member.headers)).statusCode).toBe(401);
    expect((await change(member.id, { status: 'active' })).statusCode).toBe(200);
    expect((await links(bearer)).statusCode).toBe(401);
    expect((await links(member.headers)).statusCode).toBe(401);
    await change(operator.id, { role: 'user' });
    expect((await list(operator.headers)).statusCode).toBe(403);
  });

  it('serializes last administrator protection in memory', async () => {
    const repo = new MemoryRepository(false);
    const create = (username: string) => repo.createUser({ username, email: `${username}@example.test`, displayName: username, passwordHash: '', role: 'admin' });
    const first = await create('first');
    const second = await create('second');
    const results = await Promise.allSettled([
      repo.updateUser(first.id, { status: 'disabled' }),
      repo.deleteUser(second.id),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
  });
});
