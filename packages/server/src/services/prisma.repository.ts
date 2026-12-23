import { assertProof, readPolicy } from './registration-policy.js';
import { consumeRegistration, prismaRegistrationStore } from './registration-store.js';
import { assertLoginMethod, assertOwnerLogin, effectiveLoginMethods, ownerLoginAvailability, registrationIsOpen } from './login-policy.service.js';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { createPrismaClient } from './prisma-client.js';
import type { BookmarkSaveInput, MobileBookmarkOutcome, Repository, SiteRecord } from './repository.js';
import { LINK_ISSUE_STATUSES, decodeTrashCursor, defaultSite, importLinkFields, linkSearchTerms, privateAuditResources, resolveImportFolderId, trashPage } from './repository.js';
import { assertAdminSurvives, assertUserManagement, defaultAccessPolicy, hardLimits, type AccessPolicy } from './access-policy.service.js';
import { assertOwnedIds, assertQuota, assertSpacePatch, spaceChanges, spaceContext, spaceNotFound, type SpaceContext, type SpaceRecord, type SpaceScope } from './space.service.js';
import type { UserRecord } from './repository.js';
import { isReservedSlug } from '../utils/site-settings.js';
import { generateApiToken, generateSessionToken, hashApiToken, hashSessionToken } from '../utils/crypto.js';

const IMPORT_LINK_CHUNK = 1000;
const TRASH_SUMMARY_SELECT = { id: true, userId: true, spaceId: true, kind: true, entityId: true, label: true, deletedAt: true } as const;

async function lockUserManagement(transaction: Prisma.TransactionClient) {
  await transaction.$queryRawUnsafe('SELECT pg_advisory_xact_lock(1313820239)::text');
}

async function occupiedAddresses(db: Prisma.TransactionClient, slugs: string[]) {
  const filter = { in: slugs, mode: 'insensitive' as const };
  const [users, sites, aliases] = await Promise.all([
    db.user.findMany({ where: { username: filter }, select: { username: true } }),
    db.site.findMany({ where: { slug: filter }, select: { slug: true } }),
    db.space.findMany({ where: { legacySlug: filter }, select: { legacySlug: true } }),
  ]);
  return new Set([
    ...users.map(row => row.username.toLowerCase()),
    ...sites.map(row => row.slug.toLowerCase()),
    ...aliases.map(row => row.legacySlug!.toLowerCase()),
  ]);
}

async function managementUser(transaction: Prisma.TransactionClient, id: number) {
  const user = await transaction.user.findUnique({ where: { id } });
  if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 });
  return user as unknown as UserRecord;
}

