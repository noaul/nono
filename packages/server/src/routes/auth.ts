import { checkRegistration, registrationFields, registrationRoutes } from './registration.js';
import { readPolicy } from '../services/registration-policy.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppServices } from '../types.js';
import { loginMethods, effectiveLoginMethods, registrationIsOpen, readLoginPolicy } from '../services/login-policy.service.js';
import { setAuditContext } from '../plugins/audit.js';
import { webAuthnContext } from './passkeys.js';
import { sendOk } from '../plugins/responses.js';
import { requireAdminSession, resolveUser, tokensMatch } from '../plugins/auth.js';
import { assertStrongPassword, loginUser, registerUser, setupAdmin } from '../services/auth.service.js';
import { publicUser, type UserRecord } from '../services/repository.js';
import { clearBrowserSession, currentSessionId, issueBrowserSession } from '../services/session.service.js';

const authSchema = z.object({
  username: z.string().trim().min(2).max(40),
  email: z.string().email().optional(),
  displayName: z.string().trim().max(80).optional(),
  password: z.string().min(1),
  bootstrapToken: z.string().optional(),
});
const registrationSchema = authSchema.extend({ ...registrationFields, emailCode: z.string().trim().regex(/^\d{6}$/).optional() });
const loginPolicySchema = z.object({ loginMethods: z.array(z.enum(loginMethods)).min(1).max(2) }).strict();

export async function authRoutes(app: FastifyInstance, services: AppServices) {
  await registrationRoutes(app, services);
  app.post('/api/auth/setup', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (request, reply) => {
    const input = authSchema.parse(request.body);
    assertBootstrapToken(services.bootstrapToken, input.bootstrapToken);
    assertStrongPassword(input.password);
    const user = await setupAdmin(services.repo, input);
    await issueBrowserSession(services.repo, user.id, request, reply);
    await recordUserCreation(services, request, user, 'setup');
    return sendOk(reply, { user: publicUser(user) });
  });

  app.post('/api/auth/register', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (request, reply) => {
    const config = await services.repo.getConfig();
    if (!registrationIsOpen(config)) throw Object.assign(new Error('Registration is closed'), { statusCode: 403 });
    const input = registrationSchema.parse(request.body);
    assertStrongPassword(input.password);
    const proof = await checkRegistration(services, readPolicy(config), input, request);
    const user = await registerUser(services.repo, input, proof);
    await recordUserCreation(services, request, user, 'registration');
    return sendOk(reply, { user: publicUser(user) });
  });

  app.get('/api/admin/login-policy', async (request, reply) => {
    const user = await requireAdminSession(request, reply, services);
    if (!user) return;
    return sendOk(reply, await readLoginPolicy(services.repo, user.id));
  });

  app.put('/api/admin/login-policy', async (request, reply) => {
    const user = await requireAdminSession(request, reply, services);
    if (!user) return;
    const input = loginPolicySchema.parse(request.body);
    const chosen = loginMethods.filter((method) => input.loginMethods.includes(method));
    if (!chosen.includes('password')) webAuthnContext(request, services);
    await services.repo.updateLoginMethods(user.id, chosen);
    setAuditContext(request, { action: 'update', resourceType: 'system', resourceId: 'login-policy', details: { loginMethods: chosen } });
    return sendOk(reply, await readLoginPolicy(services.repo, user.id));
  });

  app.post('/api/auth/login', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (request, reply) => {
    const input = authSchema.pick({ username: true, password: true }).parse(request.body);
    const { user } = await loginUser(services.repo, input);
    await issueBrowserSession(services.repo, user.id, request, reply, 'password');
    return sendOk(reply, { user: publicUser(user) });
  });

  app.post('/api/auth/logout', async (request, reply) => {
    const user = await resolveUser(request, services);
    const sessionId = currentSessionId(request);
    if (user && sessionId) await services.repo.deleteSession(user.id, sessionId);
    clearBrowserSession(reply, request);
    return sendOk(reply, { ok: true });
  });

  app.get('/api/auth/session', async (request, reply) => {
    const user = await resolveUser(request, services);
    const config = await services.repo.getConfig();
    const policy = readPolicy(config);
    // Do not silently waive a verification requirement imported from a VPS.
    const blocked = services.deploymentTarget === 'cloudflare' && policy.verifyEmail;
    return sendOk(reply, {
      registration: { inviteOnly: policy.inviteOnly, verifyEmail: !blocked && policy.verifyEmail, turnstileSiteKey: policy.turnstile ? policy.widget?.siteKey : undefined },
      authenticated: Boolean(user),
      setupRequired: !config.initializedAt,
      allowRegistration: config.allowRegistration,
      registrationOpen: !blocked && registrationIsOpen(config),
      loginMethods: effectiveLoginMethods(config),
      user,
    });
  });
}

function assertBootstrapToken(expected: string, supplied: string | undefined) {
  if (!expected) return;
  if (!tokensMatch(expected, supplied)) {
    throw Object.assign(new Error('Invalid bootstrap token'), { statusCode: 403 });
  }
}


async function recordUserCreation(services: AppServices, request: FastifyRequest, user: UserRecord, source: 'setup' | 'registration') {
  try {
    await services.auditLogService.record({
      actorUserId: user.id,
      actorUsername: user.username,
      actorRole: user.role,
      action: 'create',
      resourceType: 'user',
      resourceId: String(user.id),
      resourceLabel: user.username,
      result: 'success',
      statusCode: 200,
      ipAddress: request.ip || null,
      userAgent: String(request.headers['user-agent'] || '').slice(0, 500) || null,
      details: { source, after: publicUser(user) },
    });
  } catch (error) {
    request.log.error({ err: error }, 'failed to persist user creation audit log');
  }
}
