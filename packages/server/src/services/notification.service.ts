import { createHash } from 'node:crypto';
import type { PrismaClient } from '../generated/prisma/client.js';
import { DEFAULT_LOCALE, t, type Locale } from '../utils/i18n.js';
import type { AuthUser, DeploymentOptions } from '../types.js';
import type { BackupService } from './backup.service.js';
import type { BackupAutomationService, BackupAutomationSnapshot } from './backup-automation.service.js';
import { shouldSkipLinkHealthCheck } from './link-health.service.js';
import { isLinkHealthCheckEnabled } from '../utils/site-settings.js';

export type NotificationSource = 'nodesk' | 'links' | 'backup';
export type NotificationSeverity = 'info' | 'warning' | 'critical';

export interface NotificationItem {
  key: string;
  source: NotificationSource;
  severity: NotificationSeverity;
  title: string;
  description: string;
  href: string;
  occurredAt: string;
  dueAt: string | null;
  entityId?: number | null;
  spaceId?: number | null;
  entityType?: 'phone' | 'domain' | 'subscription' | null;
  targetUrl?: string | null;
  /** The bare entity name, so clients never have to parse it back out of `title`. */
  entityLabel?: string | null;
  renewalDate?: string | null;
  kind?: 'renewal' | 'certificate' | 'keepalive';
  read: boolean;
}

export interface NotificationFeed {
  items: NotificationItem[];
  unreadCount: number;
  urgentUnreadCount: number;
  generatedAt: string;
}

export interface NotificationService {
  list(user: AuthUser, options?: { limit?: number; sources?: NotificationSource[]; locale?: Locale }): Promise<NotificationFeed>;
  markRead(user: AuthUser, key: string, read: boolean): Promise<void>;
  markAllRead(user: AuthUser, options?: { sources?: NotificationSource[] }): Promise<number>;
  dismiss(user: AuthUser, key: string): Promise<void>;
}

export interface NotificationServiceOptions extends DeploymentOptions {
  prisma: PrismaClient;
  /** NoDesk content for the user: `calendarEvents` from the planner and the legacy site file. */
  nodeskReader: (user: AuthUser) => Promise<unknown>;
  backupService: Pick<BackupService, 'list'>;
  backupAutomationService?: Pick<BackupAutomationService, 'get'>;
  now?: () => Date;
  timeZone?: string;
  backupStaleHours?: number;
}

type RawNotification = Omit<NotificationItem, 'read'>;

export function createNotificationService(options: NotificationServiceOptions): NotificationService {
  const now = options.now || (() => new Date());
  const timeZone = options.timeZone || process.env.TZ || 'Asia/Shanghai';
  const backupStaleHours = options.backupStaleHours;

  async function collect(user: AuthUser, sources?: NotificationSource[], locale: Locale = DEFAULT_LOCALE): Promise<RawNotification[]> {
    const requested = sources?.length ? new Set(sources) : null;
    const includes = (source: NotificationSource) => !requested || requested.has(source);
    const links = options.deploymentTarget !== 'cloudflare' && includes('links')
      ? await collectLinkNotifications(options.prisma, user.id, now(), locale) : [];
    const globalCollectors: Array<Promise<RawNotification[]>> = [];
    if (user.isOwner) {
      if (includes('nodesk')) globalCollectors.push(collectNodeskNotifications(() => options.nodeskReader(user), now(), timeZone));
      if (includes('backup')) globalCollectors.push(collectBackupNotifications(options.backupService, options.backupAutomationService, now(), backupStaleHours, locale));
    }
    const global = (await Promise.all(globalCollectors)).flat();
    return [...links, ...global].sort(compareNotifications);
  }

  async function currentItem(user: AuthUser, key: string) {
    assertNotificationKey(key);
    const item = (await collect(user)).find((entry) => entry.key === key);
    if (!item) throw httpError(404, 'Notification not found');
    return item;
  }

  return {
    async list(user, listOptions = {}) {
      const generatedAt = now().toISOString();
      const rawItems = filterNotificationSources(await collect(user, listOptions.sources, listOptions.locale), listOptions.sources);
      const states = rawItems.length
        ? await options.prisma.notificationState.findMany({
            where: { userId: user.id, key: { in: rawItems.map((item) => item.key) } },
            select: { key: true, readAt: true, dismissedAt: true },
          })
        : [];
      const stateByKey = new Map(states.map((state) => [state.key, state]));
      const visible = rawItems
        .filter((item) => !stateByKey.get(item.key)?.dismissedAt)
        .map((item) => ({ ...item, read: Boolean(stateByKey.get(item.key)?.readAt) }));
      const limit = Math.max(1, Math.min(100, listOptions.limit || 50));
      return {
        items: visible.slice(0, limit),
        unreadCount: visible.filter((item) => !item.read).length,
        urgentUnreadCount: visible.filter((item) => !item.read && item.severity !== 'info').length,
        generatedAt,
      };
    },

    async markRead(user, key, read) {
      await currentItem(user, key);
      const readAt = read ? now() : null;
      await options.prisma.notificationState.upsert({
        where: { userId_key: { userId: user.id, key } },
        update: { readAt },
        create: { userId: user.id, key, readAt },
      });
    },

    async markAllRead(user, markOptions = {}) {
      const items = filterNotificationSources(await collect(user, markOptions.sources), markOptions.sources);
      const readAt = now();
      await Promise.all(items.map((item) => options.prisma.notificationState.upsert({
        where: { userId_key: { userId: user.id, key: item.key } },
        update: { readAt },
        create: { userId: user.id, key: item.key, readAt },
      })));
      return items.length;
    },

    async dismiss(user, key) {
      await currentItem(user, key);
      const dismissedAt = now();
      await options.prisma.notificationState.upsert({
        where: { userId_key: { userId: user.id, key } },
        update: { readAt: dismissedAt, dismissedAt },
        create: { userId: user.id, key, readAt: dismissedAt, dismissedAt },
      });
    },
  };
}

