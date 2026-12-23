import type {
  BusinessPermission,
  BusinessRules,
  PlatformPermission,
  QuotaKey,
  QuotaOverrides,
} from '@/api/types';
import type { MessageKey } from '@/locales';

export const PLATFORM_PERMISSION_ITEMS: ReadonlyArray<{ key: PlatformPermission; labelKey: MessageKey }> = [
  { key: 'users:read', labelKey: 'platform.permUsersRead' },
  { key: 'users:manage', labelKey: 'platform.permUsersManage' },
  { key: 'audit:read', labelKey: 'platform.permAuditRead' },
];

export const BUSINESS_PERMISSION_ITEMS: ReadonlyArray<{ key: BusinessPermission; labelKey: MessageKey }> = [
  { key: 'bookmarks:read', labelKey: 'platform.bizBookmarksRead' },
  { key: 'bookmarks:write', labelKey: 'platform.bizBookmarksWrite' },
  { key: 'mcp:access', labelKey: 'platform.bizMcpAccess' },
];

export const QUOTA_ITEMS: ReadonlyArray<{ key: QuotaKey; labelKey: MessageKey }> = [
  { key: 'spaces', labelKey: 'platform.quotaSpaces' },
  { key: 'bookmarks', labelKey: 'platform.quotaBookmarks' },
  { key: 'folders', labelKey: 'platform.quotaFolders' },
  { key: 'batch', labelKey: 'platform.quotaBatch' },
];

export type RuleDraft = '' | 'allow' | 'deny';
export type QuotaMode = 'inherit' | 'custom' | 'unlimited';
export type QuotaDraftEntry = { mode: QuotaMode; value: number };

export function toRuleDrafts(rules: BusinessRules | undefined): Record<BusinessPermission, RuleDraft> {
  return {
    'bookmarks:read': rules?.['bookmarks:read'] ?? '',
    'bookmarks:write': rules?.['bookmarks:write'] ?? '',
    'mcp:access': rules?.['mcp:access'] ?? '',
  };
}

export function fromRuleDrafts(drafts: Record<BusinessPermission, RuleDraft>): BusinessRules {
  const result: BusinessRules = {};
  for (const { key } of BUSINESS_PERMISSION_ITEMS) {
    const value = drafts[key];
    if (value === 'allow' || value === 'deny') result[key] = value;
  }
  return result;
}

export function toQuotaDrafts(overrides: QuotaOverrides | undefined): Record<QuotaKey, QuotaDraftEntry> {
  const build = (key: QuotaKey): QuotaDraftEntry => {
    const value = overrides?.[key];
    if (value === undefined) return { mode: 'inherit', value: 0 };
    if (value === null) return { mode: 'unlimited', value: 0 };
    return { mode: 'custom', value };
  };
  return {
    spaces: build('spaces'),
    bookmarks: build('bookmarks'),
    folders: build('folders'),
    batch: build('batch'),
  };
}

export function fromQuotaDrafts(drafts: Record<QuotaKey, QuotaDraftEntry>): QuotaOverrides {
  const result: QuotaOverrides = {};
  for (const { key } of QUOTA_ITEMS) {
    const entry = drafts[key];
    if (entry.mode === 'unlimited') result[key] = null;
    else if (entry.mode === 'custom') {
      const numeric = Number.isFinite(entry.value) ? Math.max(0, Math.min(100_000, Math.round(entry.value))) : 0;
      result[key] = numeric;
    }
  }
  return result;
}

export function toDateTimeLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromDateTimeLocalInput(local: string): string | null {
  const trimmed = local.trim();
  if (!trimmed) return null;
  const date = new Date(trimmed);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function isValidPolicyKey(value: string) {
  const trimmed = value.trim();
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(trimmed) && !['constructor', 'prototype'].includes(trimmed);
}
