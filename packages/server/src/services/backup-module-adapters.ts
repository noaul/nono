import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { removeBackupDirectory, replaceBackupDirectoryContents, runBackupCommand, type BackupCommandRunner } from './backup.service.js';
import type { BackupModule, BackupModuleAdapter } from './backup-center.service.js';
import { normalizeTags } from './repository.js';

const NONO_KIND = 'nono.core-backup';
const NONO_LEGACY_VERSION = 1;
const NONO_MULTISPACE_VERSION = 2;
const MAX_NODESK_ARCHIVE_ENTRIES = 10_000;
const MAX_NODESK_EXPANDED_BYTES = 512 * 1024 * 1024;
const SPACE_VISIBILITIES = new Set(['legacy', 'private', 'public']);
const FOLDER_VISIBILITIES = new Set(['inherited', 'private', 'public']);
const SPACE_CUSTOM_SLUG_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/;

interface ParsedSite {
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

interface ParsedSpace {
  id: number;
  ordinal: number;
  slug: string;
  legacySlug: string | null;
  name: string;
  visibility: 'legacy' | 'private' | 'public';
  listed: boolean;
  isDefault: boolean;
  isHome: boolean;
  appearance: Record<string, unknown>;
  archivedAt: Date | null;
}

interface ParsedFolder {
  id: number;
  spaceId: number | null;
  parentId: number | null;
  name: string;
  icon: string | null;
  description: string | null;
  sortOrder: number;
  passwordHash: string | null;
  passwordHint: string | null;
  visibility: 'inherited' | 'private' | 'public';
  isInbox: boolean;
}

interface ParsedLink {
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

interface ParsedFolderShare {
  spaceId: number;
  folderId: number;
  tokenHash: string;
  tokenEncrypted: string;
  expiresAt: Date | null;
  viewCount: number;
  lastViewedAt: Date | null;
}

interface ParsedTrashItem {
  spaceId: number;
  kind: string;
  entityId: number;
  label: string;
  payload: Record<string, unknown>;
  deletedAt: Date | null;
}

interface ParsedNonoBackup {
  version: typeof NONO_LEGACY_VERSION | typeof NONO_MULTISPACE_VERSION;
  user?: { displayName?: string };
  sites: ParsedSite[];
  spaces: ParsedSpace[] | null;
  folders: ParsedFolder[];
  links: ParsedLink[];
  folderShares: ParsedFolderShare[];
  trashItems: ParsedTrashItem[];
}

export function createBackupModuleAdapters(options: {
  prisma: PrismaClient;
  nodeskContentDir: string;
  run?: BackupCommandRunner;
  now?: () => Date;
}): Record<BackupModule, BackupModuleAdapter> {
  const run = options.run || runBackupCommand;
  const now = options.now || (() => new Date());
  return {
    nono: createNonoAdapter(options.prisma, now),
    nodesk: createNoDeskAdapter(options.nodeskContentDir, run),
  };
}

function createNonoAdapter(prisma: PrismaClient, now: () => Date): BackupModuleAdapter {
  async function readExportSnapshot(client: PrismaClient | Prisma.TransactionClient, userId: number) {
    const [user, sites, spaces, folders, links, folderShares, trashItems] = await Promise.all([
      client.user.findUnique({ where: { id: userId }, select: { displayName: true } }),
      client.site.findMany({ where: { userId }, orderBy: { id: 'asc' } }),
      client.space.findMany({ where: { userId }, orderBy: [{ ordinal: 'asc' }, { id: 'asc' }] }),
      client.folder.findMany({ where: { userId }, orderBy: [{ spaceId: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }] }),
      client.link.findMany({ where: { folder: { userId } }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }),
      client.folderShare.findMany({ where: { userId }, orderBy: { id: 'asc' } }),
      client.trashItem.findMany({ where: { userId }, orderBy: [{ deletedAt: 'asc' }, { id: 'asc' }] }),
    ]);
    if (!user) throw httpError(404, 'NoNo user not found');
    if (!spaces.length) throw httpError(409, 'NoNo user has no bookmark spaces to export');
    return {
      kind: NONO_KIND,
      version: NONO_MULTISPACE_VERSION,
      module: 'nono',
      exportedAt: now().toISOString(),
      user,
      sites: sites.map(stripRecordMetadata),
      spaces: spaces.map(stripRecordMetadata),
      folders: folders.map(stripRecordMetadata),
      links: links.map(stripRecordMetadata),
      folderShares: folderShares.map(stripRecordMetadata),
      trashItems: trashItems.map(stripRecordMetadata),
    };
  }

  return {
    module: 'nono',
    extension: 'json',
    contentType: 'application/json',
    async export(userId) {
      const snapshot = typeof prisma.$transaction === 'function'
        ? await prisma.$transaction((tx) => readExportSnapshot(tx, userId), { isolationLevel: 'RepeatableRead' })
        : await readExportSnapshot(prisma, userId);
      return jsonBuffer(snapshot);
    },
    async validate(body) {
      parseNonoBackup(body);
    },
    async restore(userId, body) {
      const backup = parseNonoBackup(body);
      await prisma.$transaction(async (transaction) => {
        if (typeof transaction.$queryRaw === 'function') {
          // Serialize with Space/Folder mutations in PrismaRepository.
          await transaction.$queryRaw`SELECT pg_advisory_xact_lock(1313820240, ${userId}::int)::text`;
        }

        const targetUser = await transaction.user.findUnique({
          where: { id: userId },
          select: { id: true, isOwner: true, username: true },
        });
        if (!targetUser) throw httpError(404, 'NoNo user not found');

        const existingSpaces = await transaction.space.findMany({
          where: { userId },
          orderBy: [{ ordinal: 'asc' }, { id: 'asc' }],
        });

        // Fail closed BEFORE any destructive operation when restoring a legacy v1 snapshot.
        if (backup.version === NONO_LEGACY_VERSION || backup.spaces === null) {
          const hasMultiSpace = existingSpaces.length > 1 || existingSpaces.some((space) => space.ordinal > 1);
          if (hasMultiSpace) {
            throw httpError(
              409,
              'Legacy NoNo backups without space information cannot be restored into a multi-space account',
            );
          }
          const singleSpace = existingSpaces[0];
          if (!singleSpace || singleSpace.ordinal !== 1 || !singleSpace.isDefault || singleSpace.archivedAt !== null) {
            throw httpError(
              409,
              'Target account does not have a single active default space for legacy backup restore',
            );
          }
          await assertSiteConflictsClear(transaction, userId, backup.sites);
          await restoreLegacySingleSpace(transaction, userId, singleSpace.id, backup);
          return;
        }

        // Pre-flight global ownership and uniqueness checks BEFORE any mutation.
        await assertMultiSpaceConflictsClear(transaction, targetUser, backup);

        const existingByOrdinal = new Map(existingSpaces.map((space) => [space.ordinal, space]));
        const backupOrdinals = new Set(backup.spaces.map((space) => space.ordinal));
        const survivingSpaces = existingSpaces.filter((space) => backupOrdinals.has(space.ordinal));
        const removedSpaceIds = existingSpaces
          .filter((space) => !backupOrdinals.has(space.ordinal))
          .map((space) => space.id);

        // Clear user-scoped bookmark records in safe foreign-key order (never touching other users).
        await transaction.folderShare.deleteMany({ where: { userId } });
        await transaction.trashItem.deleteMany({ where: { userId } });
        await transaction.link.deleteMany({ where: { folder: { userId } } });
        await transaction.folder.deleteMany({ where: { userId } });
        if (removedSpaceIds.length) {
          await transaction.space.deleteMany({ where: { userId, id: { in: removedSpaceIds } } });
        }

        if (backup.user && typeof backup.user.displayName === 'string') {
          await transaction.user.update({ where: { id: userId }, data: { displayName: backup.user.displayName } });
        }

        // Reconcile Site in place to avoid triggering Site_protect_multispace on DELETE.
        await reconcileSite(transaction, userId, backup.sites, backup.spaces.some((space) => space.ordinal > 1));

        // Phase 1: free unique-constrained transient fields on surviving spaces before applying target values.
        // Using slug = String(ordinal) always satisfies Space_ordinal_address and never collides across ordinals.
        for (const existing of survivingSpaces) {
          await transaction.space.update({
            where: { id: existing.id },
            data: {
              slug: String(existing.ordinal),
              legacySlug: null,
              isDefault: false,
              isHome: false,
            },
          });
        }

        // Phase 2: apply exact space attributes while keeping surviving Space.id values stable
        // (preserves ApiToken & MobileBookmarkRequest bindings to surviving spaces).
        const spaceIds = new Map<number, number>();
        for (const space of [...backup.spaces].sort((left, right) => left.ordinal - right.ordinal)) {
          const data = {
            ordinal: space.ordinal,
            slug: space.slug,
            legacySlug: space.legacySlug,
            name: space.name,
            visibility: space.visibility,
            listed: space.visibility !== 'private' && space.listed,
            isDefault: space.isDefault,
            isHome: space.isHome,
            appearance: space.appearance as Prisma.InputJsonValue,
            archivedAt: space.archivedAt,
          };
          const existing = existingByOrdinal.get(space.ordinal);
          if (existing) {
            const updated = await transaction.space.update({ where: { id: existing.id }, data });
            spaceIds.set(space.id, updated.id);
          } else {
            const created = await transaction.space.create({ data: { userId, ...data } });
            spaceIds.set(space.id, created.id);
          }
        }

        const folderIds = await recreateFolders(transaction, userId, backup.folders, (folder) => {
          const mappedSpaceId = folder.spaceId == null ? undefined : spaceIds.get(folder.spaceId);
          if (mappedSpaceId === undefined) throw httpError(400, 'NoNo folder references an unknown space');
          return mappedSpaceId;
        });

        await recreateLinks(transaction, backup.links, folderIds);

        for (const share of backup.folderShares) {
          const mappedSpaceId = spaceIds.get(share.spaceId);
          const mappedFolderId = folderIds.get(share.folderId);
          if (mappedSpaceId === undefined || mappedFolderId === undefined) {
            throw httpError(400, 'NoNo folder share references an unknown space or folder');
          }
          await transaction.folderShare.create({
            data: {
              userId,
              spaceId: mappedSpaceId,
              folderId: mappedFolderId,
              tokenHash: share.tokenHash,
              tokenEncrypted: share.tokenEncrypted,
              expiresAt: share.expiresAt,
              viewCount: share.viewCount,
              lastViewedAt: share.lastViewedAt,
            },
          });
        }

        for (const item of backup.trashItems) {
          const mappedSpaceId = spaceIds.get(item.spaceId);
          if (mappedSpaceId === undefined) {
            throw httpError(400, 'NoNo trash item references an unknown space');
          }
          await transaction.trashItem.create({
            data: {
              userId,
              spaceId: mappedSpaceId,
              kind: item.kind,
              entityId: item.entityId,
              label: item.label,
              payload: remapTrashPayload(item.kind, item.payload, userId, mappedSpaceId, folderIds) as Prisma.InputJsonValue,
              ...(item.deletedAt ? { deletedAt: item.deletedAt } : {}),
            },
          });
        }
      });
    },
  };
}

async function assertSiteConflictsClear(
  transaction: Prisma.TransactionClient,
  userId: number,
  sites: ParsedSite[],
) {
  if (!sites.length) return;
  const slug = sites[0].slug;
  if (!slug) return;
  const slugFilter = { equals: slug, mode: 'insensitive' as const };
  const [conflictingUser, conflictingSite, conflictingLegacy] = await Promise.all([
    transaction.user.findFirst({ where: { id: { not: userId }, username: slugFilter }, select: { id: true } }),
    transaction.site.findFirst({ where: { userId: { not: userId }, slug: slugFilter }, select: { id: true } }),
    transaction.space.findFirst({ where: { userId: { not: userId }, legacySlug: slugFilter }, select: { id: true } }),
  ]);
  if (conflictingUser || conflictingSite || conflictingLegacy) {
    throw httpError(409, 'Site address conflicts with another account');
  }
}

async function assertMultiSpaceConflictsClear(
  transaction: Prisma.TransactionClient,
  targetUser: { id: number; isOwner: boolean; username: string },
  backup: ParsedNonoBackup,
) {
  const userId = targetUser.id;
  await assertSiteConflictsClear(transaction, userId, backup.sites);

  const spaces = backup.spaces || [];
  if (spaces.some((space) => space.isHome)) {
    if (!targetUser.isOwner) {
      throw httpError(409, 'Only the site owner can restore a homepage space');
    }
    const otherHome = await transaction.space.findFirst({
      where: { isHome: true, userId: { not: userId } },
      select: { id: true },
    });
    if (otherHome) {
      throw httpError(409, 'Another account already owns the site homepage');
    }
  }

  for (const space of spaces) {
    if (!space.legacySlug) continue;
    const slugFilter = { equals: space.legacySlug, mode: 'insensitive' as const };
    const [conflictingUser, conflictingSite, conflictingLegacy] = await Promise.all([
      transaction.user.findFirst({ where: { id: { not: userId }, username: slugFilter }, select: { id: true } }),
      transaction.site.findFirst({ where: { userId: { not: userId }, slug: slugFilter }, select: { id: true } }),
      transaction.space.findFirst({ where: { userId: { not: userId }, legacySlug: slugFilter }, select: { id: true } }),
    ]);
    if (conflictingUser || conflictingSite || conflictingLegacy) {
      throw httpError(409, 'Space legacy address conflicts with another account');
    }
  }

  if (backup.folderShares.length) {
    const tokenHashes = backup.folderShares.map((share) => share.tokenHash);
    const conflictingShare = await transaction.folderShare.findFirst({
      where: { userId: { not: userId }, tokenHash: { in: tokenHashes } },
      select: { id: true },
    });
    if (conflictingShare) {
      throw httpError(409, 'Folder share token conflicts with another account');
    }
  }
}

async function reconcileSite(
  transaction: Prisma.TransactionClient,
  userId: number,
  sites: ParsedSite[],
  isMultiSpace: boolean,
) {
  const existingSite = await transaction.site.findFirst({ where: { userId } });
  if (sites.length === 1) {
    const site = sites[0];
    const data = {
      name: site.name,
      description: site.description,
      slug: site.slug,
      backgroundImage: site.backgroundImage,
      backgroundColor: site.backgroundColor,
      fontColor: site.fontColor,
      searchUrlTemplate: site.searchUrlTemplate,
      localSearchFirst: site.localSearchFirst,
      guestAccessEnabled: site.guestAccessEnabled,
      guestAccessPasswordHash: site.guestAccessPasswordHash,
      settings: site.settings as Prisma.InputJsonValue,
    };
    if (existingSite) {
      await transaction.site.update({ where: { id: existingSite.id }, data });
    } else {
      await transaction.site.create({ data: { userId, ...data } });
    }
    return;
  }
  if (existingSite && !isMultiSpace) {
    await transaction.site.deleteMany({ where: { userId } });
  }
}

async function restoreLegacySingleSpace(
  transaction: Prisma.TransactionClient,
  userId: number,
  spaceId: number,
  backup: ParsedNonoBackup,
) {
  await transaction.folderShare.deleteMany({ where: { userId } });
  await transaction.trashItem.deleteMany({ where: { userId } });
  await transaction.link.deleteMany({ where: { folder: { userId } } });
  await transaction.folder.deleteMany({ where: { userId } });

  if (backup.user && typeof backup.user.displayName === 'string') {
    await transaction.user.update({ where: { id: userId }, data: { displayName: backup.user.displayName } });
  }
  await reconcileSite(transaction, userId, backup.sites, false);
  const folderIds = await recreateFolders(transaction, userId, backup.folders, () => spaceId);
  await recreateLinks(transaction, backup.links, folderIds);
}

async function recreateFolders(
  transaction: Prisma.TransactionClient,
  userId: number,
  folders: ParsedFolder[],
  resolveSpaceId: (folder: ParsedFolder) => number,
) {
  const folderIds = new Map<number, number>();
  let pending = [...folders];
  while (pending.length) {
    const ready = pending.filter((folder) => folder.parentId == null || folderIds.has(folder.parentId));
    if (!ready.length) throw httpError(400, 'NoNo folder hierarchy is invalid');
    for (const folder of ready) {
      const created = await transaction.folder.create({
        data: {
          userId,
          spaceId: resolveSpaceId(folder),
          parentId: folder.parentId == null ? null : folderIds.get(folder.parentId)!,
          name: folder.name,
          icon: folder.icon,
          description: folder.description,
          sortOrder: folder.sortOrder,
          passwordHash: folder.passwordHash,
          passwordHint: folder.passwordHint,
          visibility: folder.visibility,
          isInbox: folder.isInbox,
        },
      });
      folderIds.set(folder.id, created.id);
    }
    const readyIds = new Set(ready.map((folder) => folder.id));
    pending = pending.filter((folder) => !readyIds.has(folder.id));
  }
  return folderIds;
}

async function recreateLinks(
  transaction: Prisma.TransactionClient,
  links: ParsedLink[],
  folderIds: Map<number, number>,
) {
  for (const link of links) {
    const folderId = folderIds.get(link.folderId);
    if (!folderId) throw httpError(400, 'NoNo link references an unknown folder');
    await transaction.link.create({
      data: {
        folderId,
        name: link.name,
        url: link.url,
        icon: link.icon,
        description: link.description,
        sortOrder: link.sortOrder,
        healthCheckEnabled: link.healthCheckEnabled,
        healthStatus: link.healthStatus,
        healthStatusCode: link.healthStatusCode,
        healthReason: link.healthReason,
        healthFinalUrl: link.healthFinalUrl,
        healthCheckedAt: link.healthCheckedAt,
        clickCount: link.clickCount,
        lastClickedAt: link.lastClickedAt,
        readLaterAt: link.readLaterAt,
        readAt: link.readAt,
        tags: link.tags,
      },
    });
  }
}

function remapTrashPayload(
  kind: string,
  payload: Record<string, unknown>,
  userId: number,
  spaceId: number,
  folderIds: Map<number, number>,
) {
  const cloned = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
  if (kind === 'bookmark' && cloned.link && typeof cloned.link === 'object' && !Array.isArray(cloned.link)) {
    const link = cloned.link as Record<string, unknown>;
    const oldFolderId = Number(link.folderId);
    if (Number.isSafeInteger(oldFolderId) && folderIds.has(oldFolderId)) {
      link.folderId = folderIds.get(oldFolderId);
    }
  }
  if (Array.isArray(cloned.folders)) {
    const trashedIds = new Set(
      cloned.folders
        .map((item) => Number(record(item).id))
        .filter((id) => Number.isSafeInteger(id)),
    );
    cloned.folders = cloned.folders.map((raw) => {
      const folder: Record<string, unknown> = { ...record(raw), userId, spaceId };
      if (folder.parentId != null) {
        const oldParentId = Number(folder.parentId);
        if (Number.isSafeInteger(oldParentId) && !trashedIds.has(oldParentId) && folderIds.has(oldParentId)) {
          folder.parentId = folderIds.get(oldParentId);
        }
      }
      return folder;
    });
  }
  return cloned;
}

function createNoDeskAdapter(contentDir: string, run: BackupCommandRunner): BackupModuleAdapter {
  async function withArchive<T>(body: Buffer | null, action: (archivePath: string, workspace: string) => Promise<T>) {
    const workspace = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'nono-nodesk-backup-'));
    const archivePath = path.join(workspace, 'nodesk.tar.gz');
    try {
      if (body) await fs.promises.writeFile(archivePath, body);
      return await action(archivePath, workspace);
    } finally {
      await removeBackupDirectory(workspace);
    }
  }

