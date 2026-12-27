import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { FastifyInstance } from 'fastify';
import type { AppServices } from '../types.js';
import { grantStore, entitled, bookmarkScopes } from '../services/mcp/grants.js';
import { registerBookmarkTools } from '../services/mcp/tools.js';
import { oauthRoutes, digest } from './oauth.js';
import { mcpTokenRoutes } from './mcp-tokens.js';

export async function mcpRoutes(app: FastifyInstance, services: AppServices) {
  const store = grantStore(services);
  const origin = services.webAuthnOrigin || 'http://localhost';
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16384 }, (_, raw, done) => {
    const params = new URLSearchParams(String(raw));
    if (new Set(params.keys()).size !== params.size) return done(null, {});
    done(null, Object.fromEntries(params));
  });
  app.addHook('onRequest', async (_, reply) => {
    reply.header('Cache-Control', 'private, no-store').header('Referrer-Policy', 'no-referrer');
  });
  oauthRoutes(app, services, origin, store);
  const resource = origin + '/mcp';
  const tokens = mcpTokenRoutes(app, services, resource);
  app.route({ method: ['POST', 'GET', 'DELETE'], url: '/mcp', bodyLimit: 128 * 1024, handler: async (request, reply) => {
    const allowedOrigins = new Set(
      (process.env.CORS_ORIGIN || '').split(',').map(value => value.trim()).filter(Boolean),
    );
    if (request.headers.origin && request.headers.origin !== origin && !allowedOrigins.has(request.headers.origin)) {
      return reply.code(403).send({ error: 'invalid_origin' });
    }
    const value = request.headers.authorization?.match(/^Bearer ([\w-]{43}|nono_mcp_[\w-]{43})$/i)?.[1];
    const personal = value && value.length > 43 ? await tokens.find(value) : null;
    const oauth = value?.length === 43 ? await store.lookup('accessHash', digest(value)) : null;
    const credential = personal ? { ...personal, allSpaces: true as const }
      : oauth && oauth.resource === resource && oauth.expiresAt > new Date() && oauth.accessUntil && oauth.accessUntil > new Date()
        ? oauth : null;
    const access = credential && await entitled(services, credential);
    if (!access || !credential) {
      reply.header('WWW-Authenticate', `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${bookmarkScopes.join(' ')}"`);
      return reply.code(401).send({ error: 'invalid_token' });
    }
    if (request.method !== 'POST') return reply.header('Allow', 'POST').code(405).send({ error: 'method_not_allowed' });
    if (Array.isArray(request.body)) return reply.code(400).send({ error: 'batch_not_supported' });
    const { user } = access;
    const { userId, id, scopes, allSpaces } = credential;
    const grant = { id, userId, scopes, allSpaces, spaceId: access.spaceId };
    if (personal) await tokens.touch(personal);
    const server = new McpServer({ name: 'nono-bookmarks', version: '1.0.0' });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    let tool = 'unknown';
    let ok = false;
    let spaceId = grant.spaceId;
    registerBookmarkTools(server, services, grant, (name, success, target) => { tool = name; ok = success; spaceId = target ?? grant.spaceId; });
    try {
      await server.connect(transport);
      const headers = new Headers();
      for (const key of ['accept', 'content-type', 'mcp-protocol-version']) {
        const header = request.headers[key];
        if (typeof header === 'string') headers.set(key, header);
      }
      const response = await transport.handleRequest(new Request(resource, { method: 'POST', headers }), { parsedBody: request.body });
      response.headers.forEach((v, k) => reply.header(k, v));
      return reply.code(response.status).send(await response.text());
    } finally {
      await server.close();
      if ((request.body as { method?: string })?.method === 'tools/call') {
        await services.auditLogService.record({
          actorUserId: user.id, actorUsername: user.username, actorRole: user.role, resourceType: 'mcp',
          resourceId: grant.id, action: tool, result: ok ? 'success' : 'failure', statusCode: ok ? 200 : 400,
          details: { spaceId },
        }).catch(() => request.log.error('MCP audit unavailable'));
      }
    }
  } });
}
