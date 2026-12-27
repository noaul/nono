import { configurePolicy, policyInput, policySummary, readPolicy } from '../../services/registration-policy.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppServices } from '../../types.js';
import { requireAdminSession } from '../../plugins/auth.js';
import { sendOk } from '../../plugins/responses.js';
import { type AppConfigRecord, type UserRecord } from '../../services/repository.js';
import { accountIdentity, computeAccess, effectiveMembership, platformPermissions } from '../../services/access-policy.service.js';
import { setAuditContext } from '../../plugins/audit.js';
import { numericParam } from '../../utils/route-params.js';
import {
  assertAttributes, attributeValuesSchema, businessRulesSchema, groupMembershipsSchema,
  membershipSchema, permissionRoutes, quotaOverridesSchema, statusSchema, timestampSchema,
} from './permissions.js';

const roleSchema = z.enum(['admin', 'user']);
const userUpdateSchema = z.object({
  role: roleSchema.optional(),
  displayName: z.string().trim().min(1).max(80).optional(),
  email: z.string().email().optional(),
  status: statusSchema.optional(),
  membership: membershipSchema.optional(),
  vipExpiresAt: timestampSchema.nullable().optional(),
  platformPermissions: z.array(z.enum(platformPermissions)).max(platformPermissions.length).optional(),
  groupMemberships: groupMembershipsSchema.optional(),
  attributes: attributeValuesSchema.optional(),
  businessRules: businessRulesSchema.optional(),
  quotaOverrides: quotaOverridesSchema.optional(),
}).strict();

const filtersSchema = z.object({
  q: z.string().trim().max(120).optional(),
  role: roleSchema.optional(),
  status: statusSchema.optional(),
  membership: membershipSchema.optional(),
  groupId: z.string().max(64).optional(),
  attribute: z.string().max(64).optional(),
  value: z.string().max(500).optional(),
});

const configSchema = z.object({
  allowRegistration: z.boolean().optional(),
  registrationPolicy: policyInput.optional(),
  settings: z.object({ theme: z.enum(['light', 'dark', 'auto']).optional() }).strict().optional(),
}).strict();