  async function validateArchive(archivePath: string) {
    const listing = await run('tar', ['-tzf', archivePath]);
    const entries = listing.stdout.split(/\r?\n/).filter(Boolean);
    if (entries.length > MAX_NODESK_ARCHIVE_ENTRIES) {
      throw httpError(409, 'NoDesk backup contains too many entries');
    }
    for (const rawEntry of entries) {
      if (rawEntry === '.' || rawEntry === './') continue;
      const entry = rawEntry.replace(/^\.\//, '');
      if (!entry || path.posix.isAbsolute(entry) || /^[a-z]:/i.test(entry) || entry.split('/').includes('..')) {
        throw httpError(409, 'NoDesk backup contains an unsafe path');
      }
    }

    const verbose = await run('tar', ['-tvzf', archivePath]);
    let expandedBytes = 0;
    for (const line of verbose.stdout.split(/\r?\n/).filter(Boolean)) {
      const type = line.trimStart().charAt(0);
      if (type !== '-' && type !== 'd') {
        throw httpError(409, 'NoDesk backup contains an unsupported entry type');
      }
      if (type === '-') expandedBytes += archiveEntrySize(line);
      if (expandedBytes > MAX_NODESK_EXPANDED_BYTES) {
        throw httpError(409, 'NoDesk backup expanded size exceeds the limit');
      }
    }
  }

  return {
    module: 'nodesk',
    extension: 'tar.gz',
    contentType: 'application/gzip',
    async export() {
      if (!fs.existsSync(contentDir)) throw httpError(503, 'NoDesk content directory is unavailable');
      return withArchive(null, async (archivePath) => {
        await run('tar', ['-czf', archivePath, '-C', contentDir, '.']);
        await validateArchive(archivePath);
        return fs.promises.readFile(archivePath);
      });
    },
    async validate(body) {
      if (!body.length) throw httpError(400, 'NoDesk backup is empty');
      await withArchive(body, async (archivePath) => validateArchive(archivePath));
    },
    async restore(_userId, body) {
      await withArchive(body, async (archivePath, workspace) => {
        await validateArchive(archivePath);
        const extracted = path.join(workspace, 'content');
        await fs.promises.mkdir(extracted, { recursive: true });
        await run('tar', ['-xzf', archivePath, '-C', extracted]);
        await replaceBackupDirectoryContents(extracted, contentDir);
      });
    },
  };
}

function archiveEntrySize(line: string) {
  const gnu = line.match(/^\S+\s+\S+\s+(\d+)\s+/);
  if (gnu) return Number(gnu[1]);
  const bsd = line.match(/^\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s+/);
  if (bsd) return Number(bsd[1]);
  throw httpError(409, 'NoDesk backup metadata is invalid');
}

function parseNonoBackup(body: Buffer): ParsedNonoBackup {
  const value = parseJsonDocument(body, 'NoNo backup');
  const version = value.version;
  if (
    value.kind !== NONO_KIND ||
    (version !== NONO_LEGACY_VERSION && version !== NONO_MULTISPACE_VERSION) ||
    value.module !== 'nono' ||
    !Array.isArray(value.sites) ||
    !Array.isArray(value.folders) ||
    !Array.isArray(value.links)
  ) {
    throw httpError(400, 'NoNo backup is invalid');
  }
  if (value.sites.length > 1) {
    throw httpError(400, 'NoNo backup contains multiple sites for one user');
  }
  if (version === NONO_LEGACY_VERSION && value.spaces !== undefined) {
    throw httpError(400, 'Legacy NoNo backup cannot declare spaces');
  }
  if (version === NONO_MULTISPACE_VERSION && (!Array.isArray(value.spaces) || value.spaces.length === 0)) {
    throw httpError(400, 'Multi-space NoNo backup must include at least one space');
  }
  if (value.folderShares !== undefined && !Array.isArray(value.folderShares)) {
    throw httpError(400, 'NoNo backup folderShares is invalid');
  }
  if (value.trashItems !== undefined && !Array.isArray(value.trashItems)) {
    throw httpError(400, 'NoNo backup trashItems is invalid');
  }

  const sites: ParsedSite[] = value.sites.map((raw) => {
    const site = requireRecord(raw, 'NoNo site record is invalid');
    return {
      name: text(site.name),
      description: text(site.description),
      slug: text(site.slug),
      backgroundImage: nullableText(site.backgroundImage),
      backgroundColor: text(site.backgroundColor) || '#000000',
      fontColor: text(site.fontColor) || '#ffffff',
      searchUrlTemplate: text(site.searchUrlTemplate) || 'https://www.google.com/search?q={query}',
      localSearchFirst: site.localSearchFirst !== false,
      guestAccessEnabled: Boolean(site.guestAccessEnabled),
      guestAccessPasswordHash: nullableText(site.guestAccessPasswordHash),
      settings: plainObject(site.settings),
    };
  });

  let spaces: ParsedSpace[] | null = null;
  const spaceById = new Map<number, ParsedSpace>();
  if (version === NONO_MULTISPACE_VERSION) {
    const seenOrdinals = new Set<number>();
    const seenSlugs = new Set<string>();
    const seenLegacySlugs = new Set<string>();
    let defaultCount = 0;
    let homeCount = 0;

    spaces = (value.spaces as unknown[]).map((raw) => {
      const space = requireRecord(raw, 'NoNo space record is invalid');
      const id = positiveInt(space.id, 'NoNo space id is invalid');
      const ordinal = positiveInt(space.ordinal, 'NoNo space ordinal is invalid');
      const slug = text(space.slug).trim();
      const legacySlug = nullableText(space.legacySlug);
      const visibility = text(space.visibility) || 'private';
      const isDefault = Boolean(space.isDefault);
      const isHome = Boolean(space.isHome);
      const archivedAt = strictDateOrNull(space.archivedAt, 'NoNo space archivedAt is invalid');

      if (spaceById.has(id)) throw httpError(400, 'NoNo backup contains duplicate space ids');
      if (seenOrdinals.has(ordinal)) throw httpError(400, 'NoNo backup contains duplicate space ordinals');
      if (!slug || (slug !== String(ordinal) && !SPACE_CUSTOM_SLUG_PATTERN.test(slug))) {
        throw httpError(400, 'NoNo space slug is invalid');
      }
      if (seenSlugs.has(slug)) throw httpError(400, 'NoNo backup contains duplicate space slugs');
      if (legacySlug) {
        const key = legacySlug.toLowerCase();
        if (seenLegacySlugs.has(key)) throw httpError(400, 'NoNo backup contains duplicate legacy space slugs');
        seenLegacySlugs.add(key);
      }
      if (!SPACE_VISIBILITIES.has(visibility)) throw httpError(400, 'NoNo space visibility is invalid');
      if (archivedAt && (isDefault || isHome)) {
        throw httpError(400, 'Archived space cannot be marked as default or homepage');
      }
      if (isDefault) defaultCount += 1;
      if (isHome) homeCount += 1;

      const parsed: ParsedSpace = {
        id,
        ordinal,
        slug,
        legacySlug,
        name: text(space.name),
        visibility: visibility as ParsedSpace['visibility'],
        listed: visibility !== 'private' && Boolean(space.listed),
        isDefault,
        isHome,
        appearance: plainObject(space.appearance),
        archivedAt,
      };
      spaceById.set(id, parsed);
      seenOrdinals.add(ordinal);
      seenSlugs.add(slug);
      return parsed;
    });

    if (defaultCount !== 1) {
      throw httpError(400, 'NoNo backup must define exactly one active default space');
    }
    if (homeCount > 1) {
      throw httpError(400, 'NoNo backup cannot define multiple homepage spaces');
    }
  }

  const folderById = new Map<number, ParsedFolder>();
  const inboxPerSpace = new Set<number>();
  const folders: ParsedFolder[] = value.folders.map((raw) => {
    const folder = requireRecord(raw, 'NoNo folder record is invalid');
    const id = positiveInt(folder.id, 'NoNo folder id is invalid');
    if (folderById.has(id)) throw httpError(400, 'NoNo backup contains duplicate folder ids');

    let spaceId: number | null = null;
    if (version === NONO_MULTISPACE_VERSION) {
      spaceId = positiveInt(folder.spaceId, 'NoNo folder spaceId is invalid');
      if (!spaceById.has(spaceId)) throw httpError(400, 'NoNo folder references an unknown space');
    }

    const parentId = folder.parentId == null ? null : positiveInt(folder.parentId, 'NoNo folder parentId is invalid');
    const visibility = folder.visibility == null ? 'inherited' : text(folder.visibility);
    if (!FOLDER_VISIBILITIES.has(visibility)) throw httpError(400, 'NoNo folder visibility is invalid');
    const isInbox = Boolean(folder.isInbox);
    if (isInbox) {
      const scopeKey = spaceId ?? 0;
      if (inboxPerSpace.has(scopeKey)) {
        throw httpError(400, 'NoNo backup contains multiple inbox folders in the same space');
      }
      inboxPerSpace.add(scopeKey);
    }

    const parsed: ParsedFolder = {
      id,
      spaceId,
      parentId,
      name: text(folder.name),
      icon: nullableText(folder.icon),
      description: nullableText(folder.description),
      sortOrder: integer(folder.sortOrder),
      passwordHash: nullableText(folder.passwordHash),
      passwordHint: nullableText(folder.passwordHint),
      visibility: visibility as ParsedFolder['visibility'],
      isInbox,
    };
    folderById.set(id, parsed);
    return parsed;
  });

  // Verify folder hierarchy integrity (no missing parent, no cycles, no cross-space parent).
  for (const folder of folders) {
    if (folder.parentId != null) {
      const parent = folderById.get(folder.parentId);
      if (!parent) throw httpError(400, 'NoNo folder hierarchy is invalid');
      if (version === NONO_MULTISPACE_VERSION && parent.spaceId !== folder.spaceId) {
        throw httpError(400, 'NoNo folder parent must belong to the same space');
      }
    }
    const seen = new Set<number>([folder.id]);
    for (let current = folder.parentId; current != null; ) {
      if (seen.has(current)) throw httpError(400, 'NoNo folder hierarchy is invalid');
      seen.add(current);
      current = folderById.get(current)?.parentId ?? null;
    }
  }

  const links: ParsedLink[] = value.links.map((raw) => {
    const link = requireRecord(raw, 'NoNo link record is invalid');
    const folderId = positiveInt(link.folderId, 'NoNo link references an unknown folder');
    if (!folderById.has(folderId)) throw httpError(400, 'NoNo link references an unknown folder');
    return {
      folderId,
      name: text(link.name),
      url: text(link.url),
      icon: nullableText(link.icon),
      description: nullableText(link.description),
      sortOrder: integer(link.sortOrder),
      healthCheckEnabled: link.healthCheckEnabled !== false,
      healthStatus: nullableText(link.healthStatus),
      healthStatusCode: link.healthStatusCode == null ? null : integer(link.healthStatusCode),
      healthReason: nullableText(link.healthReason),
      healthFinalUrl: nullableText(link.healthFinalUrl),
      healthCheckedAt: dateOrNull(link.healthCheckedAt),
      clickCount: integer(link.clickCount),
      lastClickedAt: dateOrNull(link.lastClickedAt),
      readLaterAt: dateOrNull(link.readLaterAt),
      readAt: dateOrNull(link.readAt),
      tags: Array.isArray(link.tags) ? normalizeTags(link.tags.map(String)) : [],
    };
  });

  const folderShares: ParsedFolderShare[] = [];
  if (version === NONO_MULTISPACE_VERSION && Array.isArray(value.folderShares)) {
    const seenTokens = new Set<string>();
    for (const raw of value.folderShares) {
      const share = requireRecord(raw, 'NoNo folder share record is invalid');
      const spaceId = positiveInt(share.spaceId, 'NoNo folder share spaceId is invalid');
      const folderId = positiveInt(share.folderId, 'NoNo folder share folderId is invalid');
      const folder = folderById.get(folderId);
      if (!spaceById.has(spaceId) || !folder) {
        throw httpError(400, 'NoNo folder share references an unknown space or folder');
      }
      if (folder.spaceId !== spaceId) {
        throw httpError(400, 'NoNo folder share must belong to the same space as its folder');
      }
      const tokenHash = text(share.tokenHash).trim();
      const tokenEncrypted = text(share.tokenEncrypted).trim();
      if (!tokenHash || !tokenEncrypted) {
        throw httpError(400, 'NoNo folder share token is invalid');
      }
      if (seenTokens.has(tokenHash)) {
        throw httpError(400, 'NoNo backup contains duplicate folder share tokens');
      }
      seenTokens.add(tokenHash);
      folderShares.push({
        spaceId,
        folderId,
        tokenHash,
        tokenEncrypted,
        expiresAt: strictDateOrNull(share.expiresAt, 'NoNo folder share expiresAt is invalid'),
        viewCount: integer(share.viewCount),
        lastViewedAt: dateOrNull(share.lastViewedAt),
      });
    }
  }

  const trashItems: ParsedTrashItem[] = [];
  if (version === NONO_MULTISPACE_VERSION && Array.isArray(value.trashItems)) {
    for (const raw of value.trashItems) {
      const item = requireRecord(raw, 'NoNo trash item record is invalid');
      const spaceId = positiveInt(item.spaceId, 'NoNo trash item spaceId is invalid');
      if (!spaceById.has(spaceId)) {
        throw httpError(400, 'NoNo trash item references an unknown space');
      }
      const kind = text(item.kind).trim();
      if (!kind) throw httpError(400, 'NoNo trash item kind is invalid');
      trashItems.push({
        spaceId,
        kind,
        entityId: integer(item.entityId),
        label: text(item.label),
        payload: plainObject(item.payload),
        deletedAt: strictDateOrNull(item.deletedAt, 'NoNo trash item deletedAt is invalid'),
      });
    }
  }

  return {
    version,
    user: value.user && typeof value.user === 'object' && !Array.isArray(value.user)
      ? value.user as { displayName?: string }
      : undefined,
    sites,
    spaces,
    folders,
    links,
    folderShares,
    trashItems,
  };
}

function parseJsonDocument(body: Buffer, label: string): Record<string, unknown> {
  try {
    const value = JSON.parse(body.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value;
  } catch {
    throw httpError(400, `${label} is invalid`);
  }
}

function stripRecordMetadata(value: Record<string, unknown>) {
  const { userId: _userId, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = value;
  return rest;
}

function jsonBuffer(value: unknown) {
  return Buffer.from(JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item, 2));
}

function record(value: unknown): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
}

function requireRecord(value: unknown, message: string): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw httpError(400, message);
  return value as Record<string, any>;
}

function plainObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown) {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

function nullableText(value: unknown) {
  const result = text(value);
  return result || null;
}

function integer(value: unknown) {
  const result = Number(value);
  return Number.isSafeInteger(result) ? result : 0;
}

function positiveInt(value: unknown, message: string) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result <= 0) throw httpError(400, message);
  return result;
}

function dateOrNull(value: unknown) {
  if (!value) return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

function strictDateOrNull(value: unknown, message: string) {
  if (value == null || value === '') return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) throw httpError(400, message);
  return date;
}

function httpError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}
