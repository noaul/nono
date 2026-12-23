import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createBackupModuleAdapters } from '../src/services/backup-module-adapters.js';
import { createBackupCenterService } from '../src/services/backup-center.service.js';
import { MemoryRepository } from '../src/services/repository.js';

interface UserRow {
  id: number;
  username: string;
  displayName: string;
  isOwner: boolean;
}

interface SiteRow {
  id: number;
  userId: number;
  name: string;
  description: string;
  slug: string;
  backgroundImage: string | null;
  backgroundColor: string;
  fontColor: string;
  searchUrlTemplate: string;
  localSearchFirst: boolean;
  guestAccessEnabled: boolean;
  guestAccessPasswordHash: string | null;
  settings: Record<string, unknown>;
}

interface SpaceRow {
  id: number;
  userId: number;
  ordinal: number;
  slug: string;
  legacySlug: string | null;
  name: string;
  visibility: string;
  listed: boolean;
  isDefault: boolean;
  isHome: boolean;
  appearance: Record<string, unknown>;
  archivedAt: Date | null;
}

interface FolderRow {
  id: number;
  userId: number;
  spaceId: number;
  parentId: number | null;
  name: string;
  icon: string | null;
  description: string | null;
  sortOrder: number;
  passwordHash: string | null;
  passwordHint: string | null;
  visibility: string;
  isInbox: boolean;
}

interface LinkRow {
  id: number;
  folderId: number;
  name: string;
  url: string;
  icon: string | null;
  description: string | null;
  sortOrder: number;
  healthCheckEnabled: boolean;
  healthStatus: string | null;
  healthStatusCode: number | null;
  healthReason: string | null;
  healthFinalUrl: string | null;
  healthCheckedAt: Date | null;
  clickCount: number;
  lastClickedAt: Date | null;
  readLaterAt: Date | null;
  readAt: Date | null;
  tags: string[];
}

interface FolderShareRow {
  id: number;
  userId: number;
  spaceId: number;
  folderId: number;
  tokenHash: string;
  tokenEncrypted: string;
  expiresAt: Date | null;
  viewCount: number;
  lastViewedAt: Date | null;
}

interface TrashItemRow {
  id: string;
  userId: number;
  spaceId: number;
  kind: string;
  entityId: number;
  label: string;
  payload: Record<string, unknown>;
  deletedAt: Date;
}

interface ApiTokenRow {
  id: number;
  userId: number;
  spaceId: number;
  name: string;
}

interface MobileRequestRow {
  id: number;
  userId: number;
  spaceId: number;
  requestId: string;
}

interface DbState {
  nextId: number;
  users: UserRow[];
  sites: SiteRow[];
  spaces: SpaceRow[];
  folders: FolderRow[];
  links: LinkRow[];
  folderShares: FolderShareRow[];
  trashItems: TrashItemRow[];
  apiTokens: ApiTokenRow[];
  mobileRequests: MobileRequestRow[];
}

function cloneState(state: DbState): DbState {
  return {
    nextId: state.nextId,
    users: state.users.map((u) => ({ ...u })),
    sites: state.sites.map((s) => ({ ...s, settings: structuredClone(s.settings) })),
    spaces: state.spaces.map((s) => ({
      ...s,
      appearance: structuredClone(s.appearance),
      archivedAt: s.archivedAt ? new Date(s.archivedAt) : null,
    })),
    folders: state.folders.map((f) => ({ ...f })),
    links: state.links.map((l) => ({
      ...l,
      tags: [...l.tags],
      healthCheckedAt: l.healthCheckedAt ? new Date(l.healthCheckedAt) : null,
      lastClickedAt: l.lastClickedAt ? new Date(l.lastClickedAt) : null,
      readLaterAt: l.readLaterAt ? new Date(l.readLaterAt) : null,
      readAt: l.readAt ? new Date(l.readAt) : null,
    })),
    folderShares: state.folderShares.map((sh) => ({
      ...sh,
      expiresAt: sh.expiresAt ? new Date(sh.expiresAt) : null,
      lastViewedAt: sh.lastViewedAt ? new Date(sh.lastViewedAt) : null,
    })),
    trashItems: state.trashItems.map((t) => ({
      ...t,
      payload: structuredClone(t.payload),
      deletedAt: new Date(t.deletedAt),
    })),
    apiTokens: state.apiTokens.map((t) => ({ ...t })),
    mobileRequests: state.mobileRequests.map((m) => ({ ...m })),
  };
}

/**
 * In-memory relational Prisma test double enforcing the exact PostgreSQL constraints
 * and triggers from `20261223002000_bookmark_spaces/migration.sql`, including:
 * - `Site_userId_key`, `Site_slug_key`, and `Site_protect_multispace` trigger
 * - `Space_ordinal_address`, `Space_active_binding`, `Space_userId_ordinal_key`,
 *   `Space_userId_slug_key`, `Space_legacySlug_key`, `Space_one_default`, `Space_one_home`
 * - `Folder_spaceId_userId_fkey`, `Folder_parentId_userId_spaceId_fkey`, `Folder_one_inbox`
 * - `FolderShare_folderId_userId_spaceId_fkey`, `FolderShare_tokenHash_key`
 * - `ON DELETE CASCADE` on `Space` -> `ApiToken`, `MobileBookmarkRequest`, `Folder`, `FolderShare`, `TrashItem`
 * - Transactional rollback on any error
 */
