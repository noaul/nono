import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import type { AppServices } from '../../types.js';
import { MemoryRepository, type FolderRecord, type FolderShareRecord, type LinkRecord, type Repository } from '../repository.js';
import type { SpaceContext, SpaceRecord } from '../space.service.js';

export class BookmarkToolError extends Error {
  constructor(readonly code: string, message: string, readonly choices?: Array<{ id: number; path: string[] }>) {
    super(message);
  }
}

export function toolError(error: unknown) {
  if (error instanceof BookmarkToolError) {
    return { code: error.code, message: error.message, ...(error.choices ? { choices: error.choices } : {}) };
  }
  if (error && typeof error === 'object') {
    if ('code' in error && error.code === 'QUOTA_EXCEEDED') {
      return { code: 'QUOTA_EXCEEDED', message: 'The authorized space has reached its quota for this operation.' };
    }
    if ('statusCode' in error && error.statusCode === 404) {
      return { code: 'NOT_FOUND', message: 'The requested resource is unavailable in the authorized space.' };
    }
  }
  return { code: 'OPERATION_FAILED', message: 'The bookmark operation could not be completed.' };
}

const pendingMemoryOperations = new WeakMap<Repository, Map<number, Promise<unknown>>>();

/** Run visibility checks, scoped repository writes and preview checks under the repository's space lock. */
export async function inGrantSpace<T>(
  services: AppServices, context: SpaceContext, work: (repo: Repository, space: SpaceRecord) => Promise<T>,
): Promise<T> {
  async function inScope(repo: Repository) {
    const space = await repo.getSpace(context);
    if (!space || space.archivedAt) throw new BookmarkToolError('SPACE_NOT_FOUND', 'The authorized space is unavailable.');
    return work(repo, space);
  }

  if (services.runInSpaceLock) {
    return services.runInSpaceLock(context, work);
  }

  if (services.repo instanceof MemoryRepository) {
    const repo = services.repo;
    let queue = pendingMemoryOperations.get(repo);
    if (!queue) {
      queue = new Map();
      pendingMemoryOperations.set(repo, queue);
    }
    const operation = (queue.get(context.userId) || Promise.resolve()).then(() => inScope(repo));
    const completion = operation.catch(() => {});
    queue.set(context.userId, completion);
    try {
      return await operation;
    } finally {
      if (queue.get(context.userId) === completion) queue.delete(context.userId);
    }
  }

  const { createPrismaRepository } = await import('../prisma.repository.js');
  return services.prisma.$transaction(async (tx) => {
    // Match lockSpaces in the Prisma repository, including ordinary folder and share mutations.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(1313820240, ${context.userId}::int)::text`;
    const client = new Proxy(tx, {
      get(target, property, receiver) {
        // Scoped repository methods open an interactive transaction. Reuse the held transaction.
        if (property === '$transaction') return (operation: (db: Prisma.TransactionClient) => unknown) => operation(tx);
        return Reflect.get(target, property, receiver);
      },
    }) as PrismaClient;
    return inScope(createPrismaRepository(client));
  });
}

function folderAccess(space: SpaceRecord, folders: FolderRecord[], shares: FolderShareRecord[], guestAccess: boolean) {
  const indexed = new Map(folders.map((row) => [row.id, row]));
  const shared = new Set(shares.filter((share) => !share.expiresAt || new Date(share.expiresAt).getTime() > Date.now()).map((share) => share.folderId));
  const unlocked = new Map<number, boolean>();

  function visible(id: number) {
    const walked = new Set<number>();
    let cursor: number | null = id;
    let allowed = true;
    while (cursor !== null) {
      const known = unlocked.get(cursor);
      if (known !== undefined) {
        allowed = known;
        break;
      }
      const folder = indexed.get(cursor);
      if (!folder || folder.passwordHash || walked.has(cursor)) {
        allowed = false;
        break;
      }
      walked.add(cursor);
      cursor = folder.parentId ?? null;
    }
    for (const key of walked) unlocked.set(key, allowed);
    return allowed;
  }

  function requireVisible(id: number) {
    const folder = indexed.get(id);
    if (!folder || !visible(id)) throw new BookmarkToolError('FOLDER_NOT_FOUND', 'Folder not found in the authorized space.');
    return folder;
  }

  function trail(id: number) {
    const path = [requireVisible(id)];
    for (let parent = path[0].parentId; parent != null; parent = indexed.get(parent)?.parentId) {
      path.push(indexed.get(parent)!);
    }
    return path.reverse();
  }

  function writable(id: number) {
    const branches = trail(id);
    const folder = branches.at(-1)!;
    const privateBranch = branches.some((row) => row.visibility === 'private' || row.isInbox);
    const inPublicNavigation = !privateBranch && (space.visibility === 'legacy' ||
      (space.visibility === 'public' && (guestAccess || branches.every((row) => row.visibility === 'public'))));
    if (folder.visibility === 'public' || inPublicNavigation || (!privateBranch && branches.some((row) => shared.has(row.id)))) {
      throw new BookmarkToolError('FOLDER_NOT_WRITABLE', 'Choose a folder that is private and unshared.');
    }
    return folder;
  }

  function matching(folderId?: number) {
    if (folderId === undefined) return folders.filter((folder) => visible(folder.id)).map((folder) => folder.id);
    requireVisible(folderId);
    const children = new Map<number, number[]>();
    for (const folder of folders) {
      if (folder.parentId == null || !visible(folder.id)) continue;
      const siblings = children.get(folder.parentId) || [];
      siblings.push(folder.id);
      children.set(folder.parentId, siblings);
    }
    const selected = [folderId];
    for (const id of selected) selected.push(...(children.get(id) || []));
    return selected;
  }

  function folderView(folder: FolderRecord) {
    return {
      id: folder.id,
      parentId: folder.parentId ?? null,
      name: folder.name,
      path: trail(folder.id).map((row) => row.name),
      isInbox: Boolean(folder.isInbox),
    };
  }

  function bookmarkView(link: LinkRecord) {
    return {
      id: link.id, folderId: link.folderId, name: link.name, url: link.url,
      description: link.description ?? null, tags: link.tags ?? [],
      path: trail(link.folderId).map((row) => row.name),
    };
  }

  return { visible, writable, matching, trail, folderView, bookmarkView };
}

export async function getFolderAccess(repo: Repository, space: SpaceRecord, writes = false) {
  const context = { userId: space.userId, spaceId: space.id };
  const folders = await repo.listFolders(context);
  const shares = writes ? await repo.listFolderShares(context) : [];
  const guestAccess = writes && space.visibility === 'public' && Boolean(space.ordinal === 1
    ? (await repo.getSite(space.userId))?.guestAccessEnabled : space.appearance.guestAccessEnabled);
  return { folders, access: folderAccess(space, folders, shares, guestAccess) };
}
