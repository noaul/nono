import { randomBytes, randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireAdminSession } from '../plugins/auth.js';
import { setAuditContext } from '../plugins/audit.js';
import { sendOk } from '../plugins/responses.js';
import { registrationIsOpen } from '../services/login-policy.service.js';
import { requireVps } from '../services/deployment-policy.js';
import { digestInvite, emailAddress, emailProof, invalidCode, invalidInvite, readPolicy, rejectRegistration,
  type RegistrationPolicy, type RegistrationProof } from '../services/registration-policy.js';
import type { AppServices } from '../types.js';
import { decryptSecret } from '../utils/crypto.js';
import { numericParam } from '../utils/route-params.js';

export const registrationFields = {
  email: emailAddress,
  inviteCode: z.string().trim().max(100).optional(),
  turnstileToken: z.string().trim().max(2048).optional(),
};
const sendSchema = z.object(registrationFields).strict();
const inviteSchema = z.object({ email: emailAddress.optional(), days: z.number().int().min(1).max(30).default(7) }).strict();

export async function checkRegistration(services: AppServices, policy: RegistrationPolicy,
  input: z.infer<typeof sendSchema> & { emailCode?: string }, request: FastifyRequest, sending = false) {
  if (sending || policy.verifyEmail || input.emailCode !== undefined) requireVps(services, 'email');
  const proof: RegistrationProof = { revision: policy.revision };
  if (policy.turnstile) {
    if (!policy.widget || !services.webAuthnOrigin || !input.turnstileToken) rejectRegistration(400, '请完成人机验证');
    let valid = false;
    try {
      const response = await (services.turnstileFetch ?? fetch)('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST', signal: AbortSignal.timeout(8000), redirect: 'error',
        body: new URLSearchParams({ secret: decryptSecret(policy.widget.encryptedSecret, services.encryptionKey),
          response: input.turnstileToken, remoteip: request.ip }),
      });
      if (!response.ok) throw new Error();
      const result = await response.json() as { success: boolean; hostname: string; action: string };
      valid = result.success === true && result.hostname === new URL(services.webAuthnOrigin).hostname && result.action === 'register';
    } catch {
      rejectRegistration(503, '人机验证服务暂不可用，请稍后重试');
    }
    if (!valid) rejectRegistration(400, '人机验证未通过，请重试');
  }
  if (policy.inviteOnly) {
    if (!input.inviteCode) invalidInvite();
    proof.inviteDigest = digestInvite(input.inviteCode);
    await services.repo.registration.checkInvite(proof.inviteDigest, input.email);
  }
  if (policy.verifyEmail && !sending) {
    if (!input.emailCode) invalidCode();
    const code = emailProof(services.sessionSecret, policy.revision, input.email, input.emailCode);
    await services.repo.registration.attempt(code);
    Object.assign(proof, code);
  }
  return proof;
}

async function sendCode(services: AppServices, policy: RegistrationPolicy, to: string, code: string) {
  if (services.registrationMail) return services.registrationMail(to, code);
  const subject = 'NoNo 注册验证码';
  const text = '你的 NoNo 注册验证码为 ' + code + '，10 分钟内有效。请勿转发。若非本人操作，请忽略此邮件。';
  if (policy.smtp) {
    const smtp = JSON.parse(decryptSecret(policy.smtp, services.encryptionKey));
    const { default: nodemailer } = await import('nodemailer');
    const client = nodemailer.createTransport({
      host: smtp.host, port: smtp.port, secure: smtp.port === 465, requireTLS: true,
      auth: { user: smtp.user, pass: smtp.password }, connectionTimeout: 7000, greetingTimeout: 7000,
      socketTimeout: 10000, disableFileAccess: true, disableUrlAccess: true,
    });
    await client.sendMail({ from: { name: 'NoNo', address: smtp.from }, to, subject, text });
    return;
  }
  const { REGISTRATION_RELAY_URL: url, REGISTRATION_RELAY_TOKEN: token, REGISTRATION_FROM: from } = process.env;
  if (!url || !token || !from || new URL(url).protocol !== 'https:') throw new Error();
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountEmail: from, name: 'NoNo', receiveEmail: [to], subject, text }),
  });
  const result = await response.json() as { id?: string; rejected?: number };
  if (!response.ok || !result.id || result.rejected !== 0) throw new Error();
}

export async function registrationRoutes(app: FastifyInstance, services: AppServices) {
  const store = services.repo.registration;
  app.post('/api/auth/email-code', { config: { rateLimit: { max: 3, timeWindow: '1 minute' } } }, async (request, reply) => {
    requireVps(services, 'email');
    const config = await services.repo.getConfig();
    const policy = readPolicy(config);
    if (!registrationIsOpen(config) || !policy.verifyEmail) rejectRegistration(403, '邮箱验证未开放');
    const input = sendSchema.parse(request.body);
    await checkRegistration(services, policy, input, request, true);
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const proof = emailProof(services.sessionSecret, policy.revision, input.email, code);
    await store.reserve({ ...proof, sentAt: new Date(), expiresAt: new Date(Date.now() + 600_000) });
    try {
      await sendCode(services, policy, input.email, code);
    } catch {
      await store.cancel(proof);
      rejectRegistration(503, '验证码发送失败，请稍后重试');
    }
    return sendOk(reply, { expiresIn: 600, retryAfter: 60 });
  });

  const base = '/api/admin/registration-invites';
  app.get(base, async (request, reply) => {
    if (!await requireAdminSession(request, reply, services)) return;
    return sendOk(reply, (await store.list()).map(({ digest, ...item }) => item));
  });
  app.post(base, async (request, reply) => {
    if (!await requireAdminSession(request, reply, services)) return;
    setAuditContext(request, { action: 'create', resourceType: 'system', resourceLabel: '注册邀请', details: {} });
    const { days, email } = inviteSchema.parse(request.body);
    const code = randomBytes(18).toString('base64url');
    const { digest, ...item } = await store.issue({ digest: digestInvite(code), email: email ?? null, expiresAt: new Date(Date.now() + days * 86400000) });
    return sendOk(reply, { ...item, code });
  });
  app.delete(base + '/:id', async (request, reply) => {
    if (!await requireAdminSession(request, reply, services)) return;
    const id = numericParam(request);
    setAuditContext(request, { action: 'revoke', resourceType: 'system', resourceLabel: '注册邀请', resourceId: id, details: {} });
    await store.revoke(id);
    return sendOk(reply, { ok: true });
  });
}