function filterNotificationSources(items: RawNotification[], sources?: NotificationSource[]) {
  if (!sources?.length) return items;
  const allowed = new Set(sources);
  return items.filter((item) => allowed.has(item.source));
}

async function collectLinkNotifications(prisma: PrismaClient, userId: number, fallbackNow: Date, locale: Locale): Promise<RawNotification[]> {
  const links = await prisma.link.findMany({
    where: {
      folder: { userId, space: { archivedAt: null } },
      healthCheckEnabled: true,
      healthStatus: { in: ['broken', 'timeout', 'invalid'] },
    },
    select: {
      id: true,
      name: true,
      url: true,
      healthStatus: true,
      healthStatusCode: true,
      healthReason: true,
      healthFinalUrl: true,
      healthCheckedAt: true,
      folder: { select: { name: true, spaceId: true, space: { select: { ordinal: true, appearance: true } } } },
    },
    orderBy: [{ healthCheckedAt: 'desc' }, { id: 'desc' }],
    take: 100,
  });
  let primarySiteSettings: Record<string, unknown> | null | undefined;
  const needsPrimarySite = links.some((link) => {
    const space = (link.folder as { space?: { ordinal?: number; appearance?: unknown } }).space;
    const appearanceSettings = asRecord(asRecord(space?.appearance)?.settings);
    return space?.ordinal === 1 && !isLinkHealthCheckEnabled(appearanceSettings);
  });
  if (needsPrimarySite && typeof (prisma as { site?: { findUnique?: unknown } }).site?.findUnique === 'function') {
    const site = await prisma.site.findUnique({ where: { userId }, select: { settings: true } });
    primarySiteSettings = asRecord(site?.settings);
  }
  return links.filter((link) => {
    if (link.healthStatus === 'redirected' || shouldSkipLinkHealthCheck(link.url)) return false;
    const space = (link.folder as { space?: { ordinal?: number; appearance?: unknown } }).space;
    if (!space) return true;
    const appearanceSettings = asRecord(asRecord(space.appearance)?.settings);
    const settings = space.ordinal === 1 ? (primarySiteSettings ?? appearanceSettings) : appearanceSettings;
    return isLinkHealthCheckEnabled(settings);
  }).map((link) => {
    const status = link.healthStatus || 'broken';
    const statusLabel = t(locale, status === 'timeout' ? 'linkTimeout' : status === 'invalid' ? 'linkInvalid' : 'linkBroken');
    const spaceId = typeof link.folder.spaceId === 'number' && link.folder.spaceId > 0 ? link.folder.spaceId : null;
    return {
      key: stableKey('links', `${link.id}:${status}`),
      source: 'links',
      severity: status === 'timeout' ? 'warning' : 'critical',
      title: t(locale, 'linkNotificationTitle', { name: link.name, status: statusLabel }),
      description: link.healthReason || (link.healthStatusCode ? `HTTP ${link.healthStatusCode}` : `${link.folder.name} · ${link.url}`),
      href: spaceId ? `/admin/links?spaceId=${spaceId}&edit=${link.id}` : `/admin/links?edit=${link.id}`,
      ...(spaceId !== null ? { spaceId } : {}),
      entityId: link.id,
      targetUrl: link.url,
      entityLabel: link.name,
      occurredAt: (link.healthCheckedAt || fallbackNow).toISOString(),
      dueAt: null,
    };
  });
}

