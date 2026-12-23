import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { McpToken } from '../generated/prisma/client.js';
import { setAuditContext } from '../plugins/audit.js';
import { requireBrowserSession } from '../plugins/auth.js';
import { sendError, sendOk } from '../plugins/responses.js';
import { bookmarkScopes, entitled } from '../services/mcp/grants.js';
import { MemoryRepository } from '../services/repository.js';
import type { AppServices } from '../types.js';
import { digest } from './oauth.js';

const createToken = z.strictObject({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(bookmarkScopes)).min(1).max(3).default([...bookmarkScopes])
    .refine(values => values.includes('bookmarks:read') && new Set(values).size === values.length),
  days: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365), z.null()]).default(90),
});

function metadata({ id, name, suffix, scopes, expiresAt, lastUsedAt, createdAt }: McpToken) {
  return { id, name, suffix, scopes, expiresAt, lastUsedAt, createdAt };
}

export function mcpTokenRoutes(app: FastifyInstance, services: AppServices, resource: string) {
  const memory = services.repo instanceof MemoryRepository ? services.repo : null;
  const db = services.prisma?.mcpToken;

  app.get('/api/mcp/tokens', async (request, reply) => {
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const rows = memory
      ? memory.mcpTokens.filter(item => item.userId === user.id)
      : await db.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' } });
    return sendOk(reply, { items: rows.map(metadata) });
  });

  app.post('/api/mcp/tokens', { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    setAuditContext(request, { action: 'create', resourceType: 'mcp', details: {} });
    const { name, scopes, days } = createToken.parse(request.body);
    if (!await entitled(services, { userId: user.id, allSpaces: true, scopes })) {
      return sendError(reply, 403, 'MCP permission or space unavailable');
    }
    const token = 'nono_mcp_' + randomBytes(32).toString('base64url');
    const row: McpToken = {
      id: randomUUID(), userId: user.id, name, scopes, resource, tokenHash: digest(token), suffix: token.slice(-4),
      createdAt: new Date(), lastUsedAt: null, expiresAt: days ? new Date(Date.now() + days * 86400_000) : null,
    };
    if (memory) memory.mcpTokens.unshift(row);
    else await db.create({ data: row });
    setAuditContext(request, { resourceId: row.id, details: { scopes, days, allSpaces: true } });
    return sendOk(reply, { item: metadata(row), token });
  });

  app.delete('/api/mcp/tokens/:id', async (request, reply) => {
    const user = await requireBrowserSession(request, reply, services);
    if (!user) return;
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    if (memory) memory.mcpTokens = memory.mcpTokens.filter(item => item.userId !== user.id || item.id !== id);
    else await db.deleteMany({ where: { id, userId: user.id } });
    setAuditContext(request, { action: 'revoke', resourceType: 'mcp', resourceId: id, details: {} });
    return sendOk(reply, { ok: true });
  });

  return {
    async find(token: string) {
      const tokenHash = digest(token);
      const row = memory ? memory.mcpTokens.find(item => item.tokenHash === tokenHash)
        : await db.findUnique({ where: { tokenHash } });
      if (!row || row.resource !== resource || (row.expiresAt && row.expiresAt <= new Date())) return null;
      return row;
    },
    async touch(row: McpToken) {
      if (row.lastUsedAt && row.lastUsedAt.getTime() > Date.now() - 300_000) return;
      if (memory) row.lastUsedAt = new Date();
      else await db.updateMany({ where: { id: row.id }, data: { lastUsedAt: new Date() } });
    },
  };
}
