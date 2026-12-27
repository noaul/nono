import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { requireBrowserSession, tokensMatch } from '../plugins/auth.js';
import { setAuditContext } from '../plugins/audit.js';
import { sendError, sendOk } from '../plugins/responses.js';
import { bookmarkScopes as scopes, entitled, grantStore } from '../services/mcp/grants.js';
import {
  createOAuthClientRegistry,
  isAllowedRedirectUri,
  parseBasicClientAuth,
  type TokenAuthMethod,
} from '../services/mcp/oauth-clients.js';
import type { AppServices } from '../types.js';

export const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
const randomToken = () => randomBytes(32).toString('base64url');
type BookmarkScope = typeof scopes[number];

const oauthError = (reply: FastifyReply, reason = 'invalid_request', description?: string, status = 400) => {
  if (status === 401) reply.header('WWW-Authenticate', 'Basic realm="nono-mcp"');
  return reply.code(status).send(description ? { error: reason, error_description: description } : { error: reason });
};

const authorization = z.object({
  response_type: z.literal('code'),
  client_id: z.string().min(1).max(2048),
  redirect_uri: z.string().min(1).max(1024),
  code_challenge_method: z.literal('S256'),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}=?$/),
  state: z.string().max(2048).optional(),
  resource: z.string().max(1024).optional(),
  scope: z.string().max(300).optional(),
});

const credentials = z.object({
  client_id: z.string().min(1).max(2048).optional(),
  client_secret: z.string().max(512).optional(),
  grant_type: z.enum(['authorization_code', 'refresh_token']),
  resource: z.string().max(1024).optional(),
  redirect_uri: z.string().max(1024).optional(),
  code_verifier: z.string().optional(),
  code: z.string().optional(),
  refresh_token: z.string().optional(),
  scope: z.string().max(300).optional(),
});

const registerMetadata = z.object({
  redirect_uris: z.array(z.string().min(1).max(1024)).min(1).max(10),
  token_endpoint_auth_method: z.enum(['none', 'client_secret_post', 'client_secret_basic']).optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  client_name: z.string().max(120).optional(),
  scope: z.string().max(300).optional(),
});

function resourceMatches(supplied: string | undefined, expected: string): boolean {
  if (supplied === undefined || supplied === '') return true;
  const normalized = supplied.endsWith('/') ? supplied.slice(0, -1) : supplied;
  return normalized === expected;
}

function parseRequestedScopes(raw: string | undefined): BookmarkScope[] | null {
  const trimmed = raw?.trim();
  if (!trimmed) return [...scopes];
  const tokens = [...new Set(trimmed.split(/\s+/).filter(token => token !== 'offline_access'))];
  if (!tokens.length) return [...scopes];
  if (tokens.some(token => !scopes.includes(token as BookmarkScope)) || !tokens.includes('bookmarks:read')) {
    return null;
  }
  return tokens as BookmarkScope[];
}

function parseRefreshScopes(raw: string | undefined, granted: string[]): BookmarkScope[] | null {
  const trimmed = raw?.trim();
  if (!trimmed) return granted as BookmarkScope[];
  const tokens = [...new Set(trimmed.split(/\s+/).filter(token => token !== 'offline_access'))];
  if (!tokens.length) return granted as BookmarkScope[];
  if (tokens.some(token => !granted.includes(token)) || !tokens.includes('bookmarks:read')) {
    return null;
  }
  return tokens as BookmarkScope[];
}

function normalizeChallenge(value: string): string {
  return value.replace(/=+$/, '');
}

