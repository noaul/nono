import { accountIdentity, computeAccess, type BusinessPermission, type PlatformPermission } from '../services/access-policy.service.js';
import { timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppServices, AuthUser } from '../types.js';
import { spaceContext, spaceNotFound, type SpaceContext } from '../services/space.service.js';
import type { UserRecord } from '../services/repository.js';
import { setAuditContext } from './audit.js';
import { sendError } from './responses.js';
import { hasApiTokenScope, requiredApiTokenScope } from '../utils/api-token-scopes.js';

const authRecord = Symbol('nono.auth-record');
const tokenSpace = Symbol('nono.token-space');
type AuthRequest = FastifyRequest & { [authRecord]?: UserRecord; [tokenSpace]?: number | null };

export async function resolveUser(request: FastifyRequest, services: AppServices): Promise<AuthUser | null> {
  const bearer = request.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (bearer) {
    const record = await services.repo.findToken(bearer);
    if (record && record.user.status !== 'disabled') {
      (request as any).authTokenScopes = record.scopes;
      (request as AuthRequest)[tokenSpace] = record.allSpaces ? null : record.spaceId;
      if (!record.lastUsedAt || record.lastUsedAt.getTime() < Date.now() - 5 * 60 * 1000) {
        await services.repo.touchToken(record.id);
      }
      (request as AuthRequest)[authRecord] = record.user;
      return accountIdentity(record.user);
    }
    return null;
  }
  const token = (request.cookies as Record<string, string> | undefined)?.nono_session;
  if (token) {
    const tracked = await services.repo.findSession(token);
    if (tracked && tracked.user.status !== 'disabled') {
      (request as any).authSessionId = tracked.id;
      if (tracked.lastSeenAt.getTime() < Date.now() - 5 * 60 * 1000) {
        await services.repo.touchSession(tracked.id);
      }
      (request as AuthRequest)[authRecord] = tracked.user;
      return accountIdentity(tracked.user);
    }
  }
  return null;
}

export async function requireAuth(request: FastifyRequest, reply: FastifyReply, services: AppServices) {
  const user = await resolveUser(request, services);
  if (!user) {
    sendError(reply, 401, 'Authentication required');
    return null;
  }
  const tokenScopes = (request as any).authTokenScopes as string[] | undefined;
  if (tokenScopes && !hasApiTokenScope(tokenScopes, requiredApiTokenScope(request))) {
    sendError(reply, 403, 'API token scope is insufficient');
    return null;
  }
  const businessPermission = requiredBusinessPermission(request);
  const record = (request as AuthRequest)[authRecord];
  if (businessPermission && record) {
    const access = computeAccess(record, await services.repo.getAccessPolicy());
    if (!access.permissions[businessPermission].allowed) {
      sendError(reply, 403, 'Business permission required');
      return null;
    }
  }
  (request as any).user = user;
  return user;
}

export async function selectedSpace(request: FastifyRequest, services: AppServices, user: AuthUser) {
  const header = request.headers['x-space-id'];
  const supplied = header === undefined ? undefined : parseSpaceId(header);
  const bound = (request as AuthRequest)[tokenSpace];
  if (isBearerRequest(request) && (bound === undefined || bound !== null && supplied !== undefined && bound !== supplied)) {
    throw spaceNotFound();
  }
  const spaceId = bound ?? supplied;
  const space = await services.repo.getSpace(spaceId === undefined ? user.id : { userId: user.id, spaceId });
  if (!space) throw spaceNotFound();
  if (space.visibility !== 'legacy') setAuditContext(request, { hideResourceContent: true });
  return space;
}

export function parseSpaceId(value: unknown): number {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value) || Number(value) > 2_147_483_647) {
    throw Object.assign(new Error('Invalid space id'), { statusCode: 400 });
  }
  return Number(value);
}

export async function requireBookmarkSpace(request: FastifyRequest, reply: FastifyReply, services: AppServices, browser = false): Promise<SpaceContext | null> {
  const user = await (browser ? requireBrowserSession : requireAuth)(request, reply, services);
  return user ? spaceContext(await selectedSpace(request, services, user)) : null;
}

export async function requireBrowserSession(request: FastifyRequest, reply: FastifyReply, services: AppServices) {
  const user = await requireAuth(request, reply, services);
  if (!user) return null;
  if (!(request as any).authSessionId || isBearerRequest(request)) {
    sendError(reply, 403, 'A browser session is required');
    return null;
  }
  return user;
}

export function isBearerRequest(request: FastifyRequest) {
  return /^Bearer\s+/i.test(request.headers.authorization || '');
}

function hasPlatformAccess(user: AuthUser, permission?: PlatformPermission) {
  return user.role === 'admin' && (user.isOwner || permission && user.platformPermissions?.includes(permission));
}

export const requireAdmin = (...args: Parameters<typeof requireAdminSession>) => requireAdminSession(...args);

export async function requireAdminSession(request: FastifyRequest, reply: FastifyReply, services: AppServices, permission?: PlatformPermission) {
  const user = await requireBrowserSession(request, reply, services);
  if (!user) return null;
  if (!hasPlatformAccess(user, permission)) {
    sendError(reply, 403, 'Platform permission required');
    return null;
  }
  return user;
}

export function tokensMatch(expected: string, supplied: string | string[] | undefined) {
  const expectedBuffer = Buffer.from(expected);
  const suppliedBuffer = Buffer.from(typeof supplied === 'string' ? supplied : '');
  return expectedBuffer.length === suppliedBuffer.length && timingSafeEqual(expectedBuffer, suppliedBuffer);
}

function requiredBusinessPermission(request: FastifyRequest): BusinessPermission | null {
  const path = request.url.split('?', 1)[0];
  const bookmarks = /^\/api\/admin\/(?:links|folders|bookmarks|tags|trash|shares|site|spaces)(?:\/|$)/.test(path) ||
    /^\/api\/mobile\/bookmarks(?:\/|$)/.test(path) || /^\/api\/ai\/(?:analyze|save)$/.test(path);
  if (!bookmarks) return null;
  const read = request.method === 'GET' || request.method === 'HEAD' ||
    path === '/api/admin/links/lookup' || path === '/api/admin/bookmarks/preview' || path === '/api/ai/analyze';
  return read ? 'bookmarks:read' : 'bookmarks:write';
}
