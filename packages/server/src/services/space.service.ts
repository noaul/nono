import type { FolderRecord, SiteRecord, UserRecord } from './repository.js';
import { computeAccess, type AccessPolicy } from './access-policy.service.js';

export type SpaceContext = { userId: number; spaceId: number };
/** ID-only bookmark callers retain the original space. Request handlers resolve the current default explicitly. */
export type SpaceScope = SpaceContext | number;
export type SpaceVisibility = 'legacy' | 'private' | 'public';

export interface SpaceRecord {
  id: number;
  userId: number;
  ordinal: number;
  slug: string;
  legacySlug?: string | null;
  name: string;
  visibility: SpaceVisibility;
  listed: boolean;
  isDefault: boolean;
  isHome: boolean;
  appearance: Partial<Omit<SiteRecord, 'id' | 'userId' | 'slug' | 'createdAt' | 'updatedAt'>>;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type SpacePatch = {
  name?: string;
  visibility?: 'private' | 'public';
  listed?: boolean;
  makeDefault?: boolean;
  makeHome?: boolean;
  archived?: boolean;
};

export function spaceContext(space: SpaceRecord): SpaceContext {
  return { userId: space.userId, spaceId: space.id };
}

export function spaceNotFound() {
  return Object.assign(new Error('Space not found'), { statusCode: 404 });
}

export function assertSpacePatch(space: SpaceRecord, patch: SpacePatch, user: UserRecord) {
  if (patch.makeHome && !user.isOwner) {
    throw Object.assign(new Error('Only the site owner can set the homepage'), { statusCode: 403 });
  }
  if (patch.archived && (space.isDefault || space.isHome || patch.makeDefault || patch.makeHome)) {
    throw Object.assign(new Error('Change the default space or homepage before archiving'), { statusCode: 409 });
  }
  if (space.archivedAt && patch.archived !== false) throw spaceNotFound();
}

export function spaceChanges(space: SpaceRecord, patch: SpacePatch) {
  const visibility = patch.visibility ?? space.visibility;
  return {
    name: patch.name ?? space.name,
    visibility,
    listed: visibility !== 'private' && (patch.listed ?? space.listed),
    isDefault: patch.makeDefault ? true : space.isDefault,
    isHome: patch.makeHome ? true : space.isHome,
    archivedAt: patch.archived === true ? new Date() : patch.archived === false ? null : space.archivedAt,
  };
}

export function assertQuota(user: UserRecord, policy: AccessPolicy, key: 'spaces' | 'folders' | 'bookmarks' | 'batch', used: number, added: number) {
  if (!added) return;
  const { limit } = computeAccess(user, policy).quotas[key];
  if (used + added > limit) {
    throw Object.assign(new Error(`Quota exceeded: ${key} (${limit})`), { statusCode: 409, code: 'QUOTA_EXCEEDED' });
  }
}

/** Only folders with a visible path to the root are eligible for a public navigation page. */
export function visibleFolders(folders: FolderRecord[], visibility: SpaceVisibility, passwordVerified = false) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const allowed = (folder: FolderRecord) => !folder.isInbox && folder.visibility !== 'private' &&
    (visibility === 'legacy' || folder.visibility === 'public' ||
      (visibility === 'public' && passwordVerified && folder.visibility === 'inherited'));
  return folders.filter((folder) => {
    const seen = new Set<number>();
    for (let current = folder; ; ) {
      if (!allowed(current) || seen.has(current.id)) return false;
      if (!current.parentId) return true;
      seen.add(current.id);
      const parent = byId.get(current.parentId);
      if (!parent) return false;
      current = parent;
    }
  });
}

export function assertOwnedIds(expected: number[], found: number[], resource: string) {
  if (new Set(expected).size !== found.length) {
    throw Object.assign(new Error(`${resource} not found`), { statusCode: 404 });
  }
}