function createRelationalMultiSpacePrisma(initial: DbState) {
  let committed = cloneState(initial);
  const mutationLog: string[] = [];

  function matchesStringFilter(actual: string | null | undefined, filter: unknown): boolean {
    if (filter === undefined) return true;
    if (filter === null) return actual === null;
    if (typeof filter === 'string') return actual === filter;
    if (filter && typeof filter === 'object') {
      const f = filter as { equals?: string; mode?: string; in?: string[] };
      if (f.in) return actual != null && f.in.includes(actual);
      if (f.equals !== undefined) {
        if (actual == null) return false;
        return f.mode === 'insensitive'
          ? actual.toLowerCase() === f.equals.toLowerCase()
          : actual === f.equals;
      }
    }
    return false;
  }

  function matchesNumberFilter(actual: number, filter: unknown): boolean {
    if (filter === undefined) return true;
    if (typeof filter === 'number') return actual === filter;
    if (filter && typeof filter === 'object') {
      const f = filter as { not?: number; in?: number[] };
      if (f.not !== undefined) return actual !== f.not;
      if (f.in !== undefined) return f.in.includes(actual);
    }
    return false;
  }

  function assertSpaceConstraints(db: DbState, space: SpaceRow, ignoreId?: number) {
    if (space.ordinal <= 0) throw new Error('CHECK Space ordinal > 0 failed');
    if (!['legacy', 'private', 'public'].includes(space.visibility)) throw new Error('CHECK Space visibility failed');
    if (space.archivedAt !== null && (space.isDefault || space.isHome)) {
      throw new Error('CHECK Space_active_binding failed');
    }
    if (space.slug !== String(space.ordinal) && !/^[a-z][a-z0-9_-]{0,39}$/.test(space.slug)) {
      throw new Error(`CHECK Space_ordinal_address failed for slug=${space.slug}, ordinal=${space.ordinal}`);
    }
    for (const other of db.spaces) {
      if (other.id === ignoreId) continue;
      if (other.userId === space.userId && other.ordinal === space.ordinal) {
        throw new Error('UNIQUE Space_userId_ordinal_key violated');
      }
      if (other.userId === space.userId && other.slug === space.slug) {
        throw new Error(`UNIQUE Space_userId_slug_key violated (${space.slug})`);
      }
      if (space.legacySlug && other.legacySlug === space.legacySlug) {
        throw new Error(`UNIQUE Space_legacySlug_key violated (${space.legacySlug})`);
      }
      if (space.isDefault && other.userId === space.userId && other.isDefault) {
        throw new Error('UNIQUE Space_one_default violated');
      }
      if (space.isHome && other.isHome) {
        throw new Error('UNIQUE Space_one_home violated');
      }
    }
  }

  function assertSiteConstraints(db: DbState, site: SiteRow, ignoreId?: number) {
    for (const other of db.sites) {
      if (other.id === ignoreId) continue;
      if (other.userId === site.userId) throw new Error('UNIQUE Site_userId_key violated');
      if (other.slug === site.slug) throw new Error('UNIQUE Site_slug_key violated');
    }
  }

  function makeClient(db: DbState) {
    return {
      async $queryRaw() {
        return [{ pg_advisory_xact_lock: '' }];
      },
      user: {
        async findUnique({ where }: { where: { id: number } }) {
          const found = db.users.find((u) => u.id === where.id);
          return found ? { ...found } : null;
        },
        async findFirst({ where }: { where: { id?: unknown; username?: unknown } }) {
          const found = db.users.find((u) =>
            matchesNumberFilter(u.id, where.id) && matchesStringFilter(u.username, where.username),
          );
          return found ? { ...found } : null;
        },
        async update({ where, data }: { where: { id: number }; data: Partial<UserRow> }) {
          mutationLog.push(`user.update:${where.id}`);
          const user = db.users.find((u) => u.id === where.id);
          if (!user) throw new Error('User not found');
          Object.assign(user, data);
          return { ...user };
        },
      },
      site: {
        async findMany({ where }: { where: { userId: number } }) {
          return db.sites.filter((s) => s.userId === where.userId).sort((a, b) => a.id - b.id).map((s) => ({ ...s }));
        },
        async findFirst({ where }: { where: { userId?: unknown; slug?: unknown } }) {
          const found = db.sites.find((s) =>
            matchesNumberFilter(s.userId, where.userId) && matchesStringFilter(s.slug, where.slug),
          );
          return found ? { ...found } : null;
        },
        async create({ data }: { data: Omit<SiteRow, 'id'> }) {
          mutationLog.push(`site.create:${data.userId}`);
          const row: SiteRow = { id: db.nextId++, ...data };
          assertSiteConstraints(db, row);
          db.sites.push(row);
          return { ...row };
        },
        async update({ where, data }: { where: { id: number }; data: Partial<SiteRow> }) {
          mutationLog.push(`site.update:${where.id}`);
          const site = db.sites.find((s) => s.id === where.id);
          if (!site) throw new Error('Site not found');
          const next = { ...site, ...data };
          assertSiteConstraints(db, next, site.id);
          Object.assign(site, next);
          return { ...site };
        },
        async deleteMany({ where }: { where: { userId: number } }) {
          mutationLog.push(`site.deleteMany:${where.userId}`);
          const targets = db.sites.filter((s) => s.userId === where.userId);
          for (const target of targets) {
            // Trigger Site_protect_multispace
            if (
              db.users.some((u) => u.id === target.userId) &&
              db.spaces.some((sp) => sp.userId === target.userId && sp.ordinal > 1)
            ) {
              throw new Error('The legacy site replacement format cannot restore a multi-space account');
            }
          }
          db.sites = db.sites.filter((s) => s.userId !== where.userId);
          return { count: targets.length };
        },
      },
      space: {
        async findMany({ where }: { where: { userId: number } }) {
          return db.spaces
            .filter((s) => s.userId === where.userId)
            .sort((a, b) => a.ordinal - b.ordinal || a.id - b.id)
            .map((s) => ({ ...s, appearance: structuredClone(s.appearance) }));
        },
        async findFirst({ where }: { where: { userId?: unknown; isHome?: boolean; legacySlug?: unknown } }) {
          const found = db.spaces.find((s) =>
            matchesNumberFilter(s.userId, where.userId) &&
            (where.isHome === undefined || s.isHome === where.isHome) &&
            matchesStringFilter(s.legacySlug, where.legacySlug),
          );
          return found ? { ...found } : null;
        },
        async create({ data }: { data: Omit<SpaceRow, 'id'> }) {
          mutationLog.push(`space.create:${data.userId}:${data.ordinal}`);
          const row: SpaceRow = { id: db.nextId++, ...data, appearance: structuredClone(data.appearance) };
          assertSpaceConstraints(db, row);
          db.spaces.push(row);
          return { ...row };
        },
        async update({ where, data }: { where: { id: number }; data: Partial<SpaceRow> }) {
          mutationLog.push(`space.update:${where.id}`);
          const space = db.spaces.find((s) => s.id === where.id);
          if (!space) throw new Error('Space not found');
          const next: SpaceRow = {
            ...space,
            ...data,
            appearance: data.appearance ? structuredClone(data.appearance) : space.appearance,
          };
          assertSpaceConstraints(db, next, space.id);
          Object.assign(space, next);
          return { ...space };
        },
        async deleteMany({ where }: { where: { userId: number; id?: { in: number[] } } }) {
          mutationLog.push(`space.deleteMany:${where.userId}`);
          const toDelete = new Set(
            db.spaces
              .filter((s) => s.userId === where.userId && matchesNumberFilter(s.id, where.id))
              .map((s) => s.id),
          );
          db.spaces = db.spaces.filter((s) => !toDelete.has(s.id));
          // ON DELETE CASCADE from Space
          const deletedFolders = new Set(db.folders.filter((f) => toDelete.has(f.spaceId)).map((f) => f.id));
          db.folders = db.folders.filter((f) => !toDelete.has(f.spaceId));
          db.links = db.links.filter((l) => !deletedFolders.has(l.folderId));
          db.folderShares = db.folderShares.filter((sh) => !toDelete.has(sh.spaceId));
          db.trashItems = db.trashItems.filter((t) => !toDelete.has(t.spaceId));
          db.apiTokens = db.apiTokens.filter((t) => !toDelete.has(t.spaceId));
          db.mobileRequests = db.mobileRequests.filter((m) => !toDelete.has(m.spaceId));
          return { count: toDelete.size };
        },
      },
      folder: {
        async findMany({ where }: { where: { userId: number } }) {
          return db.folders
            .filter((f) => f.userId === where.userId)
            .sort((a, b) => a.spaceId - b.spaceId || a.sortOrder - b.sortOrder || a.id - b.id)
            .map((f) => ({ ...f }));
        },
        async create({ data }: { data: Omit<FolderRow, 'id'> }) {
          mutationLog.push(`folder.create:${data.userId}:${data.spaceId}`);
          const space = db.spaces.find((s) => s.id === data.spaceId && s.userId === data.userId);
          if (!space) throw new Error('FK Folder_spaceId_userId_fkey violated');
          if (data.parentId != null) {
            const parent = db.folders.find((f) => f.id === data.parentId && f.userId === data.userId && f.spaceId === data.spaceId);
            if (!parent) throw new Error('FK Folder_parentId_userId_spaceId_fkey violated');
          }
          if (data.isInbox && db.folders.some((f) => f.spaceId === data.spaceId && f.isInbox)) {
            throw new Error('UNIQUE Folder_one_inbox violated');
          }
          if (!['inherited', 'private', 'public'].includes(data.visibility)) {
            throw new Error('CHECK Folder visibility failed');
          }
          const row: FolderRow = { id: db.nextId++, ...data };
          db.folders.push(row);
          return { ...row };
        },
        async deleteMany({ where }: { where: { userId: number } }) {
          mutationLog.push(`folder.deleteMany:${where.userId}`);
          const deletedIds = new Set(db.folders.filter((f) => f.userId === where.userId).map((f) => f.id));
          db.folders = db.folders.filter((f) => f.userId !== where.userId);
          db.links = db.links.filter((l) => !deletedIds.has(l.folderId));
          db.folderShares = db.folderShares.filter((sh) => !deletedIds.has(sh.folderId));
          return { count: deletedIds.size };
        },
      },
      link: {
        async findMany({ where }: { where: { folder: { userId: number } } }) {
          const userFolderIds = new Set(db.folders.filter((f) => f.userId === where.folder.userId).map((f) => f.id));
          return db.links
            .filter((l) => userFolderIds.has(l.folderId))
            .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)
            .map((l) => ({ ...l, tags: [...l.tags] }));
        },
        async create({ data }: { data: Omit<LinkRow, 'id'> }) {
          mutationLog.push(`link.create:${data.folderId}`);
          if (!db.folders.some((f) => f.id === data.folderId)) throw new Error('FK Link_folderId_fkey violated');
          const row: LinkRow = { id: db.nextId++, ...data, tags: [...data.tags] };
          db.links.push(row);
          return { ...row };
        },
        async deleteMany({ where }: { where: { folder: { userId: number } } }) {
          mutationLog.push(`link.deleteMany:${where.folder.userId}`);
          const userFolderIds = new Set(db.folders.filter((f) => f.userId === where.folder.userId).map((f) => f.id));
          const before = db.links.length;
          db.links = db.links.filter((l) => !userFolderIds.has(l.folderId));
          return { count: before - db.links.length };
        },
      },
      folderShare: {
        async findMany({ where }: { where: { userId: number } }) {
          return db.folderShares.filter((sh) => sh.userId === where.userId).sort((a, b) => a.id - b.id).map((sh) => ({ ...sh }));
        },
        async findFirst({ where }: { where: { userId?: unknown; tokenHash?: unknown } }) {
          const found = db.folderShares.find((sh) =>
            matchesNumberFilter(sh.userId, where.userId) && matchesStringFilter(sh.tokenHash, where.tokenHash),
          );
          return found ? { ...found } : null;
        },
        async create({ data }: { data: Omit<FolderShareRow, 'id'> }) {
          mutationLog.push(`folderShare.create:${data.userId}:${data.spaceId}`);
          const folder = db.folders.find((f) => f.id === data.folderId && f.userId === data.userId && f.spaceId === data.spaceId);
          if (!folder) throw new Error('FK FolderShare_folderId_userId_spaceId_fkey violated');
          if (db.folderShares.some((sh) => sh.tokenHash === data.tokenHash)) {
            throw new Error('UNIQUE FolderShare_tokenHash_key violated');
          }
          const row: FolderShareRow = { id: db.nextId++, ...data };
          db.folderShares.push(row);
          return { ...row };
        },
        async deleteMany({ where }: { where: { userId: number } }) {
          mutationLog.push(`folderShare.deleteMany:${where.userId}`);
          const before = db.folderShares.length;
          db.folderShares = db.folderShares.filter((sh) => sh.userId !== where.userId);
          return { count: before - db.folderShares.length };
        },
      },
      trashItem: {
        async findMany({ where }: { where: { userId: number } }) {
          return db.trashItems
            .filter((t) => t.userId === where.userId)
            .sort((a, b) => a.deletedAt.getTime() - b.deletedAt.getTime() || a.id.localeCompare(b.id))
            .map((t) => ({ ...t, payload: structuredClone(t.payload) }));
        },
        async create({ data }: { data: Omit<TrashItemRow, 'id' | 'deletedAt'> & { id?: string; deletedAt?: Date } }) {
          mutationLog.push(`trashItem.create:${data.userId}:${data.spaceId}`);
          if (!db.spaces.some((s) => s.id === data.spaceId && s.userId === data.userId)) {
            throw new Error('FK TrashItem_spaceId_userId_fkey violated');
          }
          const row: TrashItemRow = {
            id: data.id || randomUUID(),
            ...data,
            payload: structuredClone(data.payload),
            deletedAt: data.deletedAt || new Date(),
          };
          db.trashItems.push(row);
          return { ...row };
        },
        async deleteMany({ where }: { where: { userId: number } }) {
          mutationLog.push(`trashItem.deleteMany:${where.userId}`);
          const before = db.trashItems.length;
          db.trashItems = db.trashItems.filter((t) => t.userId !== where.userId);
          return { count: before - db.trashItems.length };
        },
      },
    };
  }

  const root = makeClient(committed);
  return {
    get state() {
      return committed;
    },
    mutationLog,
    prisma: {
      ...root,
      async $transaction<T>(callback: (tx: ReturnType<typeof makeClient>) => Promise<T>) {
        const draft = cloneState(committed);
        const result = await callback(makeClient(draft));
        committed = draft;
        return result;
      },
    },
  };
}

