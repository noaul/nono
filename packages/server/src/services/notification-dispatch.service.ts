import type { PrismaClient } from '../generated/prisma/client.js';
import type { AuthUser, DeploymentOptions } from '../types.js';
import {
  acceptsSeverity,
  deliverToChannel,
  type ChannelDeliveryDeps,
  type ChannelMessage,
  type StoredChannel,
} from './notification-channels.service.js';
import type { NotificationItem, NotificationService } from './notification.service.js';

/** Stop retrying a notification on a channel after this many failed pushes. */
export const MAX_DELIVERY_ATTEMPTS = 3;
const DIGEST_LINE_LIMIT = 20;
const LINK_DIGEST_LINE_LIMIT = 30;
/** Weekly broken-link digests go out on Monday at 09:00 Asia/Shanghai (UTC+8, no daylight saving). */
const LINK_DIGEST_WEEKDAY = 1;
const LINK_DIGEST_HOUR = 9;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

export interface BrokenLink {
  name: string;
  url: string;
  status: string;
  statusCode?: number | null;
  folderName?: string | null;
  spaceName?: string | null;
}

/** The most recent digest slot at or before `now`, as a UTC instant. */
export function linkDigestSlot(now: Date) {
  const local = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  const daysSince = (local.getUTCDay() - LINK_DIGEST_WEEKDAY + 7) % 7;
  const slot = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - daysSince, LINK_DIGEST_HOUR) - SHANGHAI_OFFSET_MS;
  return new Date(slot > now.getTime() ? slot - 7 * 86_400_000 : slot);
}

export interface ChannelResult {
  channelId: number;
  name: string;
  ok: boolean;
  skipped?: boolean;
  error?: string;
}

export interface NotificationDispatcherOptions extends DeploymentOptions {
  prisma: PrismaClient;
  notificationService: Pick<NotificationService, 'list'>;
  delivery: ChannelDeliveryDeps;
  /** Absolute origin used to turn in-app links into clickable URLs in pushed messages. */
  publicUrl?: string | null;
  /** Links of a user whose last health check failed; feeds the weekly digest. */
  listBrokenLinks?: (userId: number) => Promise<BrokenLink[]>;
  now?: () => Date;
}

export interface NotificationDispatcher {
  dispatchUser(user: AuthUser): Promise<{ sent: number; failed: number }>;
  runDue(): Promise<void>;
  /** Sends each opted-in channel the digest for the current weekly slot, once. */
  runLinkDigests(): Promise<void>;
  sendLinkDigest(channel: StoredChannel, user: Pick<AuthUser, 'id' | 'role' | 'isOwner'>): Promise<ChannelResult>;
  test(channel: StoredChannel, user: Pick<AuthUser, 'role' | 'isOwner'>): Promise<ChannelResult>;
}

