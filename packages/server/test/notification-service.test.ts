import { describe, expect, it, vi } from 'vitest';
import { createNotificationService } from '../src/services/notification.service.js';

const now = new Date('2026-07-18T08:00:00.000Z');

function createPrisma(options: {
  links?: any[];
  states?: any[];
} = {}) {
  const queries = { links: [] as any[], states: [] as any[], upserts: [] as any[] };
  const prisma = {
    link: {
      findMany: vi.fn(async (query: any) => {
        queries.links.push(query);
        return options.links || [];
      }),
    },
    notificationState: {
      findMany: vi.fn(async (query: any) => {
        queries.states.push(query);
        return options.states || [];
      }),
      upsert: vi.fn(async (query: any) => {
        queries.upserts.push(query);
        return query.create;
      }),
    },
  };
  return { prisma: prisma as any, queries };
}

function createService(overrides: Record<string, unknown> = {}) {
  const { prisma, queries } = createPrisma(overrides as any);
  const nodeskReader = vi.fn(async () => ({ calendarEvents: [] }));
  const backupService = { list: vi.fn(async () => []) };
  const service = createNotificationService({
    prisma,
    nodeskReader,
    backupService: backupService as any,
    now: () => now,
    ...overrides,
  } as any);
  return { service, queries, nodeskReader, backupService };
}

