import { describe, expect, it, vi } from 'vitest';
import { createPrismaRepository } from '../src/services/prisma.repository.js';

describe('Prisma repository batch deletion', () => {
	it('increments bookmark usage without allowing cross-user writes', async () => {
		const prisma = {
      space: { findFirst: vi.fn().mockResolvedValue({ id: 9, userId: 7 }) },
			link: {
				updateMany: vi.fn().mockResolvedValue({ count: 1 }),
			},
		};
		const repo = createPrismaRepository(prisma as never);

		await expect(repo.recordLinkClick(7, 21)).resolves.toBe(true);
		expect(prisma.link.updateMany).toHaveBeenCalledWith({
			where: { id: 21, folder: { userId: 7, spaceId: 9, space: { archivedAt: null, user: { status: 'active' } } } },
			data: { clickCount: { increment: 1 }, lastClickedAt: expect.any(Date) },
		});
	});

  it('serializes first-admin initialization with a PostgreSQL transaction lock', async () => {
    const events: string[] = [];
    const created = { id: 1, username: 'owner', role: 'admin' };
    const transaction = {
      $queryRawUnsafe: vi.fn().mockImplementation(async () => events.push('lock')),
      user: {
        findMany: vi.fn().mockImplementation(async () => {
          events.push('read');
          return [];
        }),
        create: vi.fn().mockImplementation(async () => {
          events.push('create');
          return created;
        }),
      },
      site: { findFirst: vi.fn() },
      space: { findFirst: vi.fn() },
      appConfig: {
        upsert: vi.fn().mockResolvedValue({ id: 1, initializedAt: null }),
        update: vi.fn().mockImplementation(async () => events.push('mark-initialized')),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (operation: (client: typeof transaction) => unknown) => operation(transaction)),
    };
    const repo = createPrismaRepository(prisma as never);

    await expect(repo.initializeAdmin({
      username: 'owner',
      email: 'owner@nono.test',
      displayName: 'Owner',
      passwordHash: 'hash',
      role: 'admin',
    })).resolves.toBe(created);

    expect(events).toEqual(['lock', 'read', 'create', 'mark-initialized']);
    expect(transaction.$queryRawUnsafe).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(1313820239)::text');
    expect(transaction.appConfig.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { initializedAt: expect.any(Date) } });
  });

  it('does not delete the last administrator inside the identity transaction lock', async () => {
    const transaction = {
      $queryRawUnsafe: vi.fn(),
      user: {
        findUnique: vi.fn().mockResolvedValue({ id: 7, role: 'admin' }),
        count: vi.fn().mockResolvedValue(1),
        delete: vi.fn(),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (operation: (client: typeof transaction) => unknown) => operation(transaction)),
    };
    const repo = createPrismaRepository(prisma as never);

    await expect(repo.deleteUser(7)).rejects.toMatchObject({ statusCode: 409 });
    expect(transaction.$queryRawUnsafe).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(1313820239)::text');
    expect(transaction.user.delete).not.toHaveBeenCalled();
  });

  it('does not delete the last administrator from the in-memory repository', async () => {
    const { MemoryRepository } = await import('../src/services/repository.js');
    const memory = new MemoryRepository(false);
    await memory.initializeAdmin({
      username: 'owner',
      email: 'owner@nono.test',
      displayName: 'Owner',
      passwordHash: 'hash',
      role: 'admin',
    });

    await expect(memory.deleteUser(1)).rejects.toMatchObject({ statusCode: 409 });
    expect((await memory.findUserById(1))?.role).toBe('admin');
  });

  it('rejects a missing folder before writing trash records', async () => {
    const transaction = {
      $queryRaw: vi.fn(),
      space: { findFirst: vi.fn().mockResolvedValue({ id: 9, userId: 7 }) },
      user: { findUnique: vi.fn().mockResolvedValue({ id: 7, role: 'user' }) },
      appConfig: { findUnique: vi.fn() },
      folder: {
        findMany: vi.fn().mockResolvedValue([]),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      link: { findMany: vi.fn().mockResolvedValue([]) },
      trashItem: { create: vi.fn() },
    };
    const prisma = { ...transaction, $transaction: vi.fn(async (operation: (client: typeof transaction) => unknown) => operation(transaction)) };
    const repo = createPrismaRepository(prisma as never);

    await expect(repo.deleteFolder({ userId: 7, spaceId: 9 }, 168)).rejects.toMatchObject({ statusCode: 404 });
    expect(transaction.folder.findMany).toHaveBeenCalledWith({ where: { userId: 7, spaceId: 9 } });
    expect(transaction.trashItem.create).not.toHaveBeenCalled();
    expect(transaction.folder.deleteMany).not.toHaveBeenCalled();
  });

  it('deletes selected folder roots within the current user', async () => {
    const trashCreate = vi.fn().mockResolvedValue({});
    const transaction = {
      $queryRaw: vi.fn(),
      space: { findFirst: vi.fn().mockResolvedValue({ id: 9, userId: 7 }) },
      user: { findUnique: vi.fn().mockResolvedValue({ id: 7, role: 'user' }) },
      appConfig: { findUnique: vi.fn() },
      folder: {
        findMany: vi.fn().mockResolvedValue([
          { id: 12, userId: 7, parentId: null, name: 'One' },
          { id: 18, userId: 7, parentId: null, name: 'Two' },
        ]),
        deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
      link: { findMany: vi.fn().mockResolvedValue([]) },
      trashItem: { create: trashCreate },
    };
    const prisma = { ...transaction, $transaction: vi.fn(async (operation: (client: typeof transaction) => unknown) => operation(transaction)) };
    const repo = createPrismaRepository(prisma as never);

    await repo.deleteFolders(7, [12, 18]);

    expect(transaction.trashItem.create).toHaveBeenCalledTimes(2);
    expect(transaction.folder.deleteMany).toHaveBeenCalledWith({ where: { userId: 7, spaceId: 9, id: { in: [12, 18] } } });
  });

  it('snapshots bookmarks before deleting a folder tree without retired tables', async () => {
    const transaction = {
      $queryRaw: vi.fn(),
      space: { findFirst: vi.fn().mockResolvedValue({ id: 9, userId: 7 }) },
      user: { findUnique: vi.fn().mockResolvedValue({ id: 7, role: 'user' }) },
      appConfig: { findUnique: vi.fn() },
      folder: {
        findMany: vi.fn().mockResolvedValue([
          { id: 12, userId: 7, parentId: null, name: 'Inbox' },
        ]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      link: {
        findMany: vi.fn().mockResolvedValue([
          { id: 21, folderId: 12, name: 'Article', url: 'https://example.com/a' },
        ]),
      },
      trashItem: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma = { ...transaction, $transaction: vi.fn(async (operation: (client: typeof transaction) => unknown) => operation(transaction)) };
    const repo = createPrismaRepository(prisma as never);

    await repo.deleteFolder(7, 12);

    expect(transaction.trashItem.create.mock.calls[0][0].data.payload).toMatchObject({
      links: [{ id: 21, folderId: 12, name: 'Article', url: 'https://example.com/a' }],
    });
  });

  it('deletes selected links only when their folder belongs to the current user', async () => {
    const transaction = {
      $queryRaw: vi.fn(),
      space: { findFirst: vi.fn().mockResolvedValue({ id: 9, userId: 7 }) },
      user: { findUnique: vi.fn().mockResolvedValue({ id: 7, role: 'user' }) },
      appConfig: { findUnique: vi.fn() },
      link: {
        findMany: vi.fn().mockResolvedValue([
          { id: 21, folderId: 5, name: 'One' },
          { id: 34, folderId: 5, name: 'Two' },
        ]),
        deleteMany: vi.fn().mockResolvedValue({ count: 2 }),
      },
      trashItem: { createMany: vi.fn().mockResolvedValue({ count: 2 }) },
    };
    const prisma = { ...transaction, $transaction: vi.fn(async (operation: (client: typeof transaction) => unknown) => operation(transaction)) };
    const repo = createPrismaRepository(prisma as never);

    await repo.deleteLinks(7, [21, 34]);


    expect(transaction.link.findMany).toHaveBeenCalledWith({ where: { id: { in: [21, 34] }, folder: { userId: 7, spaceId: 9 } } });
    // 一次 createMany 承载全部回收站记录，而不是每条链接一次 create。
    expect(transaction.trashItem.createMany).toHaveBeenCalledTimes(1);
    expect(transaction.trashItem.createMany.mock.calls[0][0].data).toMatchObject([
      { userId: 7, kind: 'bookmark', entityId: 21, label: 'One' },
      { userId: 7, kind: 'bookmark', entityId: 34, label: 'Two' },
    ]);
    expect(transaction.link.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [21, 34] }, folder: { userId: 7, spaceId: 9 } } });
  });
});
