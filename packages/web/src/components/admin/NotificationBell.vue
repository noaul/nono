<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Bell, CheckCheck } from '@lucide/vue';
import { apiRequest, jsonBody } from '@/api/client';
import type { AdminNotification, AdminNotificationFeed } from '@/api/types';
import { useI18n } from '@/composables/useI18n';
import { visibleNotificationFeed } from '@/utils/deployment';

const { t } = useI18n();

const open = ref(false);
const isLoading = ref(false);
const feed = ref<AdminNotificationFeed>({ items: [], unreadCount: 0, generatedAt: '' });
const root = ref<HTMLElement | null>(null);
const badgeLabel = computed(() => feed.value.unreadCount > 99 ? '99+' : String(feed.value.unreadCount));

let reloadQueued = false;

async function load() {
  // A change announced while a request is in flight may not be in its response: refresh once more after it.
  if (isLoading.value) {
    reloadQueued = true;
    return;
  }
  isLoading.value = true;
  try {
    feed.value = visibleNotificationFeed(await apiRequest<AdminNotificationFeed>('/api/admin/notifications?limit=5'));
  } catch {
    feed.value = { items: [], unreadCount: 0, generatedAt: '' };
  } finally {
    isLoading.value = false;
  }
  if (reloadQueued) {
    reloadQueued = false;
    await load();
  }
}

function onDocumentClick(event: MouseEvent) {
  if (open.value && root.value && event.target instanceof Node && !root.value.contains(event.target)) open.value = false;
}

function openPanel() {
  open.value = !open.value;
  if (open.value) void load();
}

