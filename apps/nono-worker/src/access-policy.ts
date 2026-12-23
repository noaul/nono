/**
 * Access policy, RBAC, quota calculation, and reserved-address validation
 * aligned with `packages/server/src/services/access-policy.service.ts`.
 */

export const platformPermissions = ['users:read', 'users:manage', 'audit:read'] as const;
export type PlatformPermission = (typeof platformPermissions)[number];
export const businessPermissions = ['bookmarks:read', 'bookmarks:write', 'mcp:access'] as const;
export type BusinessPermission = (typeof businessPermissions)[number];
export const hardLimits = { spaces: 100, bookmarks: 100_000, folders: 10_000, batch: 10 } as const;

export type Membership = 'standard' | 'vip';
export type QuotaKey = keyof typeof hardLimits;
export type Quotas = Partial<Record<QuotaKey, number | null>>;
export type Rules = Partial<Record<BusinessPermission, 'allow' | 'deny'>>;
export type GroupMembership = { groupId: string; expiresAt?: string | null };
export type AccessPlan = { businessRules: Rules; quotaOverrides: Quotas };
export type UserGroup = AccessPlan & { id: string; name: string };

export interface AccessPolicy {
  groups: UserGroup[];
  plans: Record<Membership, AccessPlan>;
  disabledBusinessPermissions: BusinessPermission[];
}

export interface PolicyUser {
  id: number;
  username: string;
  email: string;
  displayName: string;
  role: 'user' | 'admin';
  isOwner: boolean;
  status: 'active' | 'disabled';
  membership: Membership;
  vipExpiresAt: string | null;
  platformPermissions: PlatformPermission[];
  groupMemberships: GroupMembership[];
  businessRules: Rules;
  quotaOverrides: Quotas;
}

export const RESERVED_SLUGS = new Set([
  'admin',
  'dashboard',
  'api',
  'register',
  'login',
  'logout',
  'setup',
  'privacy',
  's',
  'mobile',
  'mcp',
  'oauth',
  'nodesk',
  'nostar',
  'nomoney',
  'yumi',
  'clipper',
  'health',
  'readyz',
  'assets',
  'static',
  'favicon.ico',
  'robots.txt',
  '.well-known',
]);

export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9_-]{1,39}$/;
export const CUSTOM_SPACE_SLUG_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/;

export function validateUsername(raw: string): string | null {
  const normalized = raw.trim().toLowerCase();
  if (!USERNAME_PATTERN.test(normalized) || RESERVED_SLUGS.has(normalized)) return null;
  return normalized;
}

export function defaultAccessPolicy(): AccessPolicy {
  return {
    groups: [],
    plans: {
      standard: {
        businessRules: { 'bookmarks:read': 'allow', 'bookmarks:write': 'allow', 'mcp:access': 'allow' },
        quotaOverrides: { spaces: 3, bookmarks: 5000, folders: 1000, batch: 10 },
      },
      vip: {
        businessRules: { 'bookmarks:read': 'allow', 'bookmarks:write': 'allow', 'mcp:access': 'allow' },
        quotaOverrides: { spaces: 10, bookmarks: 20000, folders: 5000, batch: 10 },
      },
    },
    disabledBusinessPermissions: [],
  };
}

export function effectiveMembership(user: PolicyUser, now = Date.now()): Membership {
  return user.membership === 'vip' && (!user.vipExpiresAt || Date.parse(user.vipExpiresAt) > now)
    ? 'vip'
    : 'standard';
}

export function effectivePlatformPermissions(user: PolicyUser): PlatformPermission[] {
  if (user.status === 'disabled' || user.role !== 'admin') return [];
  if (user.isOwner) return [...platformPermissions];
  return platformPermissions.filter(
    (permission) =>
      user.platformPermissions.includes(permission) ||
      (permission === 'users:read' && user.platformPermissions.includes('users:manage')),
  );
}

export function computeAccess(user: PolicyUser, policy: AccessPolicy, now = Date.now()) {
  const membership = effectiveMembership(user, now);
  const plan = policy.plans[membership];
  const activeGroups = user.groupMemberships.flatMap((entry) => {
    if (entry.expiresAt && Date.parse(entry.expiresAt) <= now) return [];
    const group = policy.groups.find((candidate) => candidate.id === entry.groupId);
    return group ? [{ ...group, expiresAt: entry.expiresAt ?? null }] : [];
  });

  const permissions = Object.fromEntries(
    businessPermissions.map((permission) => {
      if (user.status === 'disabled' || policy.disabledBusinessPermissions.includes(permission)) {
        return [permission, { allowed: false, source: user.status === 'disabled' ? 'disabled' : 'site' }];
      }
      const rules = [
        { rule: user.businessRules[permission], source: 'personal' },
        ...activeGroups.map((group) => ({ rule: group.businessRules[permission], source: `group:${group.id}` })),
      ];
      // Explicit deny always overrides allow.
      const configured = rules.find(({ rule }) => rule === 'deny') || rules.find(({ rule }) => rule === 'allow');
      if (configured) {
        return [permission, { allowed: configured.rule === 'allow', source: configured.source }];
      }
      const planRule = plan.businessRules[permission];
      return [permission, { allowed: planRule === 'allow', source: `plan:${membership}` }];
    }),
  ) as Record<BusinessPermission, { allowed: boolean; source: string }>;

  const quotas = Object.fromEntries(
    (Object.keys(hardLimits) as QuotaKey[]).map((key) => {
      const cap = hardLimits[key];
      const personal = user.quotaOverrides[key];
      const highestGroup = activeGroups
        .filter((group) => group.quotaOverrides[key] !== undefined)
        .sort((a, b) => (b.quotaOverrides[key] ?? Infinity) - (a.quotaOverrides[key] ?? Infinity))[0];
      const chosen =
        personal !== undefined
          ? personal
          : highestGroup
            ? highestGroup.quotaOverrides[key]
            : plan.quotaOverrides[key];
      return [
        key,
        {
          limit: Math.min(chosen ?? cap, cap),
          source: personal !== undefined ? 'personal' : highestGroup ? `group:${highestGroup.id}` : `plan:${membership}`,
        },
      ];
    }),
  ) as Record<QuotaKey, { limit: number; source: string }>;

  return {
    membership,
    platformPermissions: effectivePlatformPermissions(user),
    permissions,
    quotas,
  };
}

export function assertUserManagement(
  actor: PolicyUser,
  target: PolicyUser,
  patchKeys: string[],
): string | null {
  if (!effectivePlatformPermissions(actor).includes('users:manage')) {
    return 'User management permission required';
  }
  if (actor.isOwner) return null;
  if (actor.id === target.id || target.role === 'admin' || target.isOwner) {
    return 'Delegated administrators cannot modify themselves, peer admins, or the owner';
  }
  const allowedKeys = new Set(['displayName', 'status']);
  if (patchKeys.some((key) => !allowedKeys.has(key))) {
    return 'Delegated administrators cannot change roles, memberships, groups, or quotas';
  }
  return null;
}

export function assertAdminSurvives(
  target: PolicyUser,
  nextRole: 'user' | 'admin',
  nextStatus: 'active' | 'disabled',
  activeAdminCount: number,
): string | null {
  if (target.isOwner && (nextRole !== 'admin' || nextStatus !== 'active')) {
    return 'The site owner is protected';
  }
  if (target.role === 'admin' && target.status === 'active' && (nextRole !== 'admin' || nextStatus !== 'active') && activeAdminCount <= 1) {
    return 'The last administrator cannot be removed';
  }
  return null;
}
