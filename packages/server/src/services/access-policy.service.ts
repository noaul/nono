import type { UserRecord } from './repository.js';

export const platformPermissions = ['users:read', 'users:manage', 'audit:read'] as const;
export type PlatformPermission = typeof platformPermissions[number];
export const businessPermissions = ['bookmarks:read', 'bookmarks:write', 'mcp:access'] as const;
export type BusinessPermission = typeof businessPermissions[number];
export const hardLimits = { spaces: 100, bookmarks: 100_000, folders: 10_000, batch: 10 };
export type Membership = 'standard' | 'vip';
export type Quotas = Partial<Record<keyof typeof hardLimits, number | null>>;
export type Rules = Partial<Record<BusinessPermission, 'allow' | 'deny'>>;
export type GroupMembership = { groupId: string; expiresAt?: string | null };
export type AccessPlan = { businessRules: Rules; quotaOverrides: Quotas };
export type UserGroup = AccessPlan & { id: string; name: string };
export type AttributeDefinition = { key: string; label: string; type: 'text' | 'number' | 'date' | 'boolean' | 'enum'; options?: string[] };
export type AttributeValue = string | number | boolean;
export type AccessPolicy = {
  groups: UserGroup[];
  attributes: AttributeDefinition[];
  plans: Record<Membership, AccessPlan>;
  disabledBusinessPermissions: BusinessPermission[];
};

export function defaultAccessPolicy(): AccessPolicy {
  return {
    groups: [],
    attributes: [],
    plans: {
      standard: { businessRules: { 'bookmarks:read': 'allow', 'bookmarks:write': 'allow', 'mcp:access': 'allow' }, quotaOverrides: { spaces: 3, bookmarks: 5000, folders: 1000, batch: 10 } },
      vip: { businessRules: { 'bookmarks:read': 'allow', 'bookmarks:write': 'allow', 'mcp:access': 'allow' }, quotaOverrides: { spaces: 10, bookmarks: 20000, folders: 5000, batch: 10 } },
    },
    disabledBusinessPermissions: [],
  };
}

export function effectiveMembership(user: UserRecord, now = Date.now()): Membership {
  return user.membership === 'vip' && (!user.vipExpiresAt || user.vipExpiresAt.getTime() > now) ? 'vip' : 'standard';
}

export function effectivePlatformPermissions(user: UserRecord): PlatformPermission[] {
  if (user.status === 'disabled' || user.role !== 'admin') return [];
  if (user.isOwner) return [...platformPermissions];
  return platformPermissions.filter((permission) => user.platformPermissions?.includes(permission) ||
    permission === 'users:read' && user.platformPermissions?.includes('users:manage'));
}

export function accountIdentity(user: UserRecord) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    isOwner: Boolean(user.isOwner),
    status: user.status ?? 'active',
    membership: effectiveMembership(user),
    vipExpiresAt: user.vipExpiresAt ?? null,
    platformPermissions: effectivePlatformPermissions(user),
  };
}

export function computeAccess(user: UserRecord, policy: AccessPolicy, now = Date.now()) {
  const membership = effectiveMembership(user, now);
  const plan = policy.plans[membership];
  const groups = (user.groupMemberships || []).flatMap((entry) => {
    if (entry.expiresAt && Date.parse(entry.expiresAt) <= now) return [];
    const group = policy.groups.find((candidate) => candidate.id === entry.groupId);
    return group ? [{ ...group, expiresAt: entry.expiresAt ?? null }] : [];
  });
  const permissions = Object.fromEntries(businessPermissions.map((permission) => {
    const rules = [
      { rule: user.businessRules?.[permission], source: 'personal', expiresAt: null },
      ...groups.map((group) => ({ rule: group.businessRules[permission], source: `group:${group.id}`, expiresAt: group.expiresAt })),
    ];
    const configured = rules.find(({ rule }) => rule === 'deny') || rules.find(({ rule }) => rule === 'allow');
    if (user.status === 'disabled' || policy.disabledBusinessPermissions.includes(permission)) {
      return [permission, { allowed: false, source: user.status === 'disabled' ? 'disabled' : 'site', expiresAt: null }];
    }
    const planRule = plan.businessRules[permission] ?? (permission === 'mcp:access' ? 'allow' : undefined);
    return [permission, configured
      ? { allowed: configured.rule === 'allow', source: configured.source, expiresAt: configured.expiresAt }
      : { allowed: planRule === 'allow', source: `plan:${membership}`, expiresAt: membership === 'vip' ? user.vipExpiresAt ?? null : null }];
  }));
  const quotas = Object.fromEntries((Object.keys(hardLimits) as (keyof Quotas)[]).map((key) => {
    const cap = hardLimits[key];
    const personal = user.quotaOverrides?.[key];
    const highestGroup = groups.filter((group) => group.quotaOverrides[key] !== undefined).sort((a, b) =>
      (b.quotaOverrides[key] ?? Infinity) - (a.quotaOverrides[key] ?? Infinity))[0];
    const chosen = personal !== undefined ? personal : highestGroup ? highestGroup.quotaOverrides[key] : plan.quotaOverrides[key];
    return [key, {
      limit: Math.min(chosen ?? cap, cap),
      configured: chosen === undefined ? null : chosen,
      source: personal !== undefined ? 'personal' : highestGroup ? `group:${highestGroup.id}` : `plan:${membership}`,
      expiresAt: personal !== undefined ? null : highestGroup ? highestGroup.expiresAt : membership === 'vip' ? user.vipExpiresAt ?? null : null,
    }];
  }));
  return { membership, vipExpiresAt: user.vipExpiresAt ?? null, platformPermissions: effectivePlatformPermissions(user), permissions, quotas };
}

export function assertUserManagement(actor: UserRecord | null, target: UserRecord, patch?: Partial<UserRecord>) {
  const forbidden = () => Object.assign(new Error('User management permission required'), { statusCode: 403 });
  if (!actor || !effectivePlatformPermissions(actor).includes('users:manage')) throw forbidden();
  if (actor.isOwner) return;
  if (actor.id === target.id || target.role === 'admin' || target.isOwner) throw forbidden();
  if (patch && Object.keys(patch).some((key) => !['displayName', 'email', 'status', 'attributes'].includes(key))) throw forbidden();
}

export function assertAdminSurvives(current: UserRecord, patch: Partial<UserRecord> | null, activeAdminCount: number) {
  if (current.isOwner && (!patch || patch.role === 'user' || patch.status === 'disabled' || patch.isOwner === false ||
    patch.id !== undefined && patch.id !== current.id)) {
    throw Object.assign(new Error('The site owner is protected'), { statusCode: 409 });
  }
  if (current.role === 'admin' && current.status !== 'disabled' &&
    (!patch || patch.role === 'user' || patch.status === 'disabled') && activeAdminCount <= 1) {
    throw Object.assign(new Error('The last administrator cannot be removed'), { statusCode: 409 });
  }
}
