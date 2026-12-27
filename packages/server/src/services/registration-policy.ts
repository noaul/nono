import { createHash, createHmac, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { encryptSecret } from '../utils/crypto.js';
import type { DeploymentOptions } from '../types.js';
import { requireVps } from './deployment-policy.js';

export const emailAddress = z.string().trim().max(254).email().toLowerCase();
const hostname = z.string().trim().max(253).regex(/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,}$/i);
export const policyInput = z.object({
  inviteOnly: z.boolean(),
  verifyEmail: z.boolean(),
  turnstile: z.boolean(),
  smtp: z.object({
    host: hostname, port: z.union([z.literal(465), z.literal(587)]),
    user: z.string().trim().min(1).max(255), from: emailAddress,
    password: z.string().min(1).max(1024),
  }).strict().nullable().optional(),
  widget: z.object({
    siteKey: z.string().trim().regex(/^[\w-]{10,100}$/),
    secret: z.string().trim().min(10).max(256),
  }).strict().nullable().optional(),
}).strict();

export type RegistrationPolicy = Omit<z.infer<typeof policyInput>, 'smtp' | 'widget'> & {
  revision: string;
  smtp?: string;
  widget?: { siteKey: string; encryptedSecret: string };
};
export type RegistrationProof = { revision: string; inviteDigest?: string; addressHash?: string; digest?: string };

export function rejectRegistration(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}

export function readPolicy(config: { registrationPolicy?: unknown }): RegistrationPolicy {
  return { inviteOnly: false, verifyEmail: false, turnstile: false, revision: '', ...config.registrationPolicy as Partial<RegistrationPolicy> };
}

export function relayReady() {
  return Boolean(process.env.REGISTRATION_RELAY_URL?.startsWith('https://') && process.env.REGISTRATION_RELAY_TOKEN &&
    emailAddress.safeParse(process.env.REGISTRATION_FROM).success);
}

export function configurePolicy(old: RegistrationPolicy, input: z.infer<typeof policyInput>, key: string, origin: string | null, options: DeploymentOptions = {}) {
  if (input.verifyEmail || input.smtp) requireVps(options, 'email');
  const { smtp, widget, ...flags } = input;
  const next: RegistrationPolicy = { ...flags, revision: randomUUID() };
  if (smtp) next.smtp = encryptSecret(JSON.stringify(smtp), key);
  else if (options.deploymentTarget !== 'cloudflare' && smtp === undefined && old.smtp) next.smtp = old.smtp;
  if (widget) next.widget = { siteKey: widget.siteKey, encryptedSecret: encryptSecret(widget.secret, key) };
  else if (widget === undefined && old.widget) next.widget = old.widget;
  if (next.verifyEmail && !next.smtp && !relayReady()) rejectRegistration(400, '请先配置 SMTP 发件邮箱');
  if (next.turnstile && (!next.widget || !origin)) rejectRegistration(400, '请先配置站点地址和 Turnstile 密钥');
  return next;
}

export function policySummary(policy: RegistrationPolicy, options: DeploymentOptions = {}) {
  const mail = options.deploymentTarget !== 'cloudflare';
  const relayConfigured = mail && relayReady();
  return {
    inviteOnly: policy.inviteOnly,
    verifyEmail: mail && policy.verifyEmail,
    turnstile: policy.turnstile,
    smtpConfigured: mail && Boolean(policy.smtp),
    relayConfigured,
    relayFrom: relayConfigured ? process.env.REGISTRATION_FROM : undefined,
    widgetConfigured: Boolean(policy.widget),
    widgetSiteKey: policy.widget?.siteKey,
  };
}

export function digestInvite(code: string) {
  return createHash('sha256').update(code).digest('hex');
}

export function emailProof(key: string, revision: string, email: string, code: string) {
  const hmac = (data: string) => createHmac('sha256', key).update(data).digest('hex');
  return { addressHash: hmac('registration:' + email), digest: hmac(JSON.stringify(['registration', revision, email, code])) };
}

export function assertProof(policy: RegistrationPolicy, proof?: RegistrationProof) {
  if ((proof?.revision ?? '') !== policy.revision || (policy.turnstile && !proof)) {
    rejectRegistration(409, '注册设置已变更，请刷新页面后重试');
  }
  if (policy.inviteOnly && !proof?.inviteDigest) invalidInvite();
  if (policy.verifyEmail && (!proof?.addressHash || !proof.digest)) invalidCode();
}

export function invalidInvite(): never { rejectRegistration(400, '邀请码无效、已失效或与邮箱不匹配'); }
export function invalidCode(): never { rejectRegistration(400, '邮箱验证码无效或已过期'); }
export function cooldown(): never { rejectRegistration(429, '请在 60 秒后再请求验证码'); }
