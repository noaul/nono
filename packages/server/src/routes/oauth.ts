import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { OAuthClientMetadataSchema } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { requireBrowserSession, tokensMatch } from '../plugins/auth.js';
import { setAuditContext } from '../plugins/audit.js';
import { sendError, sendOk } from '../plugins/responses.js';
import { entitled, grantStore } from '../services/mcp/grants.js';
import type { AppServices } from '../types.js';

export const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
const randomToken = () => randomBytes(32).toString('base64url');
const scopes = ['bookmarks:read', 'bookmarks:write', 'bookmarks:organize'] as const;
const stableChat = 'https://chatgpt.com/connector_platform_oauth_redirect';
const chatRedirect = /^https:\/\/chatgpt\.com\/connector\/oauth\/[a-zA-Z0-9_-]{1,128}$/;
const error = (reply: FastifyReply, reason = 'invalid_request') => reply.code(400).send({ error: reason });
const authorization = z.object({
  response_type: z.literal('code'), client_id: z.string().min(1).max(500), redirect_uri: z.string().url().max(1024),
  code_challenge_method: z.literal('S256'), code_challenge: z.string().regex(/^[\w-]{43}$/),
  state: z.string().max(2048).optional(), resource: z.string().optional(),
  scope: z.string().max(150).optional(),
});
const credentials = z.object({
  client_id: z.string().min(1), client_secret: z.string().optional(),
  grant_type: z.enum(['authorization_code', 'refresh_token']), resource: z.string().optional(),
  redirect_uri: z.string().optional(), code_verifier: z.string().optional(), code: z.string().optional(),
  refresh_token: z.string().optional(), scope: z.string().optional(),
});