export async function userRoutes(app: FastifyInstance, services: AppServices) {
  function publicConfig(config: AppConfigRecord) {
    return {
      id: config.id, allowRegistration: config.allowRegistration,
      registrationPolicy: policySummary(readPolicy(config), services),
      settings: { theme: config.settings.theme },
    };
  }

  await permissionRoutes(app, services);

  app.get('/api/admin/users', async (request, reply) => {
    if (!await requireAdminSession(request, reply, services, 'users:read')) return;
    const filters = filtersSchema.parse(request.query);
    const query = filters.q?.toLowerCase();
    const now = Date.now();
    const users = (await services.repo.listUsers()).filter((user) =>
      (!query || [user.username, user.email, user.displayName].some((field) => field.toLowerCase().includes(query))) &&
      (!filters.role || filters.role === user.role) &&
      (!filters.status || filters.status === (user.status ?? 'active')) &&
      (!filters.membership || filters.membership === effectiveMembership(user, now)) &&
      (!filters.groupId || user.groupMemberships?.some((entry) => entry.groupId === filters.groupId && (!entry.expiresAt || Date.parse(entry.expiresAt) > now))) &&
      (!filters.attribute || filters.value === undefined || String(user.attributes?.[filters.attribute]) === filters.value)
    );
    return sendOk(reply, users.map(managedUser));
  });

  app.get('/api/admin/users/:id/access', async (request, reply) => {
    if (!await requireAdminSession(request, reply, services, 'users:read')) return;
    const { repo } = services;
    const user = await repo.findUserById(numericParam(request));
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });
    return sendOk(reply, computeAccess(user, await repo.getAccessPolicy()));
  });

  app.put('/api/admin/users/:id', async (request, reply) => {
    auditUserChange(request);
    const admin = await requireAdminSession(request, reply, services, 'users:manage');
    if (!admin) return;
    const input = userUpdateSchema.parse(request.body);
    const { vipExpiresAt, ...fields } = input;
    const id = numericParam(request);
    const { repo } = services;
    const current = await repo.findUserById(id);
    const before = current ? auditUser(current) : null;
    const patch: Partial<UserRecord> = { ...fields };
    if (vipExpiresAt !== undefined) patch.vipExpiresAt = vipExpiresAt === null ? null : new Date(vipExpiresAt);
    if (input.membership === 'standard') patch.vipExpiresAt = null;
    if (input.role === 'user') patch.platformPermissions = [];
    if (patch.attributes || patch.groupMemberships) {
      const policy = await repo.getAccessPolicy();
      if (patch.attributes) assertAttributes(policy, patch.attributes);
      if (patch.groupMemberships?.some(({ groupId }) => !policy.groups.some((group) => group.id === groupId))) {
        throw Object.assign(new Error('Unknown user group'), { statusCode: 400 });
      }
    }
    const saved = await repo.updateUser(id, patch, admin.id);
    setAuditContext(request, { resourceId: id, resourceLabel: saved.username, details: { before, after: auditUser(saved) } });
    return sendOk(reply, managedUser(saved));
  });

  app.post('/api/admin/users/:id/revoke-sessions', async (request, reply) => {
    auditUserChange(request);
    const admin = await requireAdminSession(request, reply, services, 'users:manage');
    if (!admin) return;
    const id = numericParam(request);
    await services.repo.revokeUserSessions(id, admin.id);
    setAuditContext(request, { action: 'revoke', resourceType: 'session', resourceId: id });
    return sendOk(reply, { ok: true });
  });

  app.delete('/api/admin/users/:id', async (request, reply) => {
    auditUserChange(request);
    const admin = await requireAdminSession(request, reply, services, 'users:manage');
    if (!admin) return;
    const id = numericParam(request);
    if (id === admin.id) throw Object.assign(new Error('You cannot delete your own account'), { statusCode: 400 });
    const current = await services.repo.findUserById(id);
    await services.repo.deleteUser(id, admin.id);
    setAuditContext(request, { resourceId: id, resourceLabel: current?.username, details: { before: current ? auditUser(current) : null } });
    return sendOk(reply, { ok: true });
  });

  app.get('/api/admin/config', async (request, reply) => {
    if (!await requireAdminSession(request, reply, services)) return;
    return sendOk(reply, publicConfig(await services.repo.getConfig()));
  });

  app.put('/api/admin/config', async (request, reply) => {
    const admin = await requireAdminSession(request, reply, services);
    if (!admin) return;
    setAuditContext(request, { resourceType: 'system', resourceId: 'registration', resourceLabel: '注册与用户策略', details: {} });
    return services.backupOperationGate.runExclusive(async () => {
      const input = configSchema.parse(request.body);
      const current = await services.repo.getConfig();
      const { registrationPolicy, ...general } = input;
      const updated = await services.repo.updateConfig({
        ...general,
        ...(registrationPolicy ? { registrationPolicy: configurePolicy(readPolicy(current), registrationPolicy, services.encryptionKey, services.webAuthnOrigin, services) } : {}),
        settings: input.settings ? { ...current.settings, ...input.settings } : current.settings,
      });
      const response = publicConfig(updated);
      setAuditContext(request, { details: { before: publicConfig(current), after: response } });
      return sendOk(reply, response);
    });
  });
}

function managedUser(user: UserRecord) {
  return {
    ...accountIdentity(user),
    assignedMembership: user.membership ?? 'standard',
    assignedPlatformPermissions: user.platformPermissions ?? [],
    emailVerifiedAt: user.emailVerifiedAt ?? null,
    groupMemberships: user.groupMemberships ?? [],
    attributes: user.attributes ?? {},
    businessRules: user.businessRules ?? {},
    quotaOverrides: user.quotaOverrides ?? {},
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function auditUser(user: UserRecord) {
  return {
    ...accountIdentity(user),
    assignedMembership: user.membership ?? 'standard',
    groupMemberships: user.groupMemberships ?? [],
    attributeKeys: Object.keys(user.attributes ?? {}),
    businessRules: user.businessRules ?? {},
    quotaOverrides: user.quotaOverrides ?? {},
  };
}

function auditUserChange(request: FastifyRequest) {
  setAuditContext(request, { resourceType: 'user', details: {} });
}