export function createNotificationDispatcher(options: NotificationDispatcherOptions): NotificationDispatcher {
  const { prisma } = options;
  const cloudflare = options.deploymentTarget === 'cloudflare';
  const now = options.now || (() => new Date());
  const publicUrl = (options.publicUrl || '').replace(/\/+$/, '');

  async function send(channel: StoredChannel, user: Pick<AuthUser, 'role' | 'isOwner'>, message: ChannelMessage): Promise<ChannelResult> {
    if (cloudflare && channel.type === 'email') {
      return { channelId: channel.id, name: channel.name, ok: false, skipped: true, error: 'Email is unavailable on Cloudflare' };
    }
    try {
      await deliverToChannel(options.delivery, channel, message, { allowPrivateHosts: user.isOwner === true });
      await prisma.notificationChannel.update({ where: { id: channel.id }, data: { lastSuccessAt: now(), lastError: null } });
      return { channelId: channel.id, name: channel.name, ok: true };
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 500) : 'Delivery failed';
      await prisma.notificationChannel.update({ where: { id: channel.id }, data: { lastError: reason } });
      return { channelId: channel.id, name: channel.name, ok: false, error: reason };
    }
  }

  async function record(channel: StoredChannel, key: string, source: string, title: string, result: ChannelResult) {
    await prisma.notificationDelivery.upsert({
      where: { channelId_key: { channelId: channel.id, key } },
      create: { userId: channel.userId, channelId: channel.id, key, source, title: title.slice(0, 300), status: result.ok ? 'sent' : 'failed', error: result.error ?? null },
      update: { status: result.ok ? 'sent' : 'failed', error: result.error ?? null, attempts: { increment: 1 } },
    });
  }

  function absolute(href: string) {
    if (!href || /^https?:\/\//i.test(href) || !publicUrl) return href;
    return `${publicUrl}${href.startsWith('/') ? '' : '/'}${href}`;
  }

  function digest(items: NotificationItem[]): ChannelMessage {
    const critical = items.filter((item) => item.severity === 'critical').length;
    const lines = items.slice(0, DIGEST_LINE_LIMIT).map((item) => {
      // Link to the place where the item is fixed (bookmark editor, renewal form), not the broken URL itself.
      const link = absolute(item.href || item.targetUrl || '');
      return [`• ${item.title}`, item.description ? `  ${item.description}` : '', link ? `  ${link}` : ''].filter(Boolean).join('\n');
    });
    if (items.length > DIGEST_LINE_LIMIT) lines.push(`…以及另外 ${items.length - DIGEST_LINE_LIMIT} 条，请在 NoDesk 通知中心查看。`);
    return {
      subject: critical ? `[NoNo] ${items.length} 条新通知（${critical} 条紧急）` : `[NoNo] ${items.length} 条新通知`,
      text: lines.join('\n\n'),
    };
  }

  function linkDigest(links: BrokenLink[]): ChannelMessage {
    const lines = links.slice(0, LINK_DIGEST_LINE_LIMIT).map((link) => {
      const status = [link.status, link.statusCode ? `HTTP ${link.statusCode}` : ''].filter(Boolean).join(' · ');
      const location = [link.spaceName ? `空间：${link.spaceName}` : '', link.folderName ? `文件夹：${link.folderName}` : ''].filter(Boolean).join(' · ');
      return [`• ${link.name}（${status}）`, `  ${link.url}`, location ? `  ${location}` : ''].filter(Boolean).join('\n');
    });
    if (links.length > LINK_DIGEST_LINE_LIMIT) lines.push(`…以及另外 ${links.length - LINK_DIGEST_LINE_LIMIT} 个。`);
    const manage = absolute('/admin/links#bookmark-tools');
    return {
      subject: `[NoNo] 失效链接周报：${links.length} 个链接无法访问`,
      text: [`以下书签在最近一次健康检查中无法访问：`, ...lines, manage ? `在书签管理里修复或删除：${manage}` : ''].filter(Boolean).join('\n\n'),
    };
  }

  async function sendLinkDigest(channel: StoredChannel, user: Pick<AuthUser, 'id' | 'role' | 'isOwner'>): Promise<ChannelResult> {
    if (cloudflare) return { channelId: channel.id, name: channel.name, ok: false, skipped: true, error: 'Link digests are unavailable on Cloudflare' };
    const links = options.listBrokenLinks ? await options.listBrokenLinks(user.id) : [];
    if (!links.length) return { channelId: channel.id, name: channel.name, ok: true, skipped: true };
    return send(channel, user, linkDigest(links));
  }

  async function dispatchUser(user: AuthUser) {
    const enabled = await prisma.notificationChannel.findMany({ where: { userId: user.id, enabled: true }, orderBy: { id: 'asc' } });
    const channels = cloudflare ? enabled.filter(channel => channel.type !== 'email') : enabled;
    if (!channels.length) return { sent: 0, failed: 0 };
    const feed = await options.notificationService.list(user, { limit: 100 });
    const candidates = feed.items.filter((item) => !item.read && !(cloudflare && item.source === 'links'));
    if (!candidates.length) return { sent: 0, failed: 0 };

    const previous = await prisma.notificationDelivery.findMany({
      where: { channelId: { in: channels.map((channel) => channel.id) }, key: { in: candidates.map((item) => item.key) } },
      select: { channelId: true, key: true, status: true, attempts: true },
    });
    const done = new Set(previous
      .filter((entry) => entry.status === 'sent' || entry.attempts >= MAX_DELIVERY_ATTEMPTS)
      .map((entry) => `${entry.channelId}:${entry.key}`));

    let sent = 0;
    let failed = 0;
    for (const channel of channels) {
      // A channel on the weekly digest gets broken links only through that digest.
      const pending = candidates.filter((item) => (
        acceptsSeverity(channel, item.severity)
        && !(channel.linkDigest && item.source === 'links')
        && !done.has(`${channel.id}:${item.key}`)
      ));
      if (!pending.length) continue;
      const result = await send(channel, user, digest(pending));
      for (const item of pending) await record(channel, item.key, item.source, item.title, result);
      if (result.ok) sent += pending.length;
      else failed += pending.length;
    }
    return { sent, failed };
  }

  return {
    dispatchUser,
    sendLinkDigest,

    async runLinkDigests() {
      if (cloudflare) return;
      const slot = linkDigestSlot(now());
      const key = `links-digest:${slot.toISOString()}`;
      // Channels created after the slot wait for the next one instead of getting last week's digest.
      const channels = await prisma.notificationChannel.findMany({ where: { enabled: true, linkDigest: true }, orderBy: { id: 'asc' } });
      if (!channels.length) return;
      const previous = await prisma.notificationDelivery.findMany({
        where: { channelId: { in: channels.map((channel) => channel.id) }, key },
        select: { channelId: true, status: true, attempts: true },
      });
      const done = new Set(previous.filter((entry) => entry.status === 'sent' || entry.attempts >= MAX_DELIVERY_ATTEMPTS).map((entry) => entry.channelId));
      for (const channel of channels) {
        if (done.has(channel.id) || channel.createdAt > slot) continue;
        const user = await prisma.user.findUnique({ where: { id: channel.userId }, select: { id: true, role: true, isOwner: true, status: true } });
        if (!user || user.status === 'disabled') continue;
        const result = await sendLinkDigest(channel, user as Pick<AuthUser, 'id' | 'role' | 'isOwner'>);
        // An empty week is recorded too, so links breaking mid-week wait for the next Monday.
        await record(channel, key, 'links', result.skipped ? '失效链接周报（无失效链接）' : '失效链接周报', result);
      }
    },

    async runDue() {
      const owners = await prisma.notificationChannel.findMany({ where: { enabled: true }, distinct: ['userId'], select: { userId: true } });
      for (const { userId } of owners) {
        const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, username: true, email: true, displayName: true, role: true, isOwner: true, status: true } });
        if (user && user.status !== 'disabled') await dispatchUser(user as AuthUser);
      }
    },

    async test(channel, user) {
      return send(channel, user, {
        subject: '[NoNo] 测试通知',
        text: `这是一条来自 NoDesk 通知中心的测试消息，渠道“${channel.name}”可以正常接收通知。`,
      });
    },
  };
}