export function oauthRoutes(app: FastifyInstance, services: AppServices, origin: string, store: ReturnType<typeof grantStore>) {
  const resource = origin + '/mcp';
  const googleCallback = process.env.MCP_GOOGLE_REDIRECT_URI;
  const googleId = process.env.MCP_GOOGLE_CLIENT_ID;
  const googleSecret = process.env.MCP_GOOGLE_CLIENT_SECRET;
  const registeredGoogle = Boolean(googleId && googleSecret && googleCallback && /^https:\/\/(?:[a-z0-9-]+\.)*google\.com\//.test(googleCallback));
  const clientId = (redirect: string) => 'nono-' + createHmac('sha256', services.sessionSecret).update('oauth-client:' + redirect).digest('base64url');
  const chat = (redirect: string) => redirect === stableChat || chatRedirect.test(redirect);
  function validate(input: unknown) {
    const result = authorization.safeParse(input);
    if (!result.success) return null;
    const data = result.data;
    const google = registeredGoogle && data.client_id === googleId && data.redirect_uri === googleCallback;
    if (!google && !(chat(data.redirect_uri) && (data.client_id === clientId(data.redirect_uri) ||
      (data.client_id === 'chatgpt' && data.redirect_uri === stableChat)))) return null;
    if (data.resource !== undefined && data.resource !== resource) return null;
    const requested = [...new Set(data.scope?.trim().split(/\s+/) ?? scopes)];
    if (requested.some(s => !scopes.includes(s as typeof scopes[number])) || !requested.includes('bookmarks:read')) return null;
    return { data, requested, client: google ? 'Gemini' : 'ChatGPT' };
  }

  app.get('/.well-known/oauth-protected-resource/mcp', async () => ({
    resource, authorization_servers: [origin], scopes_supported: scopes, bearer_methods_supported: ['header'],
  }));
  app.get('/.well-known/oauth-protected-resource', async () => ({
    resource, authorization_servers: [origin], scopes_supported: scopes, bearer_methods_supported: ['header'],
  }));
  app.get('/.well-known/oauth-authorization-server', async () => ({
    issuer: origin, authorization_endpoint: origin + '/oauth/authorize', token_endpoint: origin + '/oauth/token',
    registration_endpoint: origin + '/oauth/register', revocation_endpoint: origin + '/oauth/revoke',
    scopes_supported: scopes, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post'], code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
  }));

  app.post('/oauth/register', async (request, reply) => {
    const result = OAuthClientMetadataSchema.safeParse(request.body);
    if (!result.success || result.data.redirect_uris.length !== 1 || !chat(result.data.redirect_uris[0]) ||
      (result.data.token_endpoint_auth_method ?? 'none') !== 'none') return error(reply, 'invalid_client_metadata');
    const redirect = result.data.redirect_uris[0];
    return reply.code(201).send({ client_id: clientId(redirect), redirect_uris: [redirect], client_name: 'ChatGPT',
      token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });
  });
  app.get('/oauth/authorize', async (request, reply) => {
    const valid = validate(request.query);
    if (!valid) return error(reply);
    const query = new URLSearchParams(valid.data as Record<string, string>);
    return reply.redirect('/oauth/consent?' + query.toString());
  });
  app.get('/api/mcp/consent', async (request, reply) => {
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const valid = validate(request.query);
    if (!valid) return error(reply);
    return sendOk(reply, { client: valid.client, scopes: valid.requested, username: user.username });
  });
  app.post('/api/mcp/consent', async (request, reply) => {
    setAuditContext(request, { action: 'authorize', resourceType: 'mcp', details: {} });
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const { params, spaceId: requestedSpace, allowed, allSpaces } = z.object({
      params: authorization, allSpaces: z.boolean().default(false), spaceId: z.number().int().positive().optional(),
      allowed: z.array(z.enum(scopes)).max(3) }).parse(request.body);
    const valid = validate(params);
    if (!valid || allowed.some(s => !valid.requested.includes(s)) || (allowed.length && !allowed.includes('bookmarks:read'))) return error(reply);
    const url = new URL(params.redirect_uri);
    if (params.state !== undefined) url.searchParams.set('state', params.state);
    url.searchParams.set('iss', origin);
    if (!allowed.length) url.searchParams.set('error', 'access_denied');
    else {
      const spaceId = allSpaces ? (await services.repo.getSpace(user.id))?.id : requestedSpace;
      if (!spaceId) return error(reply);
      const code = randomToken();
      const grant = { id: randomUUID(), userId: user.id, spaceId, allSpaces, scopes: [...new Set(allowed)],
        clientId: params.client_id, redirectUri: params.redirect_uri, resource, challenge: params.code_challenge,
        codeHash: digest(code), accessHash: null, refreshHash: null, accessUntil: null, createdAt: new Date(),
        expiresAt: new Date(Date.now() + 120_000) };
      if (!await entitled(services, grant)) return sendError(reply, 403, 'MCP permission or space unavailable');
      await store.save(grant);
      setAuditContext(request, { resourceId: grant.id, details: { spaceId, allSpaces, scopes: grant.scopes, client: valid.client } });
      url.searchParams.set('code', code);
    }
    return sendOk(reply, { redirect: url.href });
  });

  app.post('/oauth/token', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request, reply) => {
    const result = credentials.safeParse(request.body);
    if (!result.success) return error(reply);
    const body = result.data;
    const refresh = body.grant_type === 'refresh_token';
    const key = refresh ? 'refreshHash' : 'codeHash';
    const token = refresh ? body.refresh_token : body.code;
    if (!token || token.length !== 43) return error(reply, 'invalid_grant');
    if (body.resource !== undefined && body.resource !== resource) return error(reply, 'invalid_target');
    const grant = await store.lookup(key, digest(token));
    if (!grant || grant.clientId !== body.client_id || grant.resource !== resource || grant.expiresAt <= new Date()) return error(reply, 'invalid_grant');
    const google = !chat(grant.redirectUri);
    if (google && (!registeredGoogle || grant.clientId !== googleId || grant.redirectUri !== googleCallback ||
      !tokensMatch(googleSecret!, body.client_secret))) return error(reply, 'invalid_client');
    if (!refresh && (body.redirect_uri !== grant.redirectUri || !/^[A-Za-z0-9._~-]{43,128}$/.test(body.code_verifier || '') ||
      !tokensMatch(grant.challenge, digest(body.code_verifier!)))) return error(reply, 'invalid_grant');
    if (refresh && body.scope && body.scope !== grant.scopes.join(' ')) return error(reply, 'invalid_scope');
    if (!await entitled(services, grant)) return error(reply, 'invalid_grant');
    const access = randomToken();
    // Google Account Linking requires a stable refresh token for persistent linking.
    const renewal = google && refresh ? token : randomToken();
    if (!await store.exchange(grant, key, { codeHash: null, accessHash: digest(access), refreshHash: digest(renewal),
      accessUntil: new Date(Date.now() + 900_000), expiresAt: new Date(Date.now() + 30 * 86400_000) })) return error(reply, 'invalid_grant');
    return { access_token: access, refresh_token: renewal, token_type: 'Bearer', expires_in: 900, scope: grant.scopes.join(' ') };
  });
  app.post('/oauth/revoke', async (request, reply) => {
    const input = z.object({ token: z.string().min(1) }).safeParse(request.body);
    if (!input.success) return error(reply);
    const hash = digest(input.data.token);
    const grant = await store.lookup('refreshHash', hash) || await store.lookup('accessHash', hash);
    if (grant) await store.remove(grant.userId, grant.id);
    return reply.code(200).send({});
  });
  app.get('/api/mcp/connections', async (request, reply) => {
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const items = (await store.list(user.id)).filter(row => row.accessHash).map(row => ({
      id: row.id, client: chat(row.redirectUri) ? 'ChatGPT' : 'Gemini', spaceId: row.spaceId, allSpaces: row.allSpaces,
      scopes: row.scopes, createdAt: row.createdAt, expiresAt: row.expiresAt,
    }));
    return sendOk(reply, { resource, items });
  });
  app.delete('/api/mcp/connections/:id', async (request, reply) => {
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const { id } = request.params as { id: string };
    await store.remove(user.id, id);
    setAuditContext(request, { action: 'revoke', resourceType: 'mcp', resourceId: id, details: {} });
    return sendOk(reply, { ok: true });
  });
}
