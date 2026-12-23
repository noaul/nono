import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppServices } from '../../types.js';
import { requireAdminSession } from '../../plugins/auth.js';
import { setAuditContext } from '../../plugins/audit.js';
import { sendOk } from '../../plugins/responses.js';
import { businessPermissions, hardLimits, platformPermissions, type AccessPolicy, type AttributeValue } from '../../services/access-policy.service.js';

const safeKey = z.string().max(64).regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
  .refine((key) => !['constructor', 'prototype'].includes(key));
export const membershipSchema = z.enum(['standard', 'vip']);
export const statusSchema = z.enum(['active', 'disabled']);
export const timestampSchema = z.iso.datetime({ offset: true });
export const businessRulesSchema = z.partialRecord(z.enum(businessPermissions), z.enum(['allow', 'deny']));
export const quotaOverridesSchema = z.partialRecord(z.enum(['spaces', 'bookmarks', 'folders', 'batch']), z.number().int().min(0).max(100_000).nullable());
export const groupMembershipsSchema = z.array(z.object({
  groupId: safeKey,
  expiresAt: timestampSchema.nullable().optional(),
}).strict()).max(100).refine((entries) => new Set(entries.map(({ groupId }) => groupId)).size === entries.length);
export const attributeValuesSchema = z.record(safeKey, z.union([z.string().max(500), z.number(), z.boolean()]));

const planSchema = z.object({
  businessRules: businessRulesSchema.default({}),
  quotaOverrides: quotaOverridesSchema.default({}),
}).strict();
const groupSchema = planSchema.safeExtend({ name: z.string().trim().min(1).max(80) });
const attributeSchema = z.object({
  label: z.string().trim().min(1).max(80),
  type: z.enum(['text', 'number', 'date', 'boolean', 'enum']),
  options: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
}).strict().refine(({ type, options }) => type !== 'enum' || options && options.length > 0 && new Set(options).size === options.length);

export function assertAttributes(policy: AccessPolicy, attributes: Record<string, AttributeValue>) {
  for (const [key, value] of Object.entries(attributes)) {
    const definition = policy.attributes.find((attribute) => attribute.key === key);
    const valid = definition && {
      text: typeof value === 'string',
      number: typeof value === 'number',
      boolean: typeof value === 'boolean',
      date: timestampSchema.safeParse(value).success || z.iso.date().safeParse(value).success,
      enum: typeof value === 'string' && definition.options?.includes(value),
    }[definition.type];
    if (!valid) throw Object.assign(new Error(`Invalid value for attribute ${key}`), { statusCode: 400 });
  }
}

export async function permissionRoutes(app: FastifyInstance, services: AppServices) {
  app.get('/api/admin/permissions', async (request, reply) => {
    if (!await requireAdminSession(request, reply, services, 'users:read')) return;
    return sendOk(reply, { platformPermissions, businessPermissions, hardLimits, ...await services.repo.getAccessPolicy() });
  });

  app.put('/api/admin/permissions/groups/:id', async (request, reply) => {
    if (!await requireAdminSession(request, reply, services)) return;
    const id = keyParam(request);
    const group = { id, ...groupSchema.parse(request.body) };
    await services.repo.updateAccessPolicy((policy) => ({
      ...policy, groups: [...policy.groups.filter((entry) => entry.id !== id), group],
    }));
    auditPolicy(request, 'group', id, group);
    return sendOk(reply, group);
  });

  app.delete('/api/admin/permissions/groups/:id', async (request, reply) => {
    if (!await requireAdminSession(request, reply, services)) return;
    const id = keyParam(request);
    await services.repo.updateAccessPolicy((policy) => ({ ...policy, groups: policy.groups.filter((group) => group.id !== id) }));
    auditPolicy(request, 'group', id);
    return sendOk(reply, { ok: true });
  });

  app.put('/api/admin/permissions/attributes/:id', async (request, reply) => {
    if (!await requireAdminSession(request, reply, services)) return;
    const key = keyParam(request);
    const attribute = { key, ...attributeSchema.parse(request.body) };
    await services.repo.updateAccessPolicy((policy) => ({
      ...policy, attributes: [...policy.attributes.filter((entry) => entry.key !== key), attribute],
    }));
    auditPolicy(request, 'attribute', key, attribute);
    return sendOk(reply, attribute);
  });

  app.delete('/api/admin/permissions/attributes/:id', async (request, reply) => {
    if (!await requireAdminSession(request, reply, services)) return;
    const key = keyParam(request);
    await services.repo.updateAccessPolicy((policy) => ({ ...policy, attributes: policy.attributes.filter((attribute) => attribute.key !== key) }));
    auditPolicy(request, 'attribute', key);
    return sendOk(reply, { ok: true });
  });

  app.put('/api/admin/permissions/plans/:id', async (request, reply) => {
    if (!await requireAdminSession(request, reply, services)) return;
    const membership = membershipSchema.parse((request.params as { id: string }).id);
    const plan = planSchema.parse(request.body);
    await services.repo.updateAccessPolicy((policy) => ({ ...policy, plans: { ...policy.plans, [membership]: plan } }));
    auditPolicy(request, 'plan', membership, plan);
    return sendOk(reply, plan);
  });

  app.put('/api/admin/permissions/features', async (request, reply) => {
    if (!await requireAdminSession(request, reply, services)) return;
    const input = z.object({ disabledBusinessPermissions: z.array(z.enum(businessPermissions)).max(businessPermissions.length) }).strict().parse(request.body);
    await services.repo.updateAccessPolicy((policy) => ({ ...policy, ...input }));
    auditPolicy(request, 'permission', 'features', input);
    return sendOk(reply, input);
  });
}

function keyParam(request: FastifyRequest) {
  return safeKey.parse((request.params as { id: string }).id);
}

function auditPolicy(request: FastifyRequest, resourceType: string, resourceId: string, after?: unknown) {
  setAuditContext(request, { resourceType, resourceId, details: after === undefined ? {} : { after } });
}