describe('notification service', () => {
  it('scopes personal sources and state to the authenticated user', async () => {
    const link = {
      id: 31,
      name: 'Broken link',
      url: 'https://broken.example',
      healthStatus: 'broken',
      healthStatusCode: 503,
      healthReason: 'HTTP 503',
      healthFinalUrl: null,
      healthCheckedAt: now,
      folder: { name: 'Work', spaceId: 12 },
    };
    const { prisma, queries } = createPrisma({ links: [link] });
    const nodeskReader = vi.fn();
    const backupService = { list: vi.fn() };
    const service = createNotificationService({ prisma, nodeskReader, backupService: backupService as any, now: () => now } as any);

    const feed = await service.list({ id: 7, role: 'user' } as any);

    expect(queries.links[0].where).toMatchObject({ folder: { userId: 7, space: { archivedAt: null } } });
    expect(queries.links[0].where).toMatchObject({ healthCheckEnabled: true });
    expect(queries.states[0].where.userId).toBe(7);
    expect(feed.items.map((item) => item.source)).toEqual(expect.arrayContaining(['links']));
    expect(feed.items.find((item) => item.source === 'links')).toMatchObject({
      entityId: 31,
      spaceId: 12,
      targetUrl: 'https://broken.example',
      href: '/admin/links?spaceId=12&edit=31',
    });
    expect(nodeskReader).not.toHaveBeenCalled();
    expect(backupService.list).not.toHaveBeenCalled();
  });

  it('suppresses stale health alerts for local and private bookmarks', async () => {
    const { prisma } = createPrisma({
      links: [{
        id: 42,
        name: 'Local printer',
        url: 'http://192.168.223.1/',
        healthStatus: 'broken',
        healthStatusCode: null,
        healthReason: 'Target address is not public',
        healthFinalUrl: null,
        healthCheckedAt: now,
        folder: { name: 'Local' },
      }],
    });
    const service = createNotificationService({
      prisma,
      nodeskReader: vi.fn(),
      backupService: { list: vi.fn() } as any,
      now: () => now,
    } as any);

    const feed = await service.list({ id: 7, role: 'user' } as any);

    expect(feed.items).toEqual([]);
  });

  it('does not create notifications for redirected bookmarks', async () => {
    const { prisma, queries } = createPrisma({
      links: [{
        id: 43,
        name: 'Moved docs',
        url: 'https://docs.example/',
        healthStatus: 'redirected',
        healthStatusCode: 200,
        healthReason: null,
        healthFinalUrl: 'https://www.example.com/docs',
        healthCheckedAt: now,
        folder: { name: 'Docs' },
      }],
    });
    const service = createNotificationService({
      prisma,
      nodeskReader: vi.fn(),
      backupService: { list: vi.fn() } as any,
      now: () => now,
    } as any);

    const feed = await service.list({ id: 7, role: 'user' } as any);

    expect(queries.links[0].where.healthStatus.in).not.toContain('redirected');
    expect(feed.items).toEqual([]);
  });

  it('aggregates administrator schedules and stale backups', async () => {
    const { prisma } = createPrisma();
    const nodeskReader = vi.fn(async () => ({
      calendarEvents: [
        { id: 'today', date: '2026-07-18', time: '18:30', title: 'Publish notes', note: 'Final review' },
        { id: 'soon', date: '2026-07-21', title: 'Renew certificate' },
        { id: 'later', date: '2026-07-22', title: 'Outside window' },
      ],
    }));
    const backupService = {
      list: vi.fn(async () => [{ id: 'old', createdAt: '2026-07-12T08:00:00.000Z' }]),
    };
    const service = createNotificationService({ prisma, nodeskReader, backupService: backupService as any, now: () => now } as any);

    const feed = await service.list({ id: 1, role: 'admin', isOwner: true } as any);

    expect(feed.items.filter((item) => item.source === 'nodesk').map((item) => item.title)).toEqual(['Publish notes', 'Renew certificate']);
    // Planner events are per user, so the reader is asked for the signed-in administrator's events.
    expect(nodeskReader).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
    expect(feed.items.find((item) => item.source === 'backup')).toMatchObject({ severity: 'warning', href: '/nodesk/?settings=backups' });
  });

  it('treats stored read state of the retired Yumi source as unknown', async () => {
    const { service } = createService();
    await expect(service.markRead({ id: 1, role: 'admin', isOwner: true } as any, `yumi:${'a'.repeat(24)}`, true)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('filters the feed and mark-all operation to requested sources', async () => {
    const { prisma, queries } = createPrisma({
      links: [{
        id: 31,
        name: 'Broken link',
        url: 'https://broken.example',
        healthStatus: 'broken',
        healthStatusCode: 503,
        healthReason: 'HTTP 503',
        healthFinalUrl: null,
        healthCheckedAt: now,
        folder: { name: 'Work' },
      }],
    });
    const service = createNotificationService({
      prisma,
      nodeskReader: vi.fn(async () => ({
        calendarEvents: [{ id: 'today', date: '2026-07-18', time: '18:30', title: 'Publish notes' }],
      })),
      backupService: { list: vi.fn(async () => []) } as any,
      now: () => now,
    } as any);
    const user = { id: 1, role: 'admin', isOwner: true } as any;

    const feed = await service.list(user, { limit: 1, sources: ['nodesk'] });
    const updated = await service.markAllRead(user, { sources: ['nodesk'] });

    expect(feed.items.map((item) => item.source)).toEqual(['nodesk']);
    expect(feed.unreadCount).toBe(1);
    expect(feed.urgentUnreadCount).toBe(1);
    expect(updated).toBe(1);
    expect(queries.upserts).toHaveLength(1);
    expect(queries.upserts.every((query) => query.create.key.startsWith('nodesk:'))).toBe(true);
    expect(queries.links).toHaveLength(0);
  });

  it('reports the latest automatic backup failure to administrators', async () => {
    const { prisma } = createPrisma();
    const backupAutomationService = {
      get: vi.fn(async () => ({
        settings: { enabled: true, cadence: 'daily', hour: 3, weekday: 0, retentionDays: 30, maxBackups: 14 },
        status: {
          lastScheduledFor: 'daily:2026-07-18@03',
          lastStartedAt: '2026-07-18T03:00:00.000Z',
          lastCompletedAt: '2026-07-18T03:00:05.000Z',
          lastSuccessAt: '2026-07-17T03:00:05.000Z',
          lastFailureAt: '2026-07-18T03:00:05.000Z',
          lastError: 'pg_dump failed',
        },
      })),
    };
    const service = createNotificationService({
      prisma,
      nodeskReader: vi.fn(async () => ({ calendarEvents: [] })),
      backupService: { list: vi.fn(async () => [{ id: 'recent', createdAt: '2026-07-17T08:00:00.000Z' }]) } as any,
      backupAutomationService: backupAutomationService as any,
      now: () => now,
    } as any);

    const feed = await service.list({ id: 1, role: 'admin', isOwner: true } as any);

    expect(feed.items.find((item) => item.title === '自动备份失败')).toMatchObject({
      source: 'backup',
      severity: 'critical',
      description: 'pg_dump failed',
      href: '/nodesk/?settings=backups',
    });
  });

  it('uses the configured weekly cadence when deciding whether a backup is stale', async () => {
    const { prisma } = createPrisma();
    const service = createNotificationService({
      prisma,
      nodeskReader: vi.fn(async () => ({ calendarEvents: [] })),
      backupService: { list: vi.fn(async () => [{ id: 'weekly', createdAt: '2026-07-13T08:00:00.000Z' }]) } as any,
      backupAutomationService: {
        get: vi.fn(async () => ({
          settings: { enabled: true, cadence: 'weekly', hour: 3, weekday: 1, retentionDays: 30, maxBackups: 14 },
          status: { lastSuccessAt: '2026-07-13T08:00:00.000Z', lastFailureAt: null, lastError: null },
        })),
      } as any,
      now: () => now,
    } as any);

    const feed = await service.list({ id: 1, role: 'admin', isOwner: true } as any);
    expect(feed.items.filter((item) => item.source === 'backup')).toEqual([]);
  });

  it('falls back to the last successful run when the backup store cannot be listed', async () => {
    const { prisma } = createPrisma();
    const service = createNotificationService({
      prisma,
      nodeskReader: vi.fn(async () => ({ calendarEvents: [] })),
      backupService: { list: vi.fn(async () => { throw new Error('WebDAV unreachable'); }) } as any,
      backupAutomationService: {
        get: vi.fn(async () => ({
          settings: { enabled: true, cadence: 'daily', hour: 3, weekday: 0, retentionDays: 30, maxBackups: 14 },
          status: { lastSuccessAt: '2026-07-18T03:00:05.000Z', lastFailureAt: null, lastError: null },
        })),
      } as any,
      now: () => now,
    } as any);

    const feed = await service.list({ id: 1, role: 'admin', isOwner: true } as any);
    expect(feed.items.filter((item) => item.source === 'backup')).toEqual([]);
  });

  it('applies per-user read and dismissed state', async () => {
    const checkedAt = new Date('2026-07-18T07:00:00.000Z');
    const first = createService({
      links: [{
        id: 8,
        name: 'Timeout link',
        url: 'https://slow.example',
        healthStatus: 'timeout',
        healthStatusCode: null,
        healthReason: 'Timed out',
        healthFinalUrl: null,
        healthCheckedAt: checkedAt,
        folder: { name: 'Tools' },
      }],
    });
    const initial = await first.service.list({ id: 5, role: 'user' } as any);
    const key = initial.items[0].key;

    const { prisma } = createPrisma({ states: [{ key, readAt: now, dismissedAt: null }] });
    const readService = createNotificationService({
      prisma,
      nodeskReader: vi.fn(),
      backupService: { list: vi.fn() } as any,
      now: () => now,
    } as any);
    (prisma.link.findMany as any).mockResolvedValueOnce([{
      id: 8,
      name: 'Timeout link',
      url: 'https://slow.example',
      healthStatus: 'timeout',
      healthStatusCode: null,
      healthReason: 'Timed out',
      healthFinalUrl: null,
      healthCheckedAt: checkedAt,
      folder: { name: 'Tools' },
    }]);
    const readFeed = await readService.list({ id: 5, role: 'user' } as any);
    expect(readFeed.items[0].read).toBe(true);
    expect(readFeed.unreadCount).toBe(0);

    (prisma.notificationState.findMany as any).mockResolvedValueOnce([{ key, readAt: now, dismissedAt: now }]);
    const dismissedFeed = await readService.list({ id: 5, role: 'user' } as any);
    expect(dismissedFeed.items).toHaveLength(0);
  });

  it('marks only a current notification for the current user', async () => {
    const serviceSetup = createService({
      links: [{ id: 77, name: 'Example', url: 'https://broken.example/', healthStatus: 'broken',
        healthStatusCode: 503, healthCheckedAt: now, folder: { name: 'Tools' } }],
    });
    const feed = await serviceSetup.service.list({ id: 4, role: 'user' } as any);

    await serviceSetup.service.markRead({ id: 4, role: 'user' } as any, feed.items[0].key, true);

    expect(serviceSetup.queries.upserts[0]).toMatchObject({
      where: { userId_key: { userId: 4, key: feed.items[0].key } },
      update: { readAt: now },
      create: { userId: 4, key: feed.items[0].key, readAt: now },
    });
    await expect(serviceSetup.service.markRead({ id: 4, role: 'user' } as any, 'links:not-current', true)).rejects.toMatchObject({ statusCode: 404 });
  });
});