export function createPrismaRepository(prisma: PrismaClient = createPrismaClient()): Repository {
  async function inSpace<T>(scope: SpaceScope, operation: (tx: Prisma.TransactionClient, context: SpaceContext) => Promise<T>, options?: { maxWait: number; timeout: number }) {
    return prisma.$transaction(async (tx) => {
      await lockSpaces(tx, typeof scope === 'number' ? scope : scope.userId);
      return operation(tx, await activeSpaceContext(tx, scope));
    }, options);
  }

  return {
    registration: prismaRegistrationStore(prisma),
    async getConfig() {
      return (await prisma.appConfig.upsert({
        where: { id: 1 },
        update: {},
        create: { id: 1, allowRegistration: process.env.ALLOW_REGISTRATION === 'true', defaultRole: 'user', settings: {} },
      })) as any;
    },
    async getAccessPolicy() {
      const config = await prisma.appConfig.findUnique({ where: { id: 1 }, select: { accessPolicy: true } });
      return (config?.accessPolicy as AccessPolicy | null | undefined) ?? defaultAccessPolicy();
    },
    async updateAccessPolicy(update) {
      return prisma.$transaction(async (transaction) => {
        await lockUserManagement(transaction);
        const config = await transaction.appConfig.findUnique({ where: { id: 1 }, select: { accessPolicy: true } });
        const policy = update((config?.accessPolicy as AccessPolicy | null | undefined) ?? defaultAccessPolicy());
        const data = { accessPolicy: policy as Prisma.InputJsonValue };
        await transaction.appConfig.upsert({ where: { id: 1 }, update: data, create: { id: 1, ...data } });
        return policy;
      });
    },
    async updateConfig(input) {
      return (await prisma.appConfig.upsert({
        where: { id: 1 },
        update: prune(input) as any,
        create: {
          id: 1,
          allowRegistration: input.allowRegistration ?? false,
          defaultRole: input.defaultRole || 'user',
          settings: (input.settings || {}) as any,
        },
      })) as any;
    },
    async updateLoginMethods(ownerId, methods) {
      await prisma.$transaction(async (tx) => {
        await lockUserManagement(tx);
        const owner = await managementUser(tx, ownerId);
        if (!owner.isOwner || owner.status === 'disabled') throw Object.assign(new Error('Site owner required'), { statusCode: 403 });
        assertOwnerLogin(methods, ownerLoginAvailability(owner, await tx.passkeyCredential.count({ where: { userId: ownerId, lastUsedAt: { not: null } } })));
        await tx.appConfig.upsert({ where: { id: 1 }, create: { loginMethods: methods }, update: { loginMethods: methods } });
      });
    },
    async getBackupAutomation() {
      return (await prisma.backupAutomation.upsert({
        where: { id: 1 },
        update: {},
        create: { id: 1 },
      })) as any;
    },
    async updateBackupAutomation(input) {
      const data = prune({
        enabled: input.enabled,
        cadence: input.cadence,
        hour: input.hour,
        weekday: input.weekday,
        retentionDays: input.retentionDays,
        maxBackups: input.maxBackups,
        lastScheduledFor: input.lastScheduledFor,
        lastStartedAt: input.lastStartedAt,
        lastCompletedAt: input.lastCompletedAt,
        lastSuccessAt: input.lastSuccessAt,
        lastFailureAt: input.lastFailureAt,
        lastError: input.lastError,
      });
      return (await prisma.backupAutomation.upsert({
        where: { id: 1 },
        update: data as any,
        create: { id: 1, ...(data as any) },
      })) as any;
    },
    async getAuditConfig() {
      return (await prisma.auditConfig.upsert({
        where: { id: 1 },
        update: {},
        create: { id: 1 },
      })) as any;
    },
    async updateAuditConfig(input) {
      return (await prisma.auditConfig.upsert({
        where: { id: 1 },
        update: prune({ retentionDays: input.retentionDays }) as any,
        create: { id: 1, retentionDays: input.retentionDays ?? 180 },
      })) as any;
    },
    async createAuditLog(input) {
      return (await prisma.auditLog.create({
        data: {
          actorUserId: input.actorUserId ?? null,
          actorUsername: input.actorUsername,
          actorRole: input.actorRole,
          action: input.action,
          resourceType: input.resourceType,
          resourceId: input.resourceId ?? null,
          resourceLabel: input.resourceLabel ?? null,
          result: input.result,
          statusCode: input.statusCode,
          ipAddress: input.ipAddress ?? null,
          userAgent: input.userAgent ?? null,
          details: input.details as any,
        },
      })) as any;
    },
    async listAuditLogs(query) {
      const createdAt = prune({ gte: query.from, lte: query.to });
      const search = query.search ? { contains: query.search, mode: 'insensitive' as const } : undefined;
      const searchableResource: Prisma.AuditLogWhereInput = query.viewerId === undefined ? {} : {
        OR: [{ actorUserId: query.viewerId }, { resourceType: { notIn: [...privateAuditResources] } }],
      };
      const where: any = prune({
        actorUsername: query.actor ? { contains: query.actor, mode: 'insensitive' } : undefined,
        action: query.action,
        resourceType: query.resourceType,
        result: query.result,
        createdAt: Object.keys(createdAt).length ? createdAt : undefined,
        OR: search ? [
          { actorUsername: search },
          { ipAddress: search },
          { AND: [searchableResource, { OR: [{ resourceLabel: search }, { resourceId: search }] }] },
        ] : undefined,
      });
      const [items, total] = await prisma.$transaction([
        prisma.auditLog.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (query.page - 1) * query.pageSize,
          take: query.pageSize,
        }),
        prisma.auditLog.count({ where }),
      ]);
      return { items: items as any, total, page: query.page, pageSize: query.pageSize };
    },
    async deleteAuditLogsBefore(cutoff) {
      return (await prisma.auditLog.deleteMany({ where: { createdAt: { lt: cutoff } } })).count;
    },
    async listUsers() {
      return (await prisma.user.findMany({ orderBy: { id: 'asc' } })) as any;
    },
    async initializeAdmin(input) {
      return (await prisma.$transaction(async (transaction) => {
        await lockUserManagement(transaction);
        const config = await transaction.appConfig.upsert({
          where: { id: 1 },
          update: {},
          create: { id: 1, allowRegistration: false, defaultRole: 'user', settings: {} },
        });
        if (config.initializedAt) throw Object.assign(new Error('Admin is already initialized'), { statusCode: 409 });
        const users = await transaction.user.findMany({ orderBy: { id: 'asc' } });
        const existingAdmin = users.find((user) => user.role === 'admin' && user.passwordHash);
        if (existingAdmin) throw Object.assign(new Error('Admin is already initialized'), { statusCode: 409 });

        const existing = users.find((user) => user.role === 'admin' && !user.passwordHash && (user.isOwner || user.username === input.username));
        const address = { equals: input.username, mode: 'insensitive' as const };
        const occupiedUser = users.some((user) => user.id !== existing?.id &&
          (user.username.toLowerCase() === input.username.toLowerCase() || user.email.toLowerCase() === input.email.toLowerCase()));
        const occupiedSite = await transaction.site.findFirst({
          where: { userId: existing ? { not: existing.id } : undefined, slug: address },
          select: { id: true },
        });
        const occupiedAlias = await transaction.space.findFirst({
          where: { userId: existing ? { not: existing.id } : undefined, legacySlug: address },
          select: { id: true },
        });
        if (occupiedUser || occupiedSite || occupiedAlias) {
          throw Object.assign(new Error('Username or email already exists'), { statusCode: 409 });
        }
        const user = existing
          ? await transaction.user.update({
            where: { id: existing.id },
            data: {
              username: input.username,
              email: input.email,
              displayName: input.displayName,
              passwordHash: input.passwordHash,
              role: 'admin',
              isOwner: true,
            },
          })
          : await transaction.user.create({
            data: {
              username: input.username,
              email: input.email,
              displayName: input.displayName,
              passwordHash: input.passwordHash,
              role: 'admin',
              isOwner: true,
              sites: { create: toSiteCreate(defaultSite(0, input.username)) },
            },
          });
        if (existing) {
          await transaction.space.updateMany({ where: { userId: user.id, ordinal: 1 }, data: { isHome: true, visibility: 'legacy' } });
          if (!await transaction.site.findUnique({ where: { userId: user.id } })) {
            await transaction.site.create({ data: { ...toSiteCreate(defaultSite(user.id, input.username)), userId: user.id } });
          }
        }
        await transaction.appConfig.update({ where: { id: 1 }, data: { initializedAt: new Date() } });
        return user;
      })) as any;
    },
    async findUserById(id) {
      return (await prisma.user.findUnique({ where: { id } })) as any;
    },
    async findUserByUsername(username) {
      return (await prisma.user.findUnique({ where: { username } })) as any;
    },
    async findUserByEmail(email) {
      return (await prisma.user.findUnique({ where: { email } })) as any;
    },
    async createUser(input, registration, proof) {
      return prisma.$transaction(async (transaction) => {
        await lockUserManagement(transaction);
        if (registration) {
          await transaction.$queryRaw`SELECT "id" FROM "AppConfig" WHERE "id" = 1 FOR UPDATE`;
          const config = await transaction.appConfig.findUnique({ where: { id: 1 } });
          if (!config || !registrationIsOpen(config)) {
            throw Object.assign(new Error('Registration is closed'), { statusCode: 403 });
          }
          assertProof(readPolicy(config), proof);
          if (proof) await consumeRegistration(transaction, input.email, proof);
        }
        const slug = input.username;
        const existingUser = await transaction.user.findFirst({ where: { OR: [
          { username: { equals: slug, mode: 'insensitive' } },
          { email: { equals: input.email, mode: 'insensitive' } },
        ] } });
        const existingSite = await transaction.site.findFirst({ where: { slug: { equals: slug, mode: 'insensitive' } } });
        const legacySlug = await transaction.space.findFirst({ where: { legacySlug: { equals: slug, mode: 'insensitive' } } });
        const ownerSpace = await transaction.space.findFirst({ where: { slug: slug.toLowerCase(), user: { isOwner: true } }, select: { id: true } });
        if (existingUser || existingSite || legacySlug || ownerSpace) throw Object.assign(new Error('Username or email already exists'), { statusCode: 409 });
        const user = await transaction.user.create({
          data: {
            username: input.username,
            email: input.email,
            displayName: input.displayName,
            passwordHash: input.passwordHash,
            role: registration ? 'user' : input.role || 'user',
            emailVerifiedAt: registration && proof?.digest ? new Date() : null,
            isOwner: !registration && Boolean(input.isOwner),
            llmProvider: input.llmProvider || null,
            llmApiKey: input.llmApiKey || null,
            llmModel: input.llmModel || null,
            llmBaseUrl: input.llmBaseUrl || null,
            llmReasoningEffort: input.llmReasoningEffort || null,
            sites: { create: toSiteCreate(defaultSite(0, input.username)) as any },
          },
        });
        return user as unknown as UserRecord;
      });
    },
    async updateUser(id, input, actorId) {
      if (actorId === undefined && input.email === undefined && input.role === undefined && input.status === undefined &&
        input.isOwner === undefined && input.id === undefined) {
        return (await prisma.user.update({ where: { id }, data: prune(input) as any })) as any;
      }
      return prisma.$transaction(async (transaction) => {
        await lockUserManagement(transaction);
        const current = await managementUser(transaction, id);
        if (actorId !== undefined) assertUserManagement(await managementUser(transaction, actorId), current, input);
        const activeAdmins = await transaction.user.count({ where: { role: 'admin', status: 'active' } });
        assertAdminSurvives(current, input, activeAdmins);
        const reset = input.email && input.email.toLowerCase() !== current.email.toLowerCase();
        const updated = await transaction.user.update({ where: { id }, data: prune(reset ? { ...input, emailVerifiedAt: null } : input) as any });
        if (input.status === 'disabled') {
          await transaction.authSession.deleteMany({ where: { userId: id } });
          await transaction.apiToken.deleteMany({ where: { userId: id } });
          await transaction.mcpToken.deleteMany({ where: { userId: id } });
        }
        return updated as unknown as UserRecord;
      });
    },
    async deleteUser(id, actorId) {
      await prisma.$transaction(async (transaction) => {
        await lockUserManagement(transaction);
        const current = await managementUser(transaction, id);
        if (actorId !== undefined) assertUserManagement(await managementUser(transaction, actorId), current);
        const activeAdmins = await transaction.user.count({ where: { role: 'admin', status: 'active' } });
        assertAdminSurvives(current, null, activeAdmins);
        await transaction.user.delete({ where: { id } });
      });
    },
    async revokeUserSessions(id, actorId) {
      await prisma.$transaction(async (transaction) => {
        await lockUserManagement(transaction);
        const current = await managementUser(transaction, id);
        assertUserManagement(await managementUser(transaction, actorId), current);
        if (current.isOwner) throw Object.assign(new Error('The site owner is protected'), { statusCode: 409 });
        await transaction.authSession.deleteMany({ where: { userId: id } });
      });
    },
    async getSite(userId) {
      return (await prisma.site.findFirst({ where: { userId } })) as any;
    },
    async getSiteBySlug(slug) {
      return (await prisma.site.findUnique({ where: { slug }, include: { user: true } })) as any;
    },
    async updateSite(userId, input, context) {
      return prisma.$transaction(async (transaction) => {
        if (input.slug !== undefined) await lockUserManagement(transaction);
        if (context) {
          await lockSpaces(transaction, userId);
          const space = await findActiveSpace(transaction, context);
          if (space?.ordinal !== 1 || space.userId !== userId) throw spaceNotFound();
        }
        const existing = await transaction.site.findFirst({ where: { userId } });
        if (input.slug && input.slug !== existing?.slug) {
          const slug = { equals: input.slug, mode: 'insensitive' as const };
          const conflictingUser = await transaction.user.findFirst({ where: { id: { not: userId }, username: slug } });
          const conflictingSite = await transaction.site.findFirst({ where: { userId: { not: userId }, slug } });
          const legacySlug = await transaction.space.findFirst({ where: { userId: { not: userId }, legacySlug: slug } });
          const ownerSpace = await transaction.space.findFirst({ where: { slug: input.slug.toLowerCase(), user: { isOwner: true } }, select: { id: true } });
          if (conflictingUser || conflictingSite || legacySlug || ownerSpace) {
            throw Object.assign(new Error('This site address is already in use'), { statusCode: 409 });
          }
        }
        if (existing) return (await transaction.site.update({ where: { id: existing.id }, data: toSiteUpdate(input) as any })) as any;
        return (await transaction.site.create({ data: {
          ...toSiteCreate(defaultSite(userId, input.slug || `user-${userId}`)), ...toSiteUpdate(input), userId,
        } as any })) as any;
      });
    },
    async listSpaces(userId) {
      return await prisma.space.findMany({ where: { userId }, orderBy: { ordinal: 'asc' } }) as SpaceRecord[];
    },
    async getSpace(scope) {
      return findActiveSpace(prisma, scope);
    },
    async getInitialSpace(userId) {
      return await prisma.space.findFirst({ where: { userId, ordinal: 1, archivedAt: null } }) as SpaceRecord | null;
    },
    async getSpaceByLegacySlug(slug) {
      return await prisma.space.findFirst({ where: { legacySlug: slug } }) as SpaceRecord | null;
    },
    async findUserByAddress(address) {
      return await prisma.user.findFirst({ where: { username: { equals: address, mode: 'insensitive' } } }) as unknown as UserRecord | null;
    },
    occupiedAddresses: (slugs) => occupiedAddresses(prisma, slugs),
    async getOwnerSpaceBySlug(slug) {
      return await prisma.space.findFirst({ where: { slug, archivedAt: null, user: { isOwner: true } } }) as SpaceRecord | null;
    },
    async getHomeSpace() {
      return await prisma.space.findFirst({ where: { isHome: true, archivedAt: null, user: { isOwner: true } } }) as SpaceRecord | null;
    },
    async createSpace(userId, input) {
      return prisma.$transaction(async (tx) => {
        // Serialize root address allocation with registration and legacy site renames.
        await lockUserManagement(tx);
        await lockSpaces(tx, userId);
        const { user, policy } = await quotaPolicy(tx, userId);
        const spaces = await tx.space.findMany({ where: { userId }, select: { archivedAt: true } });
        if (spaces.length >= hardLimits.spaces) throw Object.assign(new Error('Space storage limit reached'), { statusCode: 409, code: 'QUOTA_EXCEEDED' });
        const count = spaces.filter((space) => !space.archivedAt).length;
        assertQuota(user, policy, 'spaces', count, 1);
        const { spaceOrdinalHighWatermark } = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { spaceOrdinalHighWatermark: true } });
        const ordinal = spaceOrdinalHighWatermark + 1;
        const slug = input.slug ?? String(ordinal);
        if (user.isOwner && input.slug && (isReservedSlug(slug) || (await occupiedAddresses(tx, [slug])).has(slug))) {
          throw Object.assign(new Error('Space address is reserved or already in use'), { statusCode: 409 });
        }
        if (await tx.space.findUnique({ where: { userId_slug: { userId, slug } } })) {
          throw Object.assign(new Error('Space address is already in use'), { statusCode: 409 });
        }
        return await tx.space.create({ data: { userId, ordinal, slug, name: input.name } }) as SpaceRecord;
      });
    },
    async updateSpace(context, patch) {
      return prisma.$transaction(async (tx) => {
        await lockSpaces(tx, context.userId);
        const space = await tx.space.findUnique({ where: { id_userId: { id: context.spaceId, userId: context.userId } } }) as SpaceRecord | null;
        if (!space) throw spaceNotFound();
        const { user, policy } = await quotaPolicy(tx, context.userId);
        assertSpacePatch(space, patch, user);
        if (space.archivedAt && patch.archived === false) {
          const count = await tx.space.count({ where: { userId: context.userId, archivedAt: null } });
          assertQuota(user, policy, 'spaces', count, 1);
        }
        if (patch.makeDefault && !space.isDefault) {
          await tx.space.updateMany({ where: { userId: context.userId, isDefault: true }, data: { isDefault: false } });
        }
        if (patch.makeHome && !space.isHome) {
          await tx.space.updateMany({ where: { userId: context.userId, isHome: true }, data: { isHome: false } });
        }
        return await tx.space.update({ where: { id: space.id }, data: spaceChanges(space, patch) }) as SpaceRecord;
      });
    },
    async updateSpaceAppearance(context, appearance) {
      return inSpace(context, async (tx) => {
        const space = await tx.space.findUniqueOrThrow({ where: { id: context.spaceId } }) as SpaceRecord;
        return await tx.space.update({
          where: { id: space.id }, data: { appearance: { ...space.appearance, ...appearance } as Prisma.InputJsonValue },
        }) as SpaceRecord;
      });
    },
    async listFolders(scope) {
      const context = await activeSpaceContext(prisma, scope);
      return (await prisma.folder.findMany({ where: context, orderBy: [{ sortOrder: 'desc' }, { id: 'asc' }] })) as any;
    },
    async getFolder(scope, id) {
      const context = await activeSpaceContext(prisma, scope);
      return (await prisma.folder.findFirst({ where: { ...context, id } })) as any;
    },
    async createFolder(input) {
      const scope = input.spaceId === undefined ? input.userId : { userId: input.userId, spaceId: input.spaceId };
      return inSpace(scope, async (tx, context) => {
        if (input.parentId) await validateParent(tx, context, input.parentId);
        await checkCapacity(tx, context, { folders: 1 });
        return await tx.folder.create({ data: { ...input, ...context } }) as any;
      });
    },
    async updateFolder(scope, id, input) {
      return inSpace(scope, async (tx, context) => {
        const folder = await scopedFolder(tx, context, id);
        const { id: _id, userId: _owner, spaceId: _space, isInbox: _inbox, ...changes } = input;
        if (folder.isInbox) delete changes.visibility;
        if (changes.parentId) await validateParent(tx, context, changes.parentId, id);
        return await tx.folder.update({ where: { id, ...context }, data: changes }) as any;
      });
    },
    async reorderFolders(scope, ids) {
      if (!ids.length) return;
      await inSpace(scope, async (tx, context) => {
        const owned = await tx.folder.findMany({ where: { ...context, id: { in: ids } }, select: { id: true } });
        assertOwnedIds(ids, owned.map((folder) => folder.id), 'Folder');
        await Promise.all(ids.map((id, index) => tx.folder.update({
          where: { id, ...context }, data: { sortOrder: (ids.length - index) * 10 },
        })));
      });
    },
    async deleteFolder(scope, id) {
      await inSpace(scope, (tx, context) => trashPrismaFolders(tx, context, [id]));
    },
    async deleteFolders(scope, ids) {
      if (!ids.length) return;
      await inSpace(scope, (tx, context) => trashPrismaFolders(tx, context, ids));
    },
    async importBookmarkPlan(scope, plan) {
      return inSpace(scope, async (tx, context) => {
        const targets = [...new Set(plan.links.flatMap((link) => link.folderKey || link.folderId === undefined ? [] : [link.folderId]))];
        if (targets.length) {
          const folders = await tx.folder.findMany({ where: { ...context, id: { in: targets } }, select: { id: true } });
          assertOwnedIds(targets, folders.map((folder) => folder.id), 'Folder');
        }
        const stored = await tx.link.findMany({ where: { folder: context }, select: { url: true } });
        const seen = new Set(stored.map((link) => link.url.toLowerCase()));
        const newLinks = plan.links.filter((link) => {
          const key = link.url.toLowerCase();
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        await checkCapacity(tx, context, { folders: plan.folders.length, bookmarks: newLinks.length });

        const idByKey = new Map<string, number>();
        for (const item of plan.folders) {
          const parentId = item.parentKey ? idByKey.get(item.parentKey) : null;
          if (parentId === undefined) throw new Error(`Import folder ${item.parentKey} is not created before its children`);
          const folder = await tx.folder.create({
            data: { ...context, parentId, name: item.name, icon: item.icon, description: '', sortOrder: item.sortOrder },
          });
          idByKey.set(item.key, folder.id);
        }
        const links = newLinks.map((item) => ({ ...importLinkFields(item), folderId: resolveImportFolderId(item, idByKey) }));
        for (let start = 0; start < links.length; start += IMPORT_LINK_CHUNK) {
          await tx.link.createMany({ data: links.slice(start, start + IMPORT_LINK_CHUNK) });
        }
        return { folders: plan.folders.length, links: links.length };
      }, { maxWait: 10_000, timeout: 120_000 });
    },
    async listLinks(scope) {
      const context = await activeSpaceContext(prisma, scope);
      return (await prisma.link.findMany({ where: { folder: context }, orderBy: [{ sortOrder: 'desc' }, { id: 'asc' }] })) as any;
    },
    async getLink(scope, id) {
      const context = await activeSpaceContext(prisma, scope);
      return (await prisma.link.findFirst({ where: { id, folder: context } })) as any;
    },
    async getLinksByIds(scope, ids) {
      if (!ids.length) return [];
      const context = await activeSpaceContext(prisma, scope);
      return (await prisma.link.findMany({ where: { id: { in: ids }, folder: context }, orderBy: [{ sortOrder: 'desc' }, { id: 'asc' }] })) as any;
    },
    async listFolderLinks(scope, folderId) {
      const context = await activeSpaceContext(prisma, scope);
      return (await prisma.link.findMany({ where: { folderId, folder: context }, orderBy: [{ sortOrder: 'desc' }, { id: 'asc' }] })) as any;
    },
    async findLinkByUrl(scope, url) {
      const context = await activeSpaceContext(prisma, scope);
      return (await prisma.link.findFirst({
        where: { folder: context, url },
        orderBy: { id: 'asc' },
      })) as any;
    },
    async listTags(scope) {
      const context = await activeSpaceContext(prisma, scope);
      const rows = await prisma.$queryRawUnsafe<Array<{ name: string; count: bigint }>>(
        `SELECT t."name", count(*) AS "count"
           FROM "Link" l
           JOIN "Folder" f ON f."id" = l."folderId"
           CROSS JOIN LATERAL unnest(l."tags") AS t("name")
          WHERE f."userId" = $1 AND f."spaceId" = $2
          GROUP BY t."name"
          ORDER BY count(*) DESC, t."name" ASC`,
        context.userId,
        context.spaceId,
      );
      return rows.map((row) => ({ name: row.name, count: Number(row.count) }));
    },
    async listLinksWithTag(scope, tag) {
      const context = await activeSpaceContext(prisma, scope);
      return (await prisma.link.findMany({ where: { folder: context, tags: { has: tag } }, orderBy: [{ sortOrder: 'desc' }, { id: 'asc' }] })) as any;
    },
    async searchLinks(scope, query, options) {
      const context = await activeSpaceContext(prisma, scope);
      const terms = linkSearchTerms(query);
      if (!terms.length) return [];
      // "searchText" is a generated, lower-cased column with a trigram index (see the link_search
      // migration); it is deliberately absent from schema.prisma, so this query is raw SQL.
      const params: unknown[] = [context.userId, query.trim().toLowerCase(), `${escapeLike(query.trim().toLowerCase())}%`, context.spaceId];
      const conditions = terms.map((term) => {
        params.push(`%${escapeLike(term)}%`);
        return `l."searchText" LIKE $${params.length}`;
      });
      if (options.folderIds) {
        params.push(options.folderIds);
        conditions.push(`l."folderId" = ANY($${params.length}::int[])`);
      }
      if (options.tag !== undefined) {
        params.push(options.tag);
        conditions.push(`l."tags" @> ARRAY[$${params.length}::text]`);
      }
      if (options.health === 'issues') {
        params.push(LINK_ISSUE_STATUSES);
        conditions.push(`l."healthCheckEnabled" IS TRUE AND l."healthStatus" = ANY($${params.length}::text[])`);
      } else if (options.health === 'ignored') {
        conditions.push(`l."healthCheckEnabled" IS FALSE`);
      } else if (options.health === 'unchecked') {
        conditions.push(`l."healthCheckEnabled" IS TRUE AND l."healthStatus" IS NULL`);
      } else if (options.health) {
        params.push(options.health);
        conditions.push(`l."healthStatus" = $${params.length}::text`);
      }
      params.push(options.limit);
      const rows = await prisma.$queryRawUnsafe<any[]>(
        `SELECT l."id", l."folderId", l."name", l."url", l."icon", l."description", l."sortOrder",
                l."healthCheckEnabled", l."healthStatus", l."healthStatusCode", l."healthReason",
                l."healthFinalUrl", l."healthCheckedAt", l."clickCount", l."lastClickedAt",
                l."tags",
                l."createdAt", l."updatedAt",
                (word_similarity($2, l."searchText")
                  + CASE WHEN lower(l."name") LIKE $3 THEN 1 ELSE 0 END)::float8 AS "score"
           FROM "Link" l
           JOIN "Folder" f ON f."id" = l."folderId"
          WHERE f."userId" = $1 AND f."spaceId" = $4 AND ${conditions.join(' AND ')}
          ORDER BY "score" DESC, l."clickCount" DESC, l."id" ASC
          LIMIT $${params.length}`,
        ...params,
      );
      return rows.map((row) => ({ ...row, score: Number(row.score) }));
    },
    async findMobileBookmarkRequest(scope, requestId) {
      const context = await activeSpaceContext(prisma, scope);
      return (await prisma.mobileBookmarkRequest.findUnique({ where: { spaceId_requestId: { spaceId: context.spaceId, requestId } } })) as any;
    },
    async saveMobileBookmark(scope, input) {
      return inSpace(scope, async (tx, context) => {
        const key = { spaceId: context.spaceId, requestId: input.requestId };
        if (await tx.mobileBookmarkRequest.findUnique({ where: { spaceId_requestId: key } })) return { status: 'claimed' };
        const { link, existing } = await savePrismaBookmark(tx, context, input);
        const outcome: MobileBookmarkOutcome = existing ? 'existing' : 'created';
        await tx.mobileBookmarkRequest.create({ data: { ...context, ...key, contentHash: input.contentHash, linkId: link.id, outcome } });
        return { status: 'saved', outcome, link };
      });
    },
    async createLink(input) {
      const folder = await prisma.folder.findUnique({ where: { id: input.folderId } });
      if (!folder) throw Object.assign(new Error('Folder not found'), { statusCode: 404 });
      return inSpace({ userId: folder.userId, spaceId: folder.spaceId }, async (tx, context) =>
        (await savePrismaBookmark(tx, context, { folderId: input.folderId, link: input, allowDuplicate: true })).link);
    },
    async updateLink(scope, id, input) {
      return inSpace(scope, async (tx, context) => {
        if (input.folderId !== undefined) await scopedFolder(tx, context, input.folderId);
        const { id: _id, ...changes } = input;
        const found = await tx.link.findFirst({ where: { id, folder: context }, select: { id: true } });
        if (!found) throw Object.assign(new Error('Link not found'), { statusCode: 404 });
        return await tx.link.update({ where: { id, folder: context }, data: changes }) as any;
      });
    },
    async updateLinkHealth(scope, updates) {
      if (!updates.length) return;
      await inSpace(scope, async (tx, context) => {
        await Promise.all(updates.map((update) => tx.link.updateMany({
          where: { id: update.id, url: update.url, healthCheckEnabled: true, folder: context },
          data: {
            healthStatus: update.status,
            healthStatusCode: update.statusCode ?? null,
            healthReason: update.reason ?? null,
            healthFinalUrl: update.finalUrl ?? null,
            healthCheckedAt: update.checkedAt,
          },
        })));
      });
    },
    async recordLinkClick(scope, id) {
      const context = await activeSpaceContext(prisma, scope);
      const result = await prisma.link.updateMany({
        where: { id, folder: { ...context, space: { archivedAt: null, user: { status: 'active' } } } },
        data: { clickCount: { increment: 1 }, lastClickedAt: new Date() },
      });
      return result.count === 1;
    },
    async reorderLinks(scope, ids) {
      if (!ids.length) return;
      await inSpace(scope, async (tx, context) => {
        const owned = await tx.link.findMany({ where: { id: { in: ids }, folder: context }, select: { id: true } });
        assertOwnedIds(ids, owned.map((link) => link.id), 'Link');
        await Promise.all(ids.map((id, index) => tx.link.update({
          where: { id, folder: context }, data: { sortOrder: (ids.length - index) * 10 },
        })));
      });
    },
    async moveLink(scope, id, targetFolderId, sourceIds, targetIds) {
      return inSpace(scope, async (transaction, context) => {
        const link = await transaction.link.findFirst({ where: { id, folder: context } });
        if (!link) throw Object.assign(new Error('Link not found'), { statusCode: 404 });
        const targetFolder = await transaction.folder.findFirst({ where: { id: targetFolderId, ...context } });
        if (!targetFolder) throw Object.assign(new Error('Folder not found'), { statusCode: 404 });
        if (link.folderId === targetFolderId) throw Object.assign(new Error('Bookmark already belongs to target folder'), { statusCode: 400 });

        const [sourceLinks, targetLinks] = await Promise.all([
          transaction.link.findMany({ where: { folderId: link.folderId, id: { not: id } }, select: { id: true } }),
          transaction.link.findMany({ where: { folderId: targetFolderId }, select: { id: true } }),
        ]);
        assertExactIds(sourceIds, sourceLinks.map((item) => item.id));
        assertExactIds(targetIds, [...targetLinks.map((item) => item.id), id]);

        await transaction.link.update({ where: { id }, data: { folderId: targetFolderId } });
        await Promise.all([
          ...sourceIds.map((linkId, index) => transaction.link.update({
            where: { id: linkId },
            data: { sortOrder: (sourceIds.length - index) * 10 },
          })),
          ...targetIds.map((linkId, index) => transaction.link.update({
            where: { id: linkId },
            data: { sortOrder: (targetIds.length - index) * 10 },
          })),
        ]);
        return transaction.link.findUniqueOrThrow({ where: { id } });
      }) as any;
    },
    async saveBookmark(scope, input) {
      return inSpace(scope, (tx, context) => savePrismaBookmark(tx, context, input));
    },
    async bulkMoveLinks(scope, ids, folderId, sortOrders) {
      await inSpace(scope, async (tx, context) => {
        await scopedFolder(tx, context, folderId);
        const owned = await tx.link.findMany({ where: { id: { in: ids }, folder: context }, select: { id: true } });
        assertOwnedIds(ids, owned.map((link) => link.id), 'Link');
        await checkCapacity(tx, context, { batch: ids.length });
        await Promise.all(ids.map((id, index) => tx.link.update({
          where: { id, folder: context }, data: { folderId, sortOrder: sortOrders[index] },
        })));
      });
    },
    async deleteLink(scope, id) {
      await inSpace(scope, (tx, context) => trashPrismaLinks(tx, context, [id]));
    },
    async deleteLinks(scope, ids) {
      if (!ids.length) return;
      await inSpace(scope, (tx, context) => trashPrismaLinks(tx, context, ids, true));
    },
    async listTrashItems(scope, options) {
      const context = await activeSpaceContext(prisma, scope);
      const after = options.cursor ? decodeTrashCursor(options.cursor) : null;
      const [rows, total] = await Promise.all([
        prisma.trashItem.findMany({
          where: {
            ...context,
            ...(after ? { OR: [{ deletedAt: { lt: after.deletedAt } }, { deletedAt: after.deletedAt, id: { lt: after.id } }] } : {}),
          },
          orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
          take: options.limit + 1,
          select: TRASH_SUMMARY_SELECT,
        }),
        prisma.trashItem.count({ where: context }),
      ]);
      return trashPage(rows as any, options.limit, total);
    },
    async restoreTrashItem(scope, id) {
      return inSpace(scope, async (transaction, context) => {
        const item = await transaction.trashItem.findFirst({ where: { id, ...context } });
        if (!item) throw Object.assign(new Error('Trash item not found'), { statusCode: 404 });
        const payload = item.payload as Record<string, unknown>;
        if (item.kind === 'bookmark') {
          const link = revivePrismaLink(payload.link);
          const folder = await transaction.folder.findFirst({ where: { id: link.folderId, ...context } });
          if (!folder) throw Object.assign(new Error('Restore the original folder first'), { statusCode: 409 });
          if (await transaction.link.findUnique({ where: { id: link.id } })) throw Object.assign(new Error('Bookmark already exists'), { statusCode: 409 });
          await checkCapacity(transaction, context, { bookmarks: 1 });
          await transaction.link.create({ data: link as any });
        } else if (item.kind === 'folder' || item.kind === 'notab') {
          const folders = revivePrismaFolders(payload.folders);
          const links = revivePrismaLinks(payload.links);
          const root = folders.find((folder) => folder.id === item.entityId);
          if (!root) throw Object.assign(new Error('Invalid trash snapshot'), { statusCode: 409 });
          if (root.parentId) {
            const parent = await transaction.folder.findFirst({ where: { id: root.parentId, ...context } });
            if (!parent) throw Object.assign(new Error('Restore the parent NoTab first'), { statusCode: 409 });
          }
          const [folderConflicts, linkConflicts] = await Promise.all([
            transaction.folder.count({ where: { id: { in: folders.map((folder) => folder.id) } } }),
            transaction.link.count({ where: { id: { in: links.map((link) => link.id) } } }),
          ]);
          if (folderConflicts) throw Object.assign(new Error('Folder already exists'), { statusCode: 409 });
          if (linkConflicts) throw Object.assign(new Error('Bookmark already exists'), { statusCode: 409 });
          const folderIds = new Set(folders.map((folder) => folder.id));
          if (folders.some((folder) => folder.userId !== context.userId || folder.spaceId !== undefined && folder.spaceId !== context.spaceId ||
              folder.id !== root.id && (!folder.parentId || !folderIds.has(folder.parentId))) ||
              links.some((link) => !folderIds.has(link.folderId))) {
            throw Object.assign(new Error('Invalid trash snapshot'), { statusCode: 409 });
          }
          if (folders.some((folder) => folder.isInbox) && await transaction.folder.findFirst({ where: { ...context, isInbox: true } })) {
            throw Object.assign(new Error('An inbox already exists'), { statusCode: 409 });
          }
          await checkCapacity(transaction, context, { folders: folders.length, bookmarks: links.length });
          for (const folder of orderFoldersForRestore(folders)) {
            await transaction.folder.create({ data: { ...folder, ...context } as any });
          }
          if (links.length) await transaction.link.createMany({ data: links as any });
        } else {
          throw Object.assign(new Error(`Unsupported trash kind: ${item.kind}`), { statusCode: 409 });
        }
        await transaction.trashItem.delete({ where: { id: item.id } });
        return item;
      }) as any;
    },
    async permanentlyDeleteTrashItem(scope, id) {
      return inSpace(scope, async (tx, context) => {
        const item = await tx.trashItem.findFirst({ where: { id, ...context }, select: TRASH_SUMMARY_SELECT });
        if (!item) throw Object.assign(new Error('Trash item not found'), { statusCode: 404 });
        await tx.trashItem.delete({ where: { id, ...context } });
        return item as any;
      });
    },
    async emptyTrash(scope) {
      return inSpace(scope, async (tx, context) => (await tx.trashItem.deleteMany({ where: context })).count);
    },
    async purgeTrashBefore(cutoff) {
      return (await prisma.trashItem.deleteMany({ where: { deletedAt: { lt: cutoff } } })).count;
    },
    async listFolderShares(scope, folderId) {
      const context = await activeSpaceContext(prisma, scope);
      return (await prisma.folderShare.findMany({
        where: { ...context, ...(folderId === undefined ? {} : { folderId }) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      })) as any;
    },
    async createFolderShare(input) {
      const scope = input.spaceId === undefined ? input.userId : { userId: input.userId, spaceId: input.spaceId };
      return inSpace(scope, async (tx, context) => {
        await scopedFolder(tx, context, input.folderId);
        return await tx.folderShare.create({ data: { ...input, ...context } }) as any;
      });
    },
    async findFolderShareByHash(tokenHash) {
      return await prisma.folderShare.findFirst({ where: { tokenHash, space: { archivedAt: null, user: { status: 'active' } } } }) as any;
    },
    async recordFolderShareView(id) {
      await prisma.folderShare.updateMany({ where: { id }, data: { viewCount: { increment: 1 }, lastViewedAt: new Date() } });
    },
    async deleteFolderShare(scope, id) {
      return inSpace(scope, async (tx, context) => (await tx.folderShare.deleteMany({ where: { ...context, id } })).count > 0);
    },
    async listTokens(userId) {
      return (await prisma.apiToken.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } })) as any;
    },
    async createToken(scope, name, expiresAt, scopes = [], allSpaces = false) {
      const token = generateApiToken();
      const record = await inSpace(scope, (tx, context) => tx.apiToken.create({
        data: { ...context, allSpaces, name, tokenHash: hashApiToken(token), tokenPrefix: token.slice(0, 10), expiresAt, scopes },
      }));
      return { ...record, token };
    },
    async findToken(token) {
      return (await prisma.apiToken.findFirst({
        where: { tokenHash: hashApiToken(token), user: { status: 'active' }, AND: [{ OR: [{ allSpaces: true }, { space: { archivedAt: null } }] }], OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
        include: { user: true },
      })) as any;
    },
    async touchToken(id) {
      await prisma.apiToken.updateMany({ where: { id }, data: { lastUsedAt: new Date() } });
    },
    async updateTokenAccess(userId, id, input) {
      // updateMany rather than update: it scopes by userId in the same statement, so another user's
      // token id cannot be reached.
      const updated = await prisma.apiToken.updateMany({ where: { userId, id }, data: { scopes: input.scopes, allSpaces: input.allSpaces } });
      if (updated.count === 0) return null;
      return (await prisma.apiToken.findFirst({ where: { userId, id } })) as any;
    },
    async deleteToken(userId, id) {
      await prisma.apiToken.deleteMany({ where: { userId, id } });
    },
    async createSession(userId, input) {
      const token = generateSessionToken();
      const record = await prisma.$transaction(async (transaction) => {
        await lockUserManagement(transaction);
        const user = await managementUser(transaction, userId);
        if (input.method) assertLoginMethod(await transaction.appConfig.findUnique({ where: { id: 1 } }), input.method);
        if (user.status === 'disabled') throw Object.assign(new Error('Authentication required'), { statusCode: 401 });
        return transaction.authSession.create({
          data: {
            userId,
            tokenHash: hashSessionToken(token),
            userAgent: input.userAgent || null,
            ipAddress: input.ipAddress || null,
            expiresAt: input.expiresAt,
          },
        });
      });
      return { ...record, token } as any;
    },
    async findSession(token) {
      return (await prisma.authSession.findFirst({
        where: { tokenHash: hashSessionToken(token), user: { status: 'active' }, expiresAt: { gt: new Date() } },
        include: { user: true },
      })) as any;
    },
    async listSessions(userId) {
      return (await prisma.authSession.findMany({
        where: { userId, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      })) as any;
    },
    async touchSession(id) {
      await prisma.authSession.updateMany({
        where: { id, lastSeenAt: { lt: new Date(Date.now() - 5 * 60 * 1000) } },
        data: { lastSeenAt: new Date() },
      });
    },
    async deleteSession(userId, id) {
      await prisma.authSession.deleteMany({ where: { userId, id } });
    },
    async deleteOtherSessions(userId, currentId) {
      await prisma.authSession.deleteMany({
        where: { userId, ...(currentId ? { id: { not: currentId } } : {}) },
      });
    },
    async listPasskeys(userId) {
      return (await prisma.passkeyCredential.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
      })).map((row) => ({ ...row, transports: Array.isArray(row.transports) ? row.transports : [] })) as any;
    },
    async findPasskey(id) {
      const row = await prisma.passkeyCredential.findFirst({ where: { id, user: { status: 'active' } }, include: { user: true } });
      return row ? { ...row, transports: Array.isArray(row.transports) ? row.transports : [] } as any : null;
    },
    async createPasskey(input) {
      const row = await prisma.passkeyCredential.create({
        data: {
          id: input.id,
          userId: input.userId,
          name: input.name,
          publicKey: Buffer.from(input.publicKey),
          counter: input.counter,
          transports: input.transports,
          deviceType: input.deviceType,
          backedUp: input.backedUp,
        },
      });
      return { ...row, transports: Array.isArray(row.transports) ? row.transports : [] } as any;
    },
    async updatePasskeyCounter(userId, id, counter) {
      await prisma.passkeyCredential.updateMany({
        where: { userId, id },
        data: { counter, lastUsedAt: new Date() },
      });
    },
    async deletePasskey(userId, id) {
      await prisma.$transaction(async (tx) => {
        await lockUserManagement(tx);
        const user = await managementUser(tx, userId);
        if (user.isOwner) {
          const config = await tx.appConfig.findUnique({ where: { id: 1 } });
          const remaining = await tx.passkeyCredential.count({ where: { userId, id: { not: id }, lastUsedAt: { not: null } } });
          assertOwnerLogin(effectiveLoginMethods(config), ownerLoginAvailability(user, remaining));
        }
        await tx.passkeyCredential.deleteMany({ where: { userId, id } });
      });
    },
    async createWebAuthnChallenge(input) {
      return (await prisma.webAuthnChallenge.create({ data: input })) as any;
    },
    async consumeWebAuthnChallenge(id, type, userId) {
      const challenge = await prisma.webAuthnChallenge.findFirst({
        where: { id, type, userId, expiresAt: { gt: new Date() } },
      });
      if (!challenge) return null;
      const deleted = await prisma.webAuthnChallenge.deleteMany({ where: { id: challenge.id } });
      return deleted.count === 1 ? challenge as any : null;
    },
  };
}