export function oauthRoutes(app: FastifyInstance, services: AppServices, origin: string, store: ReturnType<typeof grantStore>) {
  const resource = origin + '/mcp';
  const clients = createOAuthClientRegistry(services);

  async function validateAuthorization(input: unknown) {
    const result = authorization.safeParse(input);
    if (!result.success) return null;
    const data = result.data;
    if (!resourceMatches(data.resource, resource)) return null;
    const requested = parseRequestedScopes(data.scope);
    if (!requested) return null;
    const client = await clients.resolveForAuthorization(data.client_id, data.redirect_uri);
    if (!client) return null;
    return {
      data: {
        ...data,
        code_challenge: normalizeChallenge(data.code_challenge),
        ...(data.resource ? { resource } : {}),
      },
      requested,
      client,
    };
  }

  const protectedResourceMetadata = () => ({
    resource,
    authorization_servers: [origin],
    scopes_supported: scopes,
    bearer_methods_supported: ['header'],
  });

  const authorizationServerMetadata = () => ({
    issuer: origin,
    authorization_endpoint: origin + '/oauth/authorize',
    token_endpoint: origin + '/oauth/token',
    registration_endpoint: origin + '/oauth/register',
    revocation_endpoint: origin + '/oauth/revoke',
    scopes_supported: scopes,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
  });

  const sendPublicDiscovery = (reply: FastifyReply, body: Record<string, unknown>) => {
    reply.header('Access-Control-Allow-Origin', '*');
    return body;
  };

  app.get('/.well-known/oauth-protected-resource/mcp', async (_, reply) =>
    sendPublicDiscovery(reply, protectedResourceMetadata()));
  app.get('/.well-known/oauth-protected-resource', async (_, reply) =>
    sendPublicDiscovery(reply, protectedResourceMetadata()));
  app.get('/.well-known/oauth-authorization-server', async (_, reply) =>
    sendPublicDiscovery(reply, authorizationServerMetadata()));
  app.get('/.well-known/oauth-authorization-server/mcp', async (_, reply) =>
    sendPublicDiscovery(reply, authorizationServerMetadata()));

  app.post('/oauth/register', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (request, reply) => {
    const parsed = registerMetadata.safeParse(request.body);
    if (!parsed.success) return oauthError(reply, 'invalid_client_metadata', 'Invalid client registration metadata');
    const data = parsed.data;
    const redirectUris = [...new Set(data.redirect_uris)];
    if (!redirectUris.length || !redirectUris.every(isAllowedRedirectUri)) {
      return oauthError(reply, 'invalid_redirect_uri', 'One or more redirect_uris are not allowed');
    }
    if (data.grant_types && !data.grant_types.includes('authorization_code')) {
      return oauthError(reply, 'invalid_client_metadata', 'authorization_code grant type is required');
    }
    if (data.response_types && !data.response_types.includes('code')) {
      return oauthError(reply, 'invalid_client_metadata', 'code response type is required');
    }
    const authMethod: TokenAuthMethod = data.token_endpoint_auth_method ?? 'none';
    const issued = clients.issueDcrClient({ redirectUris, clientName: data.client_name, authMethod });
    if (!issued) return oauthError(reply, 'invalid_client_metadata', 'Registration metadata exceeds size limit');
    const supportedGrants = ['authorization_code', 'refresh_token'];
    const grantTypes = data.grant_types
      ? supportedGrants.filter(g => data.grant_types!.includes(g))
      : supportedGrants;
    return reply.code(201).send({
      client_id: issued.clientId,
      ...(issued.clientSecret ? { client_secret: issued.clientSecret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: issued.clientName,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: authMethod,
      grant_types: grantTypes.length ? grantTypes : ['authorization_code'],
      response_types: ['code'],
    });
  });

  app.get('/oauth/authorize', async (request, reply) => {
    const valid = await validateAuthorization(request.query);
    if (!valid) return oauthError(reply, 'invalid_request', 'Invalid authorization parameters or unregistered client');
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(valid.data)) {
      if (value !== undefined) query.set(key, value);
    }
    return reply.redirect('/oauth/consent?' + query.toString());
  });

  app.get('/api/mcp/consent', async (request, reply) => {
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const valid = await validateAuthorization(request.query);
    if (!valid) return oauthError(reply, 'invalid_request', 'Invalid authorization parameters');
    return sendOk(reply, {
      client: valid.client.name,
      redirectTarget: valid.client.redirectTarget,
      verifiedBrand: valid.client.verifiedBrand,
      scopes: valid.requested,
      username: user.username,
    });
  });

  app.post('/api/mcp/consent', async (request, reply) => {
    setAuditContext(request, { action: 'authorize', resourceType: 'mcp', details: {} });
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const { params, spaceId: requestedSpace, allowed, allSpaces } = z.object({
      params: authorization,
      allSpaces: z.boolean().default(false),
      spaceId: z.number().int().positive().optional(),
      allowed: z.array(z.enum(scopes)).max(3),
    }).parse(request.body);
    const valid = await validateAuthorization(params);
    if (!valid || allowed.some(s => !valid.requested.includes(s)) || (allowed.length && !allowed.includes('bookmarks:read'))) {
      return oauthError(reply);
    }
    const url = new URL(valid.data.redirect_uri);
    if (valid.data.state !== undefined) url.searchParams.set('state', valid.data.state);
    url.searchParams.set('iss', origin);
    if (!allowed.length) {
      url.searchParams.set('error', 'access_denied');
    } else {
      const spaceId = allSpaces ? (await services.repo.getSpace(user.id))?.id : requestedSpace;
      if (!spaceId) return oauthError(reply);
      const code = randomToken();
      const grant = {
        id: randomUUID(),
        userId: user.id,
        spaceId,
        allSpaces,
        scopes: [...new Set(allowed)],
        clientId: valid.data.client_id,
        redirectUri: valid.data.redirect_uri,
        resource,
        challenge: valid.data.code_challenge,
        codeHash: digest(code),
        accessHash: null,
        refreshHash: null,
        accessUntil: null,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 120_000),
      };
      if (!await entitled(services, grant)) return sendError(reply, 403, 'MCP permission or space unavailable');
      await store.save(grant);
      setAuditContext(request, {
        resourceId: grant.id,
        details: {
          spaceId,
          allSpaces,
          scopes: grant.scopes,
          client: valid.client.name,
          redirectTarget: valid.client.redirectTarget,
        },
      });
      url.searchParams.set('code', code);
    }
    return sendOk(reply, { redirect: url.href });
  });

  app.post('/oauth/token', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request, reply) => {
    reply.header('Pragma', 'no-cache');
    const result = credentials.safeParse(request.body ?? {});
    if (!result.success) return oauthError(reply);
    const body = result.data;
    const basic = parseBasicClientAuth(request.headers.authorization);
    if (basic === 'invalid') return oauthError(reply, 'invalid_client', 'Malformed Basic authorization header', 401);
    if (basic && body.client_secret !== undefined) {
      return oauthError(reply, 'invalid_request', 'Multiple client authentication methods are not allowed');
    }
    if (basic && body.client_id !== undefined && body.client_id !== basic.clientId) {
      return oauthError(reply, 'invalid_request', 'Client identifier mismatch');
    }
    const clientId = basic?.clientId ?? body.client_id;
    const clientSecret = basic?.clientSecret ?? body.client_secret;
    if (!clientId) return oauthError(reply, 'invalid_client', 'Missing client_id', basic ? 401 : 400);

    const refresh = body.grant_type === 'refresh_token';
    const key = refresh ? 'refreshHash' : 'codeHash';
    const token = refresh ? body.refresh_token : body.code;
    if (!token || token.length !== 43) return oauthError(reply, 'invalid_grant');
    if (!resourceMatches(body.resource, resource)) return oauthError(reply, 'invalid_target');

    const grant = await store.lookup(key, digest(token));
    if (!grant || grant.resource !== resource || grant.expiresAt <= new Date()) {
      return oauthError(reply, 'invalid_grant');
    }
    if (grant.clientId !== clientId) {
      return oauthError(reply, 'invalid_grant');
    }
    const auth = clients.authenticateGrantClient(grant, clientId, clientSecret);
    if (!auth) {
      return oauthError(reply, 'invalid_client', 'Client authentication failed', basic ? 401 : 400);
    }
    if (!refresh && (
      body.redirect_uri !== grant.redirectUri
      || !/^[A-Za-z0-9._~-]{43,128}$/.test(body.code_verifier || '')
      || !tokensMatch(grant.challenge, digest(body.code_verifier!))
    )) {
      return oauthError(reply, 'invalid_grant');
    }

    const effectiveScopes = refresh ? parseRefreshScopes(body.scope, grant.scopes) : (grant.scopes as BookmarkScope[]);
    if (!effectiveScopes) return oauthError(reply, 'invalid_scope');
    if (!await entitled(services, { ...grant, scopes: effectiveScopes })) return oauthError(reply, 'invalid_grant');

    const access = randomToken();
    // Google Account Linking requires a stable refresh token for persistent linking.
    const renewal = auth.isGoogle && refresh ? token : randomToken();
    if (!await store.exchange(grant, key, {
      codeHash: null,
      accessHash: digest(access),
      refreshHash: digest(renewal),
      scopes: effectiveScopes,
      accessUntil: new Date(Date.now() + 900_000),
      expiresAt: new Date(Date.now() + 30 * 86400_000),
    })) {
      return oauthError(reply, 'invalid_grant');
    }
    return {
      access_token: access,
      refresh_token: renewal,
      token_type: 'Bearer',
      expires_in: 900,
      scope: effectiveScopes.join(' '),
    };
  });

  app.post('/oauth/revoke', async (request, reply) => {
    const input = z.object({
      token: z.string().min(1),
      client_id: z.string().min(1).max(2048).optional(),
      client_secret: z.string().max(512).optional(),
    }).safeParse(request.body ?? {});
    if (!input.success) return oauthError(reply);
    const basic = parseBasicClientAuth(request.headers.authorization);
    if (basic === 'invalid') return oauthError(reply, 'invalid_client', 'Malformed Basic authorization header', 401);
    const suppliedClientId = basic?.clientId ?? input.data.client_id;
    const suppliedSecret = basic?.clientSecret ?? input.data.client_secret;
    const hash = digest(input.data.token);
    const grant = await store.lookup('refreshHash', hash) || await store.lookup('accessHash', hash);
    if (grant) {
      if (suppliedClientId) {
        const auth = clients.authenticateGrantClient(grant, suppliedClientId, suppliedSecret);
        if (!auth) return reply.code(200).send({});
      }
      await store.remove(grant.userId, grant.id);
    }
    return reply.code(200).send({});
  });

  app.get('/api/mcp/connections', async (request, reply) => {
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const items = (await store.list(user.id)).filter(row => row.accessHash).map(row => {
      const info = clients.describeGrantClient(row);
      return {
        id: row.id,
        client: info.client,
        redirectTarget: info.redirectTarget,
        spaceId: row.spaceId,
        allSpaces: row.allSpaces,
        scopes: row.scopes,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
      };
    });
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
