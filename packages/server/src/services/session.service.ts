import type { FastifyReply, FastifyRequest } from 'fastify';
import type { LoginMethod } from './login-policy.service.js';
import type { Repository } from './repository.js';

export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export async function issueBrowserSession(repo: Repository, userId: number, request: FastifyRequest, reply: FastifyReply, method?: LoginMethod) {
  const session = await repo.createSession(userId, {
    userAgent: request.headers['user-agent']?.slice(0, 500) || null,
    ipAddress: request.ip?.slice(0, 80) || null,
    method,
    expiresAt: new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000),
  });
  reply.setCookie('nono_session', session.token, sessionCookieOptions(request));
  (request as any).authSessionId = session.id;
  return session;
}

export function clearBrowserSession(reply: FastifyReply, request?: FastifyRequest) {
  const secure = process.env.NODE_ENV === 'production' || request?.protocol === 'https';
  reply.clearCookie('nono_session', { path: '/', httpOnly: true, sameSite: 'lax', secure });
}

export function currentSessionId(request: FastifyRequest) {
  const value = (request as any).authSessionId;
  return typeof value === 'string' ? value : null;
}

function sessionCookieOptions(request?: FastifyRequest) {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production' || request?.protocol === 'https',
    maxAge: SESSION_MAX_AGE_SECONDS,
  };
}
