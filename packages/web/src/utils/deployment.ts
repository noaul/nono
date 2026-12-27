import type { AdminNotificationFeed } from '@/api/types';

export const isCloudflare = import.meta.env.VITE_DEPLOYMENT_TARGET === 'cloudflare';

export function visibleNotificationFeed(feed: AdminNotificationFeed): AdminNotificationFeed {
  if (!isCloudflare) return feed;
  const items = feed.items.filter(item => item.source !== 'links');
  // The unread total can include items beyond the bell's five-item preview.
  const hiddenUnread = feed.items.filter(item => item.source === 'links' && !item.read).length;
  return { ...feed, items, unreadCount: Math.max(0, feed.unreadCount - hiddenUnread) };
}