async function collectNodeskNotifications(reader: () => Promise<unknown>, current: Date, timeZone: string): Promise<RawNotification[]> {
  const content = await reader().catch(() => null);
  const record = asRecord(content);
  const events = Array.isArray(record?.calendarEvents) ? record.calendarEvents : [];
  const today = dateKeyInTimeZone(current, timeZone);
  const lastDay = addDateDays(today, 3);
  return events.flatMap((value) => {
    const event = asRecord(value);
    const id = typeof event?.id === 'string' ? event.id.trim() : '';
    const date = typeof event?.date === 'string' ? event.date : '';
    const title = typeof event?.title === 'string' ? event.title.trim() : '';
    const time = typeof event?.time === 'string' && /^\d{2}:\d{2}$/.test(event.time) ? event.time : '';
    if (!id || !title || !isDateKey(date) || date < today || date > lastDay) return [];
    const note = typeof event?.note === 'string' ? event.note.trim() : '';
    const dueAt = `${date}T${time || '23:59'}:00`;
    return [{
      key: stableKey('nodesk', `${id}:${date}`),
      source: 'nodesk' as const,
      severity: date === today ? 'warning' as const : 'info' as const,
      title,
      description: [date, time, note].filter(Boolean).join(' · '),
      href: '/nodesk',
      occurredAt: dueAt,
      dueAt,
    }];
  });
}

async function collectBackupNotifications(
  service: Pick<BackupService, 'list'>,
  automationService: Pick<BackupAutomationService, 'get'> | undefined,
  current: Date,
  configuredStaleHours: number | undefined,
  locale: Locale,
): Promise<RawNotification[]> {
  const automation = await automationService?.get().catch(() => null) || null;
  const notifications = activeBackupFailure(automation, locale);
  // The store is remote (WebDAV); when it cannot be read, the last successful run still counts.
  const backups = await service.list().catch(() => {
    const lastSuccessAt = automation?.status.lastSuccessAt;
    return lastSuccessAt ? [{ id: `automation:${lastSuccessAt}`, createdAt: lastSuccessAt }] : [];
  });
  if (!backups.length) {
    notifications.push({
      key: stableKey('backup', 'missing'),
      source: 'backup',
      severity: 'critical',
      title: t(locale, 'noBackupYet'),
      description: t(locale, 'noBackupYetHint'),
      href: '/nodesk/?settings=backups',
      occurredAt: current.toISOString(),
      dueAt: null,
    });
    return notifications;
  }
  const latest = backups.reduce((left, right) => left.createdAt > right.createdAt ? left : right);
  const staleHours = configuredStaleHours ?? cadenceStaleHours(automation);
  const ageHours = (current.getTime() - new Date(latest.createdAt).getTime()) / 3_600_000;
  if (Number.isFinite(ageHours) && ageHours > staleHours) {
    notifications.push({
      key: stableKey('backup', `stale:${latest.id}`),
      source: 'backup',
      severity: 'warning',
      title: t(locale, 'backupStale'),
      description: t(locale, 'backupStaleHint', { date: latest.createdAt }),
      href: '/nodesk/?settings=backups',
      occurredAt: latest.createdAt,
      dueAt: null,
    });
  }
  return notifications;
}

function activeBackupFailure(automation: BackupAutomationSnapshot | null, locale: Locale): RawNotification[] {
  const failureAt = automation?.status.lastFailureAt;
  const successAt = automation?.status.lastSuccessAt;
  const error = automation?.status.lastError;
  if (!failureAt || !error || (successAt && successAt >= failureAt)) return [];
  return [{
    key: stableKey('backup', `failure:${failureAt}`),
    source: 'backup',
    severity: 'critical',
    title: t(locale, 'backupFailed'),
    description: error,
    href: '/nodesk/?settings=backups',
    occurredAt: failureAt,
    dueAt: null,
  }];
}

function cadenceStaleHours(automation: BackupAutomationSnapshot | null) {
  if (!automation?.settings.enabled) return 72;
  return automation.settings.cadence === 'weekly' ? 24 * 8 : 48;
}

function stableKey(source: NotificationSource, identity: string) {
  return `${source}:${createHash('sha256').update(identity).digest('hex').slice(0, 24)}`;
}

function assertNotificationKey(key: string) {
  // Stored read/dismiss state may still hold keys of retired sources (e.g. `yumi:`); they never match a live item.
  if (!/^(nodesk|links|backup):[a-f0-9]{24}$/.test(key)) throw httpError(404, 'Notification not found');
}

function compareNotifications(left: RawNotification, right: RawNotification) {
  const severity = { critical: 0, warning: 1, info: 2 };
  const severityDifference = severity[left.severity] - severity[right.severity];
  if (severityDifference) return severityDifference;
  if (left.dueAt && right.dueAt) return left.dueAt.localeCompare(right.dueAt);
  if (left.dueAt) return -1;
  if (right.dueAt) return 1;
  return right.occurredAt.localeCompare(left.occurredAt);
}

function dateKeyInTimeZone(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const value = (type: string) => parts.find((part) => part.type === type)?.value || '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

function addDateDays(date: string, days: number) {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(Date.UTC(year, month - 1, day + days));
  return value.toISOString().slice(0, 10);
}

function daysBetween(left: string, right: string) {
  return Math.round((Date.parse(`${right}T00:00:00Z`) - Date.parse(`${left}T00:00:00Z`)) / 86_400_000);
}

function isDateKey(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function httpError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}