function buildMultiUserFixture(): DbState {
  return {
    nextId: 1000,
    users: [
      { id: 1, username: 'alice', displayName: 'Alice Owner', isOwner: true },
      { id: 2, username: 'bob', displayName: 'Bob Other', isOwner: false },
    ],
    sites: [
      {
        id: 10, userId: 1, name: 'Alice Home', description: 'Main nav', slug: 'Alice',
        backgroundImage: null, backgroundColor: '#000000', fontColor: '#ffffff',
        searchUrlTemplate: 'https://www.google.com/search?q={query}', localSearchFirst: true,
        guestAccessEnabled: true, guestAccessPasswordHash: null, settings: { layout: 'grid' },
      },
      {
        id: 20, userId: 2, name: 'Bob Site', description: 'Isolated', slug: 'bob',
        backgroundImage: null, backgroundColor: '#111111', fontColor: '#eeeeee',
        searchUrlTemplate: 'https://www.google.com/search?q={query}', localSearchFirst: true,
        guestAccessEnabled: false, guestAccessPasswordHash: null, settings: {},
      },
    ],
    spaces: [
      { id: 101, userId: 1, ordinal: 1, slug: '1', legacySlug: 'Alice', name: 'Personal', visibility: 'legacy', listed: true, isDefault: true, isHome: true, appearance: { theme: 'dark' }, archivedAt: null },
      { id: 102, userId: 1, ordinal: 2, slug: 'work', legacySlug: null, name: 'Work', visibility: 'private', listed: false, isDefault: false, isHome: false, appearance: { backgroundColor: '#222222' }, archivedAt: null },
      { id: 103, userId: 1, ordinal: 3, slug: 'archive', legacySlug: null, name: 'Old Archive', visibility: 'private', listed: false, isDefault: false, isHome: false, appearance: {}, archivedAt: new Date('2026-12-01T00:00:00.000Z') },
      // Bob's spaces must remain untouched throughout all Alice operations
      { id: 201, userId: 2, ordinal: 1, slug: '1', legacySlug: null, name: 'Bob Default', visibility: 'private', listed: false, isDefault: true, isHome: false, appearance: {}, archivedAt: null },
      { id: 202, userId: 2, ordinal: 2, slug: 'work', legacySlug: null, name: 'Bob Work', visibility: 'private', listed: false, isDefault: false, isHome: false, appearance: {}, archivedAt: null },
    ],
    folders: [
      // Alice space 1 (nested + inbox)
      { id: 301, userId: 1, spaceId: 101, parentId: null, name: 'Dev', icon: 'code', description: 'Dev root', sortOrder: 10, passwordHash: null, passwordHint: null, visibility: 'public', isInbox: false },
      { id: 302, userId: 1, spaceId: 101, parentId: 301, name: 'Docs', icon: 'book', description: null, sortOrder: 20, passwordHash: null, passwordHint: null, visibility: 'inherited', isInbox: false },
      { id: 303, userId: 1, spaceId: 101, parentId: null, name: '收件箱', icon: null, description: null, sortOrder: 0, passwordHash: null, passwordHint: null, visibility: 'private', isInbox: true },
      // Alice space 2 (isolated work folder + own inbox)
      { id: 304, userId: 1, spaceId: 102, parentId: null, name: 'Internal', icon: 'lock', description: 'Work only', sortOrder: 10, passwordHash: 'pwd-hash', passwordHint: 'hint', visibility: 'private', isInbox: false },
      { id: 305, userId: 1, spaceId: 102, parentId: null, name: '收件箱', icon: null, description: null, sortOrder: 0, passwordHash: null, passwordHint: null, visibility: 'private', isInbox: true },
      // Bob's folder
      { id: 401, userId: 2, spaceId: 202, parentId: null, name: 'Bob Secret', icon: null, description: null, sortOrder: 0, passwordHash: null, passwordHint: null, visibility: 'private', isInbox: false },
    ],
    links: [
      // Same URL bookmarked in BOTH space 1 and space 2 with different titles & tags
      { id: 501, folderId: 302, name: 'Shared URL (Personal)', url: 'https://docs.example/guide', icon: null, description: 'Personal note', sortOrder: 10, healthCheckEnabled: true, healthStatus: 'ok', healthStatusCode: 200, healthReason: null, healthFinalUrl: null, healthCheckedAt: new Date('2026-12-20T00:00:00.000Z'), clickCount: 5, lastClickedAt: new Date('2026-12-21T00:00:00.000Z'), readLaterAt: null, readAt: null, tags: ['personal', 'docs'] },
      { id: 502, folderId: 304, name: 'Shared URL (Work)', url: 'https://docs.example/guide', icon: null, description: 'Work note', sortOrder: 10, healthCheckEnabled: false, healthStatus: null, healthStatusCode: null, healthReason: null, healthFinalUrl: null, healthCheckedAt: null, clickCount: 1, lastClickedAt: null, readLaterAt: null, readAt: null, tags: ['work'] },
      // Bob's link
      { id: 601, folderId: 401, name: 'Bob Link', url: 'https://bob.example/private', icon: null, description: null, sortOrder: 0, healthCheckEnabled: true, healthStatus: null, healthStatusCode: null, healthReason: null, healthFinalUrl: null, healthCheckedAt: null, clickCount: 0, lastClickedAt: null, readLaterAt: null, readAt: null, tags: ['bob'] },
    ],
    folderShares: [
      { id: 701, userId: 1, spaceId: 101, folderId: 301, tokenHash: 'alice-share-hash-1', tokenEncrypted: 'alice-enc-1', expiresAt: null, viewCount: 7, lastViewedAt: new Date('2026-12-22T00:00:00.000Z') },
      { id: 702, userId: 2, spaceId: 202, folderId: 401, tokenHash: 'bob-share-hash-1', tokenEncrypted: 'bob-enc-1', expiresAt: null, viewCount: 1, lastViewedAt: null },
    ],
    trashItems: [
      { id: 'trash-alice-1', userId: 1, spaceId: 102, kind: 'bookmark', entityId: 900, label: 'Trashed Work Link', payload: { link: { id: 900, folderId: 304, name: 'Trashed Work Link', url: 'https://old-work.example' } }, deletedAt: new Date('2026-12-21T00:00:00.000Z') },
      { id: 'trash-bob-1', userId: 2, spaceId: 202, kind: 'bookmark', entityId: 901, label: 'Bob Trash', payload: { link: { id: 901, folderId: 401 } }, deletedAt: new Date('2026-12-21T00:00:00.000Z') },
    ],
    apiTokens: [
      { id: 801, userId: 1, spaceId: 101, name: 'Personal Extension' },
      { id: 802, userId: 1, spaceId: 102, name: 'Work Extension' },
      { id: 803, userId: 2, spaceId: 202, name: 'Bob Token' },
    ],
    mobileRequests: [
      { id: 901, userId: 1, spaceId: 102, requestId: 'req-work-1' },
    ],
  };
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('multi-space bookmark module backup integration', () => {
  it('round-trips multi-space export and restore losslessly while preserving space isolation, shares, trash, token bindings, and other users', async () => {
    const harness = createRelationalMultiSpacePrisma(buildMultiUserFixture());
    const adapters = createBackupModuleAdapters({
      prisma: harness.prisma as never,
      nodeskContentDir: 'unused',
      now: () => new Date('2026-12-23T04:00:00.000Z'),
    });

    const exported = await adapters.nono.export(1);
    await expect(adapters.nono.validate(exported)).resolves.toBeUndefined();

    // Mutate Alice's live state heavily AFTER taking the backup:
    // - swap default space to space 2, swap slug on space 2, delete space 3, create extra space 4
    // - modify folders, links, shares, trash, and displayName
    harness.state.users[0].displayName = 'Alice Mutated';
    harness.state.spaces.find((s) => s.id === 101)!.isDefault = false;
    harness.state.spaces.find((s) => s.id === 102)!.isDefault = true;
    harness.state.spaces.find((s) => s.id === 102)!.slug = 'renamed';
    harness.state.spaces = harness.state.spaces.filter((s) => s.id !== 103);
    harness.state.spaces.push({
      id: 104, userId: 1, ordinal: 4, slug: 'temp', legacySlug: null, name: 'Temporary',
      visibility: 'private', listed: false, isDefault: false, isHome: false, appearance: {}, archivedAt: null,
    });
    harness.state.apiTokens.push({ id: 804, userId: 1, spaceId: 104, name: 'Temp Space Token' });
    harness.state.links[0].name = 'Corrupted';
    harness.state.folderShares = harness.state.folderShares.filter((sh) => sh.userId !== 1);
    harness.state.trashItems = harness.state.trashItems.filter((t) => t.userId !== 1);

    const bobSnapshotBefore = {
      spaces: structuredClone(harness.state.spaces.filter((s) => s.userId === 2)),
      folders: structuredClone(harness.state.folders.filter((f) => f.userId === 2)),
      links: structuredClone(harness.state.links.filter((l) => l.folderId === 401)),
      shares: structuredClone(harness.state.folderShares.filter((sh) => sh.userId === 2)),
      trash: structuredClone(harness.state.trashItems.filter((t) => t.userId === 2)),
      tokens: structuredClone(harness.state.apiTokens.filter((t) => t.userId === 2)),
    };

    // Restore Alice's multi-space backup
    await expect(adapters.nono.restore(1, exported)).resolves.toBeUndefined();

    // 1. User & Site restored cleanly without deleting Site (Site_protect_multispace never tripped)
    expect(harness.state.users[0].displayName).toBe('Alice Owner');
    expect(harness.state.sites.find((s) => s.userId === 1)).toMatchObject({ id: 10, slug: 'Alice', name: 'Alice Home' });

    // 2. All 3 Alice spaces restored with exact attributes, ordinals, slugs, default/home/archived bindings, and temp space 4 removed
    const aliceSpaces = harness.state.spaces.filter((s) => s.userId === 1).sort((a, b) => a.ordinal - b.ordinal);
    expect(aliceSpaces.map((s) => ({
      ordinal: s.ordinal,
      slug: s.slug,
      legacySlug: s.legacySlug,
      name: s.name,
      visibility: s.visibility,
      listed: s.listed,
      isDefault: s.isDefault,
      isHome: s.isHome,
      appearance: s.appearance,
      archived: s.archivedAt !== null,
    }))).toEqual([
      { ordinal: 1, slug: '1', legacySlug: 'Alice', name: 'Personal', visibility: 'legacy', listed: true, isDefault: true, isHome: true, appearance: { theme: 'dark' }, archived: false },
      { ordinal: 2, slug: 'work', legacySlug: null, name: 'Work', visibility: 'private', listed: false, isDefault: false, isHome: false, appearance: { backgroundColor: '#222222' }, archived: false },
      { ordinal: 3, slug: 'archive', legacySlug: null, name: 'Old Archive', visibility: 'private', listed: false, isDefault: false, isHome: false, appearance: {}, archived: true },
    ]);

    // 3. Surviving spaces kept their exact Space IDs (101, 102), preserving ApiToken & MobileBookmarkRequest bindings,
    // while deleted temporary space 104 cascaded its temporary token cleanly.
    expect(aliceSpaces[0].id).toBe(101);
    expect(aliceSpaces[1].id).toBe(102);
    expect(harness.state.apiTokens.filter((t) => t.userId === 1).map((t) => ({ id: t.id, spaceId: t.spaceId, name: t.name }))).toEqual([
      { id: 801, spaceId: 101, name: 'Personal Extension' },
      { id: 802, spaceId: 102, name: 'Work Extension' },
    ]);
    expect(harness.state.mobileRequests).toEqual([{ id: 901, userId: 1, spaceId: 102, requestId: 'req-work-1' }]);

    // 4. Folders & nested hierarchy restored into exact spaces with visibility & inbox preserved
    const aliceFolders = harness.state.folders.filter((f) => f.userId === 1);
    const devFolder = aliceFolders.find((f) => f.spaceId === 101 && f.name === 'Dev')!;
    const docsFolder = aliceFolders.find((f) => f.spaceId === 101 && f.name === 'Docs')!;
    const personalInbox = aliceFolders.find((f) => f.spaceId === 101 && f.isInbox)!;
    const workFolder = aliceFolders.find((f) => f.spaceId === 102 && f.name === 'Internal')!;
    const workInbox = aliceFolders.find((f) => f.spaceId === 102 && f.isInbox)!;
    expect(devFolder).toMatchObject({ visibility: 'public', parentId: null, isInbox: false });
    expect(docsFolder).toMatchObject({ spaceId: 101, parentId: devFolder.id, visibility: 'inherited' });
    expect(personalInbox).toMatchObject({ spaceId: 101, visibility: 'private', isInbox: true });
    expect(workFolder).toMatchObject({ spaceId: 102, visibility: 'private', passwordHash: 'pwd-hash', passwordHint: 'hint' });
    expect(workInbox).toMatchObject({ spaceId: 102, visibility: 'private', isInbox: true });

    // 5. Same-URL bookmarks stay isolated in their respective spaces with distinct metadata & tags
    const personalLink = harness.state.links.find((l) => l.folderId === docsFolder.id)!;
    const workLink = harness.state.links.find((l) => l.folderId === workFolder.id)!;
    expect(personalLink).toMatchObject({ name: 'Shared URL (Personal)', url: 'https://docs.example/guide', tags: ['personal', 'docs'], clickCount: 5 });
    expect(workLink).toMatchObject({ name: 'Shared URL (Work)', url: 'https://docs.example/guide', tags: ['work'], healthCheckEnabled: false });

    // 6. FolderShare restored and remapped to restored folder & space
    const aliceShares = harness.state.folderShares.filter((sh) => sh.userId === 1);
    expect(aliceShares).toEqual([
      expect.objectContaining({
        spaceId: 101,
        folderId: devFolder.id,
        tokenHash: 'alice-share-hash-1',
        tokenEncrypted: 'alice-enc-1',
        viewCount: 7,
      }),
    ]);

    // 7. TrashItem restored into space 102 with payload.link.folderId remapped to the new workFolder.id
    const aliceTrash = harness.state.trashItems.filter((t) => t.userId === 1);
    expect(aliceTrash).toHaveLength(1);
    expect(aliceTrash[0]).toMatchObject({
      spaceId: 102,
      kind: 'bookmark',
      label: 'Trashed Work Link',
    });
    expect((aliceTrash[0].payload.link as Record<string, unknown>).folderId).toBe(workFolder.id);

    // 8. Bob's data is 100% untouched
    expect(harness.state.spaces.filter((s) => s.userId === 2)).toEqual(bobSnapshotBefore.spaces);
    expect(harness.state.folders.filter((f) => f.userId === 2)).toEqual(bobSnapshotBefore.folders);
    expect(harness.state.links.filter((l) => l.folderId === 401)).toEqual(bobSnapshotBefore.links);
    expect(harness.state.folderShares.filter((sh) => sh.userId === 2)).toEqual(bobSnapshotBefore.shares);
    expect(harness.state.trashItems.filter((t) => t.userId === 2)).toEqual(bobSnapshotBefore.trash);
    expect(harness.state.apiTokens.filter((t) => t.userId === 2)).toEqual(bobSnapshotBefore.tokens);
  });

  it('rejects legacy v1 backups on a multi-space account via BackupCenterService with zero data loss', async () => {
    const harness = createRelationalMultiSpacePrisma(buildMultiUserFixture());
    const nodeskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nodesk-multispace-'));
    tempDirs.push(nodeskDir);
    fs.writeFileSync(path.join(nodeskDir, 'note.md'), 'keep');

    const adapters = createBackupModuleAdapters({
      prisma: harness.prisma as never,
      nodeskContentDir: nodeskDir,
    });
    const center = createBackupCenterService({
      repo: new MemoryRepository(false),
      encryptionKey: '1'.repeat(64),
      adapters,
      request: async () => ({ statusCode: 404, headers: {}, body: Buffer.alloc(0) }),
    });

    const legacyPayload = Buffer.from(JSON.stringify({
      kind: 'nono.core-backup',
      version: 1,
      module: 'nono',
      user: { displayName: 'Legacy Overwrite Attempt' },
      sites: [{ name: 'Old Site', description: '', slug: 'Alice' }],
      folders: [{ id: 1, parentId: null, name: 'Flattened' }],
      links: [{ id: 1, folderId: 1, name: 'Flat Link', url: 'https://flat.example' }],
    }));

    const beforeState = cloneState(harness.state);

    // Direct adapter restore must issue ZERO mutations before rejecting with 409
    harness.mutationLog.length = 0;
    await expect(adapters.nono.restore(1, legacyPayload)).rejects.toMatchObject({ statusCode: 409 });
    expect(harness.mutationLog).toEqual([]);
    expect(harness.state).toEqual(beforeState);

    // Full local module restore through BackupCenterService must reject cleanly with 409
    // and leave all spaces/folders/links/tokens intact (even after BackupCenterService runs safety-snapshot rollback).
    const localArtifact = Buffer.from(JSON.stringify({
      kind: 'nono.local-module-backup',
      version: 1,
      id: '20261223T040000Z',
      createdAt: '2026-12-23T04:00:00.000Z',
      sourceCommit: 'legacy',
      module: 'nono',
      artifact: {
        module: 'nono',
        encoding: 'base64',
        contentType: 'application/json',
        extension: 'json',
        size: legacyPayload.length,
        sha256: createHash('sha256').update(legacyPayload).digest('hex'),
        body: legacyPayload.toString('base64'),
      },
    }));
    await expect(center.restoreLocalBackup(1, 'nono', localArtifact)).rejects.toMatchObject({ statusCode: 409 });
    expect(harness.state.spaces.filter((s) => s.userId === 1).map((s) => s.slug)).toEqual(['1', 'work', 'archive']);
    expect(harness.state.apiTokens.filter((t) => t.userId === 1).map((t) => ({ id: t.id, spaceId: t.spaceId }))).toEqual([
      { id: 801, spaceId: 101 },
      { id: 802, spaceId: 102 },
    ]);
    expect(harness.state.links.filter((l) => l.name.includes('Shared URL')).map((l) => l.name).sort()).toEqual([
      'Shared URL (Personal)',
      'Shared URL (Work)',
    ]);
  });

  it('allows restoring a legacy v1 backup into a single-space account without losing space binding', async () => {
    const singleSpaceState: DbState = {
      nextId: 100,
      users: [{ id: 1, username: 'solo', displayName: 'Solo', isOwner: true }],
      sites: [{
        id: 10, userId: 1, name: 'Solo', description: '', slug: 'solo',
        backgroundImage: null, backgroundColor: '#000000', fontColor: '#ffffff',
        searchUrlTemplate: 'https://www.google.com/search?q={query}', localSearchFirst: true,
        guestAccessEnabled: false, guestAccessPasswordHash: null, settings: {},
      }],
      spaces: [{
        id: 50, userId: 1, ordinal: 1, slug: '1', legacySlug: null, name: 'Solo',
        visibility: 'legacy', listed: false, isDefault: true, isHome: true, appearance: {}, archivedAt: null,
      }],
      folders: [{ id: 60, userId: 1, spaceId: 50, parentId: null, name: 'Old', icon: null, description: null, sortOrder: 0, passwordHash: null, passwordHint: null, visibility: 'inherited', isInbox: false }],
      links: [],
      folderShares: [],
      trashItems: [],
      apiTokens: [{ id: 70, userId: 1, spaceId: 50, name: 'Solo Token' }],
      mobileRequests: [],
    };
    const harness = createRelationalMultiSpacePrisma(singleSpaceState);
    const adapters = createBackupModuleAdapters({
      prisma: harness.prisma as never,
      nodeskContentDir: 'unused',
    });

    const legacyV1 = Buffer.from(JSON.stringify({
      kind: 'nono.core-backup',
      version: 1,
      module: 'nono',
      user: { displayName: 'Solo Restored' },
      sites: [{ name: 'Solo Site', description: 'Restored', slug: 'solo' }],
      folders: [
        { id: 1, parentId: null, name: 'Root' },
        { id: 2, parentId: 1, name: 'Child' },
      ],
      links: [{ id: 10, folderId: 2, name: 'Bookmark', url: 'https://solo.example', tags: ['tag1'] }],
    }));

    await expect(adapters.nono.restore(1, legacyV1)).resolves.toBeUndefined();
    expect(harness.state.users[0].displayName).toBe('Solo Restored');
    expect(harness.state.folders).toHaveLength(2);
    expect(harness.state.folders.every((f) => f.spaceId === 50)).toBe(true);
    expect(harness.state.links[0]).toMatchObject({ name: 'Bookmark', url: 'https://solo.example', tags: ['tag1'] });
    expect(harness.state.apiTokens).toEqual([{ id: 70, userId: 1, spaceId: 50, name: 'Solo Token' }]);
  });

  it('rejects cross-account homepage hijacking, legacySlug collisions, and share token collisions before mutating data', async () => {
    const harness = createRelationalMultiSpacePrisma(buildMultiUserFixture());
    const adapters = createBackupModuleAdapters({
      prisma: harness.prisma as never,
      nodeskContentDir: 'unused',
    });

    const bobStateBefore = cloneState(harness.state);

    // Non-owner Bob tries to restore a backup claiming isHome: true
    const homeHijack = Buffer.from(JSON.stringify({
      kind: 'nono.core-backup',
      version: 2,
      module: 'nono',
      sites: [],
      spaces: [
        { id: 1, ordinal: 1, slug: '1', legacySlug: null, name: 'Bob', visibility: 'private', listed: false, isDefault: true, isHome: true, appearance: {}, archivedAt: null },
      ],
      folders: [],
      links: [],
    }));
    harness.mutationLog.length = 0;
    await expect(adapters.nono.restore(2, homeHijack)).rejects.toMatchObject({ statusCode: 409 });
    expect(harness.mutationLog).toEqual([]);

    // Bob tries to steal Alice's legacySlug ("Alice")
    const legacySlugSteal = Buffer.from(JSON.stringify({
      kind: 'nono.core-backup',
      version: 2,
      module: 'nono',
      sites: [],
      spaces: [
        { id: 1, ordinal: 1, slug: '1', legacySlug: 'alice', name: 'Bob', visibility: 'private', listed: false, isDefault: true, isHome: false, appearance: {}, archivedAt: null },
      ],
      folders: [],
      links: [],
    }));
    await expect(adapters.nono.restore(2, legacySlugSteal)).rejects.toMatchObject({ statusCode: 409 });
    expect(harness.mutationLog).toEqual([]);

    // Bob tries to inject a FolderShare reusing Alice's tokenHash
    const shareTokenSteal = Buffer.from(JSON.stringify({
      kind: 'nono.core-backup',
      version: 2,
      module: 'nono',
      sites: [],
      spaces: [
        { id: 1, ordinal: 1, slug: '1', legacySlug: null, name: 'Bob', visibility: 'private', listed: false, isDefault: true, isHome: false, appearance: {}, archivedAt: null },
      ],
      folders: [{ id: 10, spaceId: 1, parentId: null, name: 'F', visibility: 'inherited', isInbox: false }],
      links: [],
      folderShares: [{ spaceId: 1, folderId: 10, tokenHash: 'alice-share-hash-1', tokenEncrypted: 'enc', expiresAt: null, viewCount: 0, lastViewedAt: null }],
    }));
    await expect(adapters.nono.restore(2, shareTokenSteal)).rejects.toMatchObject({ statusCode: 409 });
    expect(harness.mutationLog).toEqual([]);
    expect(harness.state).toEqual(bobStateBefore);
  });
});
