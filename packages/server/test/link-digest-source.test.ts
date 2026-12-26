import { describe, expect, it } from 'vitest';
import { MemoryRepository } from '../src/services/repository.js';
import { listBrokenLinks } from '../src/services/link-health.service.js';

describe('broken links for the weekly digest', () => {
  it('lists failed, still-monitored links newest check first with their folder', async () => {
    const repo = new MemoryRepository(false);
    const user = await repo.createUser({ username: 'u', email: 'u@x', displayName: 'U', passwordHash: 'x', role: 'admin' });
    const folder = await repo.createFolder({ userId: user.id, name: 'Reading', sortOrder: 0 });
    const make = (name: string, extra: Record<string, unknown>) => repo.createLink({ folderId: folder.id, name, url: `https://${name}.example/`, sortOrder: 0, ...extra });
    await make('ok', { healthStatus: 'ok', healthCheckedAt: new Date('2026-10-01') });
    await make('older', { healthStatus: 'broken', healthStatusCode: 404, healthCheckedAt: new Date('2026-10-01') });
    await make('newer', { healthStatus: 'timeout', healthCheckedAt: new Date('2026-10-03') });
    await make('muted', { healthStatus: 'broken', healthCheckEnabled: false, healthCheckedAt: new Date('2026-10-03') });

    // Off by default until explicitly enabled in site settings.
    expect(await listBrokenLinks(repo, user.id)).toEqual([]);

    await repo.updateSite(user.id, { settings: { linkHealthCheck: { enabled: true } } });
    expect(await listBrokenLinks(repo, user.id)).toEqual([
      { name: 'newer', url: 'https://newer.example/', status: '检测超时', statusCode: null, folderName: 'Reading', spaceName: 'U' },
      { name: 'older', url: 'https://older.example/', status: '访问异常', statusCode: 404, folderName: 'Reading', spaceName: 'U' },
    ]);
  });

  it('aggregates broken links across all active spaces, skips archived spaces and disabled accounts, and tolerates concurrent space archiving', async () => {
    const repo = new MemoryRepository(false);
    const user = await repo.createUser({
      username: 'multi',
      email: 'multi@x',
      displayName: 'Personal',
      passwordHash: 'x',
      role: 'user',
      membership: 'vip',
    });
    const initial = (await repo.getInitialSpace(user.id))!;
    const work = await repo.createSpace(user.id, { name: 'Work', slug: 'work' });
    await repo.updateSite(user.id, { settings: { linkHealthCheck: { enabled: true } } });
    await repo.updateSpaceAppearance({ userId: user.id, spaceId: work.id }, { settings: { linkHealthCheck: { enabled: true } } });
    const folderA = await repo.createFolder({ userId: user.id, spaceId: initial.id, name: 'Home', sortOrder: 0 });
    const folderB = await repo.createFolder({ userId: user.id, spaceId: work.id, name: 'Docs', sortOrder: 0 });
    await repo.createLink({ folderId: folderA.id, name: 'Broken A', url: 'https://a.example/', sortOrder: 0, healthStatus: 'broken', healthStatusCode: 404, healthCheckedAt: new Date('2026-10-01') });
    await repo.createLink({ folderId: folderB.id, name: 'Broken B', url: 'https://b.example/', sortOrder: 0, healthStatus: 'broken', healthStatusCode: 500, healthCheckedAt: new Date('2026-10-02') });

    expect(await listBrokenLinks(repo, user.id)).toEqual([
      { name: 'Broken B', url: 'https://b.example/', status: '访问异常', statusCode: 500, folderName: 'Docs', spaceName: 'Work' },
      { name: 'Broken A', url: 'https://a.example/', status: '访问异常', statusCode: 404, folderName: 'Home', spaceName: 'Personal' },
    ]);

    await repo.updateSpace({ userId: user.id, spaceId: work.id }, { makeDefault: true });
    await repo.updateSpace({ userId: user.id, spaceId: initial.id }, { archived: true });

    expect(await listBrokenLinks(repo, user.id)).toEqual([
      { name: 'Broken B', url: 'https://b.example/', status: '访问异常', statusCode: 500, folderName: 'Docs', spaceName: 'Work' },
    ]);

    await repo.updateUser(user.id, { status: 'disabled' });
    expect(await listBrokenLinks(repo, user.id)).toEqual([]);
  });
});
