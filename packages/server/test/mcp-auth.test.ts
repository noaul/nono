import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { MemoryRepository } from '../src/services/repository.js';

const origin = 'https://bookmarks.example';
const resource = origin + '/mcp';
const redirect = 'https://chatgpt.com/connector_platform_oauth_redirect';
const verifier = 'v'.repeat(60);
const params = { client_id: 'chatgpt', redirect_uri: redirect, response_type: 'code', resource, state: 'client-state',
  code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' };
const read = 'bookmarks:read';
let app: Awaited<ReturnType<typeof buildApp>>;
let repo: MemoryRepository;
let cookie: string;
let spaceId: number;
const browser = () => ({ cookie, origin });
const exchange = (data: Record<string, string>) => app.inject({ method: 'POST', url: '/oauth/token',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  payload: new URLSearchParams({ client_id: 'chatgpt', resource, ...data }).toString() });
const rpc = (token: string, method: string, args = {}, extra = {}) => app.inject({ method: 'POST', url: '/mcp',
  headers: { authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream', ...extra },
  payload: { jsonrpc: '2.0', id: 1, method, params: args } });
async function code(allowed = [read], allSpaces = false) {
  const result = await app.inject({ method: 'POST', url: '/api/mcp/consent', headers: browser(), payload: { params, ...(allSpaces ? { allSpaces } : { spaceId }), allowed } });
  expect(result.statusCode, result.body).toBe(200);
  const url = new URL(result.json().data.redirect);
  expect(url.searchParams.get('iss')).toBe(origin);
  expect(url.searchParams.get('state')).toBe(params.state);
  return { code: url.searchParams.get('code')!, redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier };
}

describe('remote bookmark MCP', () => {
  beforeEach(async () => {
    repo = new MemoryRepository(false);
    app = await buildApp({ repo, webAuthnOrigin: origin, sessionSecret: 'mcp-integration-test-secret-long-enough', encryptionKey: 'ab'.repeat(32) });
    const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { username: 'nono', password: 'McpTestPassword2026' } });
    cookie = setup.cookies.map(({ name, value }) => name + '=' + value).join('; ');
    spaceId = (await repo.createSpace(setup.json().data.user.id, { name: 'Work' })).id;
  });
  afterEach(() => app.close());

  const issue = (options = {}) => app.inject({ method: 'POST', url: '/api/mcp/tokens', headers: browser(),
    payload: { name: 'Phone', ...options } });

  it('issues an all-space token with every bookmark scope by default and shows the secret once', async () => {
    const created = await issue();
    expect(created.statusCode).toBe(200);
    expect(created.headers['cache-control']).toContain('no-store');
    const { item, token } = created.json().data;
    expect(item.scopes).toEqual([read, 'bookmarks:write', 'bookmarks:organize']);
    expect(item.suffix).toBe(token.slice(-4));
    expect(item.expiresAt).toBeTruthy();
    expect(JSON.stringify(repo.mcpTokens)).not.toContain(token);
    const call = async (name: string, args = {}) => (await rpc(token, 'tools/call', { name: 'nono_' + name, arguments: args })).json().result.structuredContent;
    expect((await call('list_spaces')).items).toHaveLength(2);
    expect(await call('create_folder', { name: 'Private', spaceId })).toMatchObject({ status: 'created' });
    expect(await call('create_bookmark', { url: 'https://example.org/', spaceId })).toMatchObject({ status: 'created', spaceId });
    expect((await call('list_bookmarks')).items).toEqual([]);
    const list = await app.inject({ url: '/api/mcp/tokens', headers: browser() });
    expect(list.body).not.toContain(token);
    expect(list.body).not.toContain('tokenHash');
    expect(list.json().data.items).toEqual([{ ...item, lastUsedAt: expect.any(String) }]);
    expect((await app.inject({ method: 'DELETE', url: '/api/mcp/tokens/' + item.id, headers: browser() })).statusCode).toBe(200);
    expect((await rpc(token, 'tools/list')).statusCode).toBe(401);
  });

  it('keeps plugin and MCP credentials separate and enforces reduced scopes, expiry and policy', async () => {
    for (const scopes of [[], ['*'], ['bookmarks:write'], [read, read]]) {
      expect((await issue({ scopes })).statusCode).toBe(400);
    }
    const extension = await app.inject({ method: 'POST', url: '/api/admin/tokens', headers: browser(), payload: { name: 'Extension' } });
    const api = extension.json().data.token;
    expect((await rpc(api, 'tools/list')).statusCode).toBe(401);
    const { token } = (await issue({ scopes: [read], days: 7 })).json().data;
    for (const bearer of [api, token]) {
      const headers = { authorization: 'Bearer ' + bearer };
      const response = await app.inject({ method: 'POST', url: '/api/mcp/tokens', headers, payload: { name: 'Invalid' } });
      expect([401, 403]).toContain(response.statusCode);
    }
    expect((await app.inject({ url: '/api/admin/links', headers: { authorization: 'Bearer ' + token } })).statusCode).toBe(401);
    const write = await rpc(token, 'tools/call', { name: 'nono_create_bookmark', arguments: { url: 'https://example.org/' } });
    expect(write.json().result.isError).toBe(true);
    try {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + 8 * 86400_000);
      expect((await rpc(token, 'tools/list')).statusCode).toBe(401);
    } finally { vi.useRealTimers(); }
    expect((await rpc(token, 'tools/list')).statusCode).toBe(200);
    await repo.updateAccessPolicy(policy => ({ ...policy, disabledBusinessPermissions: ['mcp:access'] }));
    expect((await rpc(token, 'tools/list')).statusCode).toBe(401);
    expect((await issue()).statusCode).toBe(403);
  });

  it('exposes discovery, restricts DCR, validates callback, audience, PKCE and consent ownership', async () => {
    const denied = await app.inject({ method: 'GET', url: '/mcp', headers: browser() });
    expect(denied.statusCode).toBe(401);
    expect(denied.headers['www-authenticate']).toContain('/.well-known/oauth-protected-resource/mcp');
    expect((await app.inject('/.well-known/oauth-protected-resource/mcp')).json().resource).toBe(resource);
    expect((await app.inject('/.well-known/oauth-authorization-server')).json().issuer).toBe(origin);
    const register = (url: string) => app.inject({ method: 'POST', url: '/oauth/register', payload: { redirect_uris: [url] } });
    expect((await register('https://chatgpt.com.evil.example/oauth')).statusCode).toBe(400);
    const client = (await register(redirect)).json().client_id;
    expect(client).toBeTruthy();
    const authorize = (patch: Record<string, string>) => app.inject('/oauth/authorize?' + new URLSearchParams({ ...params, client_id: client, ...patch }));
    expect((await authorize({})).headers.location).toMatch(/^\/oauth\/consent\?/);
    expect((await authorize({ redirect_uri: redirect + 'x' })).statusCode).toBe(400);
    expect((await authorize({ resource: origin + '/other' })).statusCode).toBe(400);
    expect((await authorize({ code_challenge_method: 'plain' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/mcp/consent', headers: browser(), payload: { params, spaceId: 99999, allowed: [read] } })).statusCode).toBe(403);
    const request = await code();
    expect((await exchange({ ...request, code_verifier: 'b'.repeat(50) })).statusCode).toBe(400);
    expect((await exchange({ ...request, resource: 'https://evil.example/mcp' })).statusCode).toBe(400);
    const pair = await Promise.all([exchange(request), exchange(request)]);
    expect(pair.map(r => r.statusCode).sort()).toEqual([200, 400]);
  });

  it('authorizes all active spaces in one consent while keeping each operation scoped', async () => {
    const { access_token: token } = (await exchange(await code([read, 'bookmarks:write'], true))).json();
    const run = async (name: string, args = {}) => (await rpc(token, 'tools/call', { name: 'nono_' + name, arguments: args })).json().result;
    const listed = (await run('list_spaces')).structuredContent.items;
    expect(listed).toHaveLength(2);
    const url = 'https://one.example/';
    expect((await run('create_bookmark', { spaceId, url })).structuredContent).toMatchObject({ spaceId, status: 'created' });
    expect((await run('list_bookmarks')).structuredContent.items).toEqual([]);
    expect((await run('list_bookmarks', { spaceId })).structuredContent.items).toHaveLength(1);
    expect((await run('list_bookmarks', { spaceId: 99999 })).isError).toBe(true);
  });

  it('uses the SDK over HTTP, binds the space, checks scopes, rotates tokens and revokes promptly', async () => {
    const { access_token: token, refresh_token } = (await exchange(await code())).json();
    const init = await rpc(token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.json().result.serverInfo.name).toBe('nono-bookmarks');
    expect((await rpc(token, 'tools/list')).json().result.tools).toHaveLength(12);
    const readResult = await rpc(token, 'tools/call', { name: 'nono_list_folders', arguments: {} }, { 'x-space-id': '1' });
    expect(readResult.json().result.structuredContent.spaceId).toBe(spaceId);
    const write = await rpc(token, 'tools/call', { name: 'nono_create_bookmark', arguments: { url: 'https://example.com/' } });
    expect(write.json().result.isError).toBe(true);
    expect((await rpc(token, 'tools/list', {}, { origin: 'https://foreign.example' })).statusCode).toBe(403);
    const refresh = { grant_type: 'refresh_token', refresh_token };
    const next = (await exchange(refresh)).json();
    expect(next.refresh_token).not.toBe(refresh_token);
    expect((await exchange(refresh)).statusCode).toBe(400);
    expect((await rpc(token, 'tools/list')).statusCode).toBe(401);
    const list = await app.inject({ url: '/api/mcp/connections', headers: browser() });
    expect(list.body).not.toContain(next.access_token);
    const connection = list.json().data.items[0];
    expect(connection.spaceId).toBe(spaceId);
    expect((await app.inject({ method: 'DELETE', url: '/api/mcp/connections/' + connection.id, headers: browser() })).statusCode).toBe(200);
    expect((await rpc(next.access_token, 'tools/list')).statusCode).toBe(401);
    expect((await exchange({ ...refresh, refresh_token: next.refresh_token })).statusCode).toBe(400);
  });

  it('expires access at 15 minutes and applies account policy changes on the next call', async () => {
    const tokens = (await exchange(await code())).json();
    try {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + 901000);
      expect((await rpc(tokens.access_token, 'tools/list')).statusCode).toBe(401);
    } finally { vi.useRealTimers(); }
    await repo.updateAccessPolicy(policy => ({ ...policy, disabledBusinessPermissions: ['mcp:access'] }));
    expect((await rpc(tokens.access_token, 'tools/list')).statusCode).toBe(401);
    expect((await exchange({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })).statusCode).toBe(400);
  });

  it('keeps writes in the selected space and denies renewal after archive', async () => {
    const tokens = (await exchange(await code([read, 'bookmarks:write']))).json();
    const saved = await rpc(tokens.access_token, 'tools/call', { name: 'nono_create_bookmark', arguments: { url: 'https://example.com/' } });
    expect(saved.json().result.isError).not.toBe(true);
    const user = await repo.findUserByUsername('nono');
    expect(await repo.listLinks(user!.id)).toHaveLength(0);
    await repo.updateSpace({ userId: user!.id, spaceId }, { archived: true });
    expect((await rpc(tokens.access_token, 'tools/list')).statusCode).toBe(401);
    expect((await exchange({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })).statusCode).toBe(400);
  });
});