async function lockSpaces(tx: Prisma.TransactionClient, userId: number) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(1313820240, ${userId}::int)::text`;
}

async function findActiveSpace(db: Prisma.TransactionClient, scope: SpaceScope, original = false) {
  const where = typeof scope === 'number'
    ? { userId: scope, ...(original ? { ordinal: 1 } : { isDefault: true }) }
    : { userId: scope.userId, id: scope.spaceId };
  return await db.space.findFirst({ where: { ...where, archivedAt: null, user: { status: 'active' } } }) as SpaceRecord | null;
}

async function activeSpaceContext(db: Prisma.TransactionClient, scope: SpaceScope) {
  const space = await findActiveSpace(db, scope, true);
  if (!space) throw spaceNotFound();
  return spaceContext(space);
}

async function quotaPolicy(tx: Prisma.TransactionClient, userId: number) {
  const user = await managementUser(tx, userId);
  if (user.status === 'disabled') throw spaceNotFound();
  const config = await tx.appConfig.findUnique({ where: { id: 1 }, select: { accessPolicy: true } });
  return { user, policy: (config?.accessPolicy as AccessPolicy | null | undefined) ?? defaultAccessPolicy() };
}

async function checkCapacity(tx: Prisma.TransactionClient, context: SpaceContext, increments: { folders?: number; bookmarks?: number; batch?: number }) {
  if (!increments.folders && !increments.bookmarks && !increments.batch) return;
  const { user, policy } = await quotaPolicy(tx, context.userId);
  if (increments.folders) assertQuota(user, policy, 'folders', await tx.folder.count({ where: context }), increments.folders);
  if (increments.bookmarks) assertQuota(user, policy, 'bookmarks', await tx.link.count({ where: { folder: context } }), increments.bookmarks);
  if (increments.batch) assertQuota(user, policy, 'batch', 0, increments.batch);
}

async function scopedFolder(tx: Prisma.TransactionClient, context: SpaceContext, id: number) {
  const folder = await tx.folder.findFirst({ where: { ...context, id } });
  if (!folder) throw Object.assign(new Error('Folder not found'), { statusCode: 404 });
  return folder;
}

async function validateParent(tx: Prisma.TransactionClient, context: SpaceContext, parentId: number, folderId?: number) {
  if (folderId === undefined) {
    await scopedFolder(tx, context, parentId);
    return;
  }
  const folders = await tx.folder.findMany({ where: context, select: { id: true, parentId: true } });
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const seen = new Set([folderId]);
  for (let id: number | null = parentId; id !== null; ) {
    const parent = byId.get(id);
    if (!parent || seen.has(id)) throw Object.assign(new Error('Invalid folder hierarchy'), { statusCode: 400 });
    seen.add(id);
    id = parent.parentId;
  }
}

async function savePrismaBookmark(tx: Prisma.TransactionClient, context: SpaceContext, input: BookmarkSaveInput) {
  let folder = input.folderId === undefined ? undefined : await scopedFolder(tx, context, input.folderId);
  if (!input.allowDuplicate) {
    const link = await tx.link.findFirst({ where: { folder: context, url: input.link.url }, orderBy: { id: 'asc' } });
    if (link) return { link: link as any, existing: true };
  }
  await checkCapacity(tx, context, { bookmarks: 1 });
  if (!folder) {
    folder = await tx.folder.findFirst({ where: { ...context, ...(input.folderName
      ? { name: input.folderName, parentId: null, isInbox: false } : { isInbox: true }) }, orderBy: { id: 'asc' } }) ?? undefined;
    if (!folder) {
      await checkCapacity(tx, context, { folders: 1 });
      folder = await tx.folder.create({ data: { ...context, name: input.folderName || '收件箱', visibility: 'private',
        isInbox: !input.folderName, sortOrder: 0 } });
    }
  }
  return { link: await tx.link.create({ data: { ...input.link, folderId: folder.id } }) as any, existing: false };
}

function toSiteCreate(site: SiteRecord) {
  return {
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
    settings: site.settings as any,
  };
}

function toSiteUpdate(input: Partial<SiteRecord>) {
  return prune({
    name: input.name,
    description: input.description,
    slug: input.slug,
    backgroundImage: input.backgroundImage,
    backgroundColor: input.backgroundColor,
    fontColor: input.fontColor,
    searchUrlTemplate: input.searchUrlTemplate,
    localSearchFirst: input.localSearchFirst,
    guestAccessEnabled: input.guestAccessEnabled,
    guestAccessPasswordHash: input.guestAccessPasswordHash,
    settings: input.settings,
  });
}

function prune<T extends Record<string, unknown>>(input: T) {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}

async function trashPrismaFolders(tx: Prisma.TransactionClient, context: SpaceContext, requestedIds: number[]) {
  const folders = await tx.folder.findMany({ where: context });
  assertOwnedIds(requestedIds, folders.filter((folder) => requestedIds.includes(folder.id)).map((folder) => folder.id), 'Folder');
  const roots = topLevelPrismaFolderIds(folders, requestedIds);
  for (const rootId of roots) {
    const root = folders.find((folder) => folder.id === rootId)!;
    const folderIds = collectPrismaFolderIds(folders, rootId);
    const links = await tx.link.findMany({ where: { folderId: { in: folderIds }, folder: context } });
    await tx.trashItem.create({
      data: {
        ...context,
        kind: root.parentId ? 'folder' : 'notab',
        entityId: root.id,
        label: root.name,
        payload: serializeTrashPayload({ folders: folders.filter((folder) => folderIds.includes(folder.id)), links }),
      },
    });
  }
  await tx.folder.deleteMany({ where: { ...context, id: { in: roots } } });
}

async function trashPrismaLinks(tx: Prisma.TransactionClient, context: SpaceContext, requestedIds: number[], batch = false) {
  const links = await tx.link.findMany({ where: { id: { in: requestedIds }, folder: context } });
  assertOwnedIds(requestedIds, links.map((link) => link.id), 'Link');
  if (batch) await checkCapacity(tx, context, { batch: requestedIds.length });
  await tx.trashItem.createMany({
    data: links.map((link) => ({
      ...context,
      kind: 'bookmark',
      entityId: link.id,
      label: link.name,
      payload: serializeTrashPayload({ link }),
    })),
  });
  await tx.link.deleteMany({ where: { id: { in: requestedIds }, folder: context } });
}

function topLevelPrismaFolderIds(folders: Array<{ id: number; parentId: number | null }>, requestedIds: number[]) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const selected = new Set(requestedIds.filter((id) => byId.has(id)));
  return [...selected].filter((id) => {
    let parentId = byId.get(id)?.parentId ?? null;
    while (parentId) {
      if (selected.has(parentId)) return false;
      parentId = byId.get(parentId)?.parentId ?? null;
    }
    return true;
  });
}

function collectPrismaFolderIds(folders: Array<{ id: number; parentId: number | null }>, rootId: number) {
  const ids = new Set([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const folder of folders) {
      if (folder.parentId && ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id);
        changed = true;
      }
    }
  }
  return [...ids];
}

function serializeTrashPayload(value: unknown) {
  return JSON.parse(JSON.stringify(value));
}

function revivePrismaFolders(value: unknown) {
  if (!Array.isArray(value)) throw Object.assign(new Error('Invalid trash snapshot'), { statusCode: 409 });
  return value.map((folder) => ({
    ...(folder as Record<string, unknown>),
    createdAt: new Date(String((folder as Record<string, unknown>).createdAt)),
    updatedAt: new Date(String((folder as Record<string, unknown>).updatedAt)),
  })) as Array<{ id: number; userId: number; spaceId?: number; isInbox?: boolean; parentId: number | null; createdAt: Date; updatedAt: Date }>;
}

function revivePrismaLinks(value: unknown) {
  if (!Array.isArray(value)) throw Object.assign(new Error('Invalid trash snapshot'), { statusCode: 409 });
  return value.map(revivePrismaLink);
}

function revivePrismaLink(value: unknown) {
  if (!value || typeof value !== 'object') throw Object.assign(new Error('Invalid trash snapshot'), { statusCode: 409 });
  const link = value as Record<string, unknown>;
  return {
    ...link,
    id: Number(link.id),
    folderId: Number(link.folderId),
    createdAt: new Date(String(link.createdAt)),
    updatedAt: new Date(String(link.updatedAt)),
    healthCheckedAt: link.healthCheckedAt ? new Date(String(link.healthCheckedAt)) : null,
  };
}

function orderFoldersForRestore<T extends { id: number; parentId: number | null }>(folders: T[]) {
  const pending = [...folders];
  const ordered: T[] = [];
  const ids = new Set(folders.map((folder) => folder.id));
  while (pending.length) {
    const index = pending.findIndex((folder) => !folder.parentId || !ids.has(folder.parentId) || ordered.some((item) => item.id === folder.parentId));
    if (index < 0) throw Object.assign(new Error('Invalid folder hierarchy in trash'), { statusCode: 409 });
    ordered.push(pending.splice(index, 1)[0]);
  }
  return ordered;
}

function assertExactIds(actual: number[], expected: number[]) {
  if (actual.length !== expected.length || new Set(actual).size !== actual.length) {
    throw Object.assign(new Error('Bookmark order changed; reload and try again'), { statusCode: 409 });
  }
  const expectedIds = new Set(expected);
  if (actual.some((id) => !expectedIds.has(id))) {
    throw Object.assign(new Error('Bookmark order changed; reload and try again'), { statusCode: 409 });
  }
}

function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}