function resolveInternalHref(href: string, spaceId?: number | null) {
  const normalized = /^\/admin\/(?:site|notabs|folders|add-bookmark|links|bookmarks|import|automation|trash|notifications|account|llm|tokens)(?:[/?#]|$)/.test(href)
    ? `/dashboard${href.slice('/admin'.length)}`
    : href;
  if (typeof spaceId === 'number' && spaceId > 0 && /^\/dashboard\/links(?:[/?#]|$)/.test(normalized)) {
    const url = new URL(normalized, 'http://nono.local');
    if (!url.searchParams.has('spaceId')) url.searchParams.set('spaceId', String(spaceId));
    return `${url.pathname}${url.search}${url.hash}`;
  }
  return normalized;
}

function isSpaRoute(item: AdminNotification) {
  return item.href.startsWith('/dashboard') || item.href.startsWith('/admin');
}

function markRead(item: AdminNotification) {
  if (item.read) return;
  item.read = true;
  feed.value.unreadCount = Math.max(0, feed.value.unreadCount - 1);
  void apiRequest(`/api/admin/notifications/${encodeURIComponent(item.key)}/read`, {
    method: 'PUT',
    body: jsonBody({ read: true }),
  }).catch(() => undefined);
}

onMounted(() => {
  void load();
  document.addEventListener('click', onDocumentClick);
  window.addEventListener('nono:notifications-changed', load);
});

onBeforeUnmount(() => {
  document.removeEventListener('click', onDocumentClick);
  window.removeEventListener('nono:notifications-changed', load);
});
</script>

<template>
  <div ref="root" class="notification-bell">
    <button
      class="notification-bell-button"
      type="button"
      :aria-label="t('ui.notifications')"
      aria-haspopup="dialog"
      :aria-expanded="open"
      @click="openPanel"
    >
      <Bell :size="16" />
      <span v-if="feed.unreadCount" class="notification-badge">{{ badgeLabel }}</span>
    </button>

    <section v-if="open" class="notification-popover" :aria-label="t('ui.recentNotifications')">
      <header>
        <strong>{{ t('ui.notifications') }}</strong>
        <span v-if="feed.unreadCount">{{ t('ui.unread', { count: feed.unreadCount }) }}</span>
      </header>
      <div v-if="isLoading && !feed.items.length" class="notification-popover-empty">{{ t('ui.reading') }}</div>
      <div v-else-if="!feed.items.length" class="notification-popover-empty">{{ t('ui.noNotifications') }}</div>
      <div v-else class="notification-preview-list">
        <template v-for="item in feed.items" :key="item.key">
          <RouterLink
            v-if="isSpaRoute(item)"
            class="notification-preview-item"
            :class="{ 'is-unread': !item.read }"
            :to="resolveInternalHref(item.href, item.spaceId)"
            @click="markRead(item); open = false"
          >
            <i :class="`severity-${item.severity}`" aria-hidden="true"></i>
            <span><strong>{{ item.title }}</strong><small>{{ item.description }}</small></span>
          </RouterLink>
          <a
            v-else
            class="notification-preview-item"
            :class="{ 'is-unread': !item.read }"
            :href="item.href"
            target="_blank"
            rel="noreferrer"
            @click="markRead(item); open = false"
          >
            <i :class="`severity-${item.severity}`" aria-hidden="true"></i>
            <span><strong>{{ item.title }}</strong><small>{{ item.description }}</small></span>
          </a>
        </template>
      </div>
      <RouterLink class="notification-popover-footer" to="/dashboard/notifications" @click="open = false">
        <CheckCheck :size="15" /> {{ t('ui.viewAll') }}
      </RouterLink>
    </section>
  </div>
</template>

<style scoped>
.notification-bell { position: relative; }

.notification-bell-button {
  align-items: center;
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text-muted);
  cursor: pointer;
  display: inline-flex;
  height: var(--ui-icon-btn);
  justify-content: center;
  padding: 0;
  position: relative;
  transition: background-color var(--ui-dur-fast) var(--ui-ease), border-color var(--ui-dur-fast) var(--ui-ease), color var(--ui-dur-fast) var(--ui-ease);
  width: var(--ui-icon-btn);
}

.notification-bell-button:hover,
.notification-bell-button:focus-visible {
  background: var(--ui-nav-hover);
  border-color: var(--ui-border-strong);
  color: var(--ui-text);
  outline: none;
}

.notification-badge {
  align-items: center;
  background: var(--ui-danger);
  border: 2px solid var(--ui-surface);
  border-radius: 999px;
  color: var(--ui-surface);
  display: inline-flex;
  font-size: 9px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  height: 17px;
  justify-content: center;
  min-width: 17px;
  padding: 0 3px;
  position: absolute;
  right: -5px;
  top: -5px;
}

.notification-popover {
  background: var(--ui-surface-raised);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-lg);
  box-shadow: var(--ui-shadow-md);
  overflow: hidden;
  position: absolute;
  right: 0;
  top: calc(100% + 8px);
  width: min(360px, calc(100vw - 24px));
  z-index: 90;
}

.notification-popover header {
  align-items: center;
  border-bottom: 1px solid var(--ui-border);
  display: flex;
  justify-content: space-between;
  min-height: 44px;
  padding: 0 14px;
}

.notification-popover header strong { color: var(--ui-text); font-size: 13.5px; font-weight: 600; }
.notification-popover header span { color: var(--ui-text-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.notification-preview-list { display: grid; gap: 2px; max-height: 330px; overflow-y: auto; padding: 6px; }

.notification-preview-item {
  align-items: flex-start;
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text);
  display: grid;
  gap: 10px;
  grid-template-columns: 8px minmax(0, 1fr);
  padding: 9px 10px;
  text-decoration: none;
  transition: background-color var(--ui-dur-fast) var(--ui-ease);
}

.notification-preview-item.is-unread {
  background: color-mix(in srgb, var(--ui-accent-soft) 45%, transparent);
}

.notification-preview-item:hover { background: var(--ui-surface-sunken); }
.notification-preview-item > i { border-radius: 50%; height: 7px; margin-top: 5px; width: 7px; }
.notification-preview-item > i.severity-critical { background: var(--ui-danger); }
.notification-preview-item > i.severity-warning { background: var(--ui-warning); }
.notification-preview-item > i.severity-info { background: var(--ui-success); }
.notification-preview-item > span { display: grid; gap: 3px; min-width: 0; }
.notification-preview-item strong { font-size: 13px; font-weight: 500; line-height: 1.35; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.notification-preview-item.is-unread strong { font-weight: 600; }
.notification-preview-item small { color: var(--ui-text-muted); font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.notification-popover-empty { color: var(--ui-text-muted); font-size: 13px; padding: 34px 14px; text-align: center; }

.notification-popover-footer {
  align-items: center;
  border-top: 1px solid var(--ui-border);
  color: var(--ui-text);
  display: flex;
  font-size: 12.5px;
  font-weight: 500;
  gap: 7px;
  justify-content: center;
  min-height: 40px;
  text-decoration: none;
  transition: background-color var(--ui-dur-fast) var(--ui-ease), color var(--ui-dur-fast) var(--ui-ease);
}

.notification-popover-footer:hover {
  background: var(--ui-surface-sunken);
  color: var(--ui-accent);
}
</style>
