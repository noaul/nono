<script setup lang="ts">
import { computed, onMounted, ref, type Component } from 'vue';
import type { MessageKey } from '@/locales';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bell,
  BookOpen,
  Bot,
  CheckCircle2,
  ExternalLink,
  Folder as FolderIcon,
  HardDrive,
  KeyRound,
  Layers,
  Link2,
  ListChecks,
  Lock,
  Plus,
  RefreshCw,
  Settings,
  Upload,
} from '@lucide/vue';
import { apiRequest } from '@/api/client';
import { useSpacesStore } from '@/stores/spaces';
import { spacePath } from '@/utils/spaceAddress';
import { isCloudflare } from '@/utils/deployment';
import { useAuthStore } from '@/stores/auth';
import type { Folder, Link } from '@/api/types';
import { useI18n } from '@/composables/useI18n';

const { t, locale } = useI18n();
const auth = useAuthStore();
const spaces = useSpacesStore();
const homeLink = computed(() => auth.user && spaces.activeSpace ? spacePath(auth.user.username, spaces.activeSpace) : '/');

type LoadState = 'idle' | 'loading' | 'ready' | 'error';
type AttentionTone = 'critical' | 'warning' | 'info' | 'ok' | 'muted';
type AttentionStatus = 'loading' | 'ready' | 'unavailable';
type AttentionFilter = 'all' | 'pending';

type OverviewBlock = { state: 'ok'; data: Record<string, unknown> } | { state: 'unavailable'; error?: string };

interface AdminOverviewPayload {
  generatedAt?: string;
  notifications?: unknown;
  links?: unknown;
  backup?: unknown;
}

interface AttentionCard {
  id: 'bookmarks' | 'notifications' | 'backup';
  title: string;
  badge: string;
  detail: string;
  cta: string;
  to: string;
  external: boolean;
  tone: AttentionTone;
  status: AttentionStatus;
  actionable: boolean;
  icon: Component;
}

const BOOKMARK_ISSUE_STATUSES = new Set(['broken', 'timeout', 'invalid']);

const folders = ref<Folder[]>([]);
const links = ref<Link[]>([]);
const overview = ref<AdminOverviewPayload | null>(null);

const foldersState = ref<LoadState>('loading');
const linksState = ref<LoadState>('loading');
const overviewState = ref<LoadState>(auth.isPlatformOwner ? 'loading' : 'idle');
const refreshing = ref(false);
const lastUpdatedAt = ref<string | null>(null);
const attentionFilter = ref<AttentionFilter>('all');

/** Monotonic request sequence so an older slow refresh never overwrites newer state. */
let loadSequence = 0;

const asRecord = (value: unknown): Record<string, unknown> => (
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
);

const positiveInt = (value: unknown): number => (
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
);

function readOverviewBlock(value: unknown): OverviewBlock {
  const entry = asRecord(value);
  return entry.state === 'ok'
    ? { state: 'ok', data: asRecord(entry.data) }
    : { state: 'unavailable', error: typeof entry.error === 'string' ? entry.error : undefined };
}

function formatTimeStamp(value: unknown): string {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return '';
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-US' : 'zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Shanghai',
  }).format(new Date(value));
}

function formatDateTimeStamp(value: unknown): string {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return '';
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-US' : 'zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Shanghai',
  }).format(new Date(value));
}

const notabCount = computed(() => folders.value.filter((folder) => !folder.parentId).length);
const contentFolders = computed(() => folders.value.filter((folder) => folder.parentId));
const lockedCount = computed(() => contentFolders.value.filter((folder) => folder.locked).length);
const averageLinksPerFolder = computed(() => (
  contentFolders.value.length ? Math.round((links.value.length / contentFolders.value.length) * 10) / 10 : 0
));

const foldersMetricDisplay = computed(() => {
  if (foldersState.value === 'loading') return '…';
  if (foldersState.value === 'error') return '—';
  return null;
});

const linksMetricDisplay = computed(() => {
  if (linksState.value === 'loading') return '…';
  if (linksState.value === 'error') return '—';
  return null;
});

const bookmarkHealthStats = computed(() => {
  let issues = 0;
  let unchecked = 0;
  for (const link of links.value) {
    if (link.healthCheckEnabled === false) continue;
    if (!link.healthStatus) {
      unchecked += 1;
      continue;
    }
    if (BOOKMARK_ISSUE_STATUSES.has(String(link.healthStatus))) {
      issues += 1;
    }
  }
  return { total: links.value.length, issues, unchecked };
});

const updatedLabel = computed(() => {
  const formatted = formatTimeStamp(lastUpdatedAt.value);
  return formatted ? t('dashboard.updatedAt', { time: formatted }) : '';
});

type CardTarget = Pick<AttentionCard, 'id' | 'title' | 'to' | 'external' | 'icon' | 'cta'>;

function pendingCard(target: CardTarget, loading: boolean): AttentionCard {
  const label = loading ? t('dashboard.loadingData') : t('dashboard.loadFailed');
  return {
    ...target, badge: label, detail: '', tone: 'muted',
    status: loading ? 'loading' : 'unavailable', actionable: false,
  };
}

function buildBookmarkAttentionCard(): AttentionCard {
  const target: CardTarget = {
    id: 'bookmarks', title: t('dashboard.cardBookmarksTitle'), to: '/dashboard/links#bookmark-tools',
    external: false, icon: Link2, cta: t('dashboard.cardBookmarksCtaManage'),
  };
  const overviewLinksBlock = auth.isPlatformOwner && overviewState.value === 'ready'
    ? readOverviewBlock(overview.value?.links)
    : null;
  const healthDisabled = spaces.activeSpace?.linkHealthCheckEnabled === false
    || (overviewLinksBlock?.state === 'ok' && overviewLinksBlock.data.healthCheckEnabled === false);
  if (healthDisabled) {
    return {
      ...target,
      badge: t('dashboard.cardBookmarksDisabledBadge'),
      detail: t('dashboard.cardBookmarksDisabledDetail'),
      tone: 'muted',
      status: 'ready',
      actionable: false,
    };
  }
  let stats = linksState.value === 'ready' ? bookmarkHealthStats.value : null;
  if (!stats && overviewLinksBlock?.state === 'ok') {
    stats = {
      total: positiveInt(overviewLinksBlock.data.total),
      unchecked: positiveInt(overviewLinksBlock.data.unchecked),
      issues: positiveInt(overviewLinksBlock.data.broken),
    };
  }
  if (!stats) return pendingCard(target, linksState.value === 'loading' || overviewState.value === 'loading');
  const { total, issues, unchecked } = stats;
  if (issues > 0) {
    return {
      ...target, badge: t('dashboard.cardBookmarksIssuesBadge', { count: issues }),
      detail: t('dashboard.cardBookmarksIssuesDetail', { count: issues }),
      cta: t('dashboard.cardBookmarksCtaIssues'), to: '/dashboard/links?health=issues#bookmark-tools',
      tone: 'warning', status: 'ready', actionable: true,
    };
  }
  return {
    ...target,
    badge: total ? t('dashboard.cardBookmarksCleanBadge') : t('dashboard.cardBookmarksEmptyBadge'),
    detail: !total ? t('dashboard.cardBookmarksEmpty') : unchecked
      ? t('dashboard.cardBookmarksNoIssuesUnchecked', { unchecked })
      : t('dashboard.cardBookmarksNoIssuesOverview', { total }),
    tone: 'ok', status: 'ready', actionable: false,
  };
}

function buildNotificationsAttentionCard(): AttentionCard {
  const title = t('dashboard.cardNotificationsTitle');
  const block = readOverviewBlock(overview.value?.notifications);
  if (block.state !== 'ok') {
    return pendingCard({
      id: 'notifications', title, icon: Bell, external: false,
      to: '/dashboard/notifications', cta: t('dashboard.cardNotificationsCtaOpen'),
    }, overviewState.value === 'loading');
  }
  const unread = positiveInt(block.data.unread);
  const urgent = positiveInt(block.data.urgent);
  if (urgent > 0) {
    return {
      id: 'notifications',
      title,
      badge: t('dashboard.cardNotificationsUrgentBadge', { count: urgent }),
      detail: t('dashboard.cardNotificationsUnreadUrgent', { unread, urgent }),
      cta: t('dashboard.cardNotificationsCtaOpen'),
      to: '/dashboard/notifications',
      external: false,
      tone: 'warning',
      status: 'ready',
      actionable: true,
      icon: Bell,
    };
  }
  if (unread > 0) {
    return {
      id: 'notifications',
      title,
      badge: t('dashboard.cardNotificationsUnreadBadge', { count: unread }),
      detail: t('dashboard.cardNotificationsUnreadOnly', { unread }),
      cta: t('dashboard.cardNotificationsCtaOpen'),
      to: '/dashboard/notifications',
      external: false,
      tone: 'info',
      status: 'ready',
      actionable: true,
      icon: Bell,
    };
  }
  return {
    id: 'notifications',
    title,
    badge: t('dashboard.cardNotificationsNoneBadge'),
    detail: t('dashboard.cardNotificationsNoneDetail'),
    cta: t('dashboard.cardNotificationsCtaOpen'),
    to: '/dashboard/notifications',
    external: false,
    tone: 'ok',
    status: 'ready',
    actionable: false,
    icon: Bell,
  };
}

function buildBackupAttentionCard(): AttentionCard {
  const title = t('dashboard.cardBackupTitle');
  const block = readOverviewBlock(overview.value?.backup);
  if (block.state !== 'ok') {
    return pendingCard({
      id: 'backup', title, icon: HardDrive, external: true,
      to: '/nodesk/?settings=backups', cta: t('dashboard.cardBackupCtaOpen'),
    }, overviewState.value === 'loading');
  }
  const enabled = Boolean(block.data.enabled);
  const lastSuccess = formatDateTimeStamp(block.data.lastSuccessAt);
  const failedAfterSuccess = typeof block.data.lastFailureAt === 'string'
    && (!block.data.lastSuccessAt || Date.parse(block.data.lastFailureAt) > Date.parse(String(block.data.lastSuccessAt)));
  const lastError = typeof block.data.lastError === 'string' ? block.data.lastError.trim() : '';

  if (failedAfterSuccess) {
    return {
      id: 'backup',
      title,
      badge: t('dashboard.cardBackupFailedBadge'),
      detail: lastError
        ? t('dashboard.cardBackupFailedDetail', { error: lastError })
        : t('dashboard.cardBackupFailedGeneric'),
      cta: t('dashboard.cardBackupCtaFix'),
      to: '/nodesk/?settings=backups',
      external: true,
      tone: 'critical',
      status: 'ready',
      actionable: true,
      icon: HardDrive,
    };
  }
  if (!enabled) {
    return {
      id: 'backup',
      title,
      badge: t('dashboard.cardBackupOffBadge'),
      detail: t('dashboard.cardBackupDisabledDetail'),
      cta: t('dashboard.cardBackupCtaOpen'),
      to: '/nodesk/?settings=backups',
      external: true,
      tone: 'warning',
      status: 'ready',
      actionable: true,
      icon: HardDrive,
    };
  }
  return {
    id: 'backup',
    title,
    badge: lastSuccess ? t('dashboard.cardBackupOkBadge') : t('dashboard.cardBackupPendingBadge'),
    detail: lastSuccess
      ? t('dashboard.cardBackupEnabledWithTime', { time: lastSuccess })
      : t('dashboard.cardBackupEnabledNoRun'),
    cta: t('dashboard.cardBackupCtaOpen'),
    to: '/nodesk/?settings=backups',
    external: true,
    tone: 'ok',
    status: 'ready',
    actionable: false,
    icon: HardDrive,
  };
}

const attentionCards = computed<AttentionCard[]>(() => {
  const cards: AttentionCard[] = isCloudflare ? [] : [buildBookmarkAttentionCard()];
  if (auth.isPlatformOwner) {
    cards.push(
      buildNotificationsAttentionCard(),
      buildBackupAttentionCard(),
    );
  }
  const rank = (card: AttentionCard) => {
    if (card.status === 'loading') return 4;
    if (card.status === 'unavailable') return 5;
    if (card.tone === 'critical') return 0;
    if (card.tone === 'warning') return 1;
    if (card.tone === 'info') return 2;
    return 3;
  };
  return cards
    .map((card, index) => ({ card, index }))
    .sort((a, b) => rank(a.card) - rank(b.card) || a.index - b.index)
    .map((entry) => entry.card);
});

const attentionCounts = computed(() => {
  const cards = attentionCards.value;
  return {
    critical: cards.filter((card) => card.status === 'ready' && card.tone === 'critical').length,
    warning: cards.filter((card) => card.status === 'ready' && card.tone === 'warning').length,
    actionable: cards.filter((card) => card.status === 'ready' && card.actionable).length,
    unavailable: cards.filter((card) => card.status === 'unavailable').length,
    loading: cards.filter((card) => card.status === 'loading').length,
    total: cards.length,
  };
});

const allUnavailable = computed(() => attentionCounts.value.unavailable === attentionCounts.value.total);
const visibleAttentionCards = computed(() => (
  attentionFilter.value === 'pending'
    ? attentionCards.value.filter((card) => card.status === 'ready' && card.actionable)
    : attentionCards.value
));

type Shortcut = { labelKey: MessageKey; detailKey: MessageKey; to: string; icon: Component };

const primaryShortcuts: Shortcut[] = [
  { labelKey: 'dashboard.aNewBookmark', detailKey: 'dashboard.aNewBookmarkHint', to: '/dashboard/links#new-bookmark', icon: Plus },
  { labelKey: 'dashboard.aImport', detailKey: 'dashboard.aImportHint', to: '/dashboard/import', icon: Upload },
  { labelKey: 'dashboard.aNotabs', detailKey: 'dashboard.aNotabsHint', to: '/dashboard/notabs', icon: Layers },
  { labelKey: 'dashboard.aFolders', detailKey: 'dashboard.aFoldersHint', to: '/dashboard/links#folder-management', icon: FolderIcon },
];

const toolShortcuts: Shortcut[] = [
  { labelKey: 'dashboard.aDuplicates', detailKey: 'dashboard.aDuplicatesHint', to: '/dashboard/links#bookmark-tools', icon: ListChecks },
  ...(isCloudflare ? [] : [{ labelKey: 'dashboard.aHealth', detailKey: 'dashboard.aHealthHint', to: '/dashboard/links#bookmark-tools', icon: Activity } satisfies Shortcut]),
  { labelKey: 'dashboard.aLlm', detailKey: 'dashboard.aLlmHint', to: '/dashboard/account#llm', icon: Bot },
  { labelKey: 'dashboard.aTokens', detailKey: 'dashboard.aTokensHint', to: '/dashboard/account#api-tokens', icon: KeyRound },
  { labelKey: 'dashboard.aNotifications', detailKey: 'dashboard.aNotificationsHint', to: '/dashboard/notifications', icon: Bell },
];

const appShortcuts = computed<Shortcut[]>(() => [
  { labelKey: 'dashboard.aNodesk', detailKey: 'dashboard.aNodeskHint', to: '/nodesk', icon: BookOpen },
]);

async function loadDashboard(isRefresh = false) {
  const sequence = ++loadSequence;
  const includeAdminOverview = auth.isPlatformOwner;
  if (isRefresh) {
    refreshing.value = true;
  } else {
    foldersState.value = 'loading';
    linksState.value = 'loading';
    overviewState.value = includeAdminOverview ? 'loading' : 'idle';
  }

  // Paint each source when it settles. A slow product overview must not delay local metrics.
  const loadList = async <T,>(url: string, apply: (value: T[]) => void, fail: () => void) => {
    try {
      const result = await apiRequest<T[]>(url);
      if (sequence !== loadSequence) return;
      if (Array.isArray(result)) apply(result);
      else fail();
    } catch {
      if (sequence === loadSequence) fail();
    }
  };
  const loadOverview = async () => {
    if (!includeAdminOverview) return;
    try {
      const result = await apiRequest<AdminOverviewPayload>('/api/admin/overview');
      if (sequence !== loadSequence || !auth.isPlatformOwner) return;
      if (!result || typeof result !== 'object') throw new Error('Invalid overview');
      overview.value = result;
      overviewState.value = 'ready';
      lastUpdatedAt.value = result.generatedAt || new Date().toISOString();
    } catch {
      if (sequence !== loadSequence) return;
      overview.value = null;
      overviewState.value = 'error';
      lastUpdatedAt.value = null;
    }
  };
  await Promise.all([
    loadList<Folder>('/api/admin/folders', value => {
      folders.value = value;
      foldersState.value = 'ready';
    }, () => { foldersState.value = 'error'; }),
    loadList<Link>('/api/admin/links', value => {
      links.value = value;
      linksState.value = 'ready';
    }, () => { linksState.value = 'error'; }),
    loadOverview(),
  ]);
  if (sequence !== loadSequence) return;
  if (!includeAdminOverview && (foldersState.value === 'ready' || linksState.value === 'ready')) {
    lastUpdatedAt.value = new Date().toISOString();
  }
  refreshing.value = false;
}

onMounted(() => {
  void loadDashboard(false);
});
</script>

<template>
  <div class="admin-page-stack dashboard-workbench">
    <header class="dashboard-overview-header">
      <div class="dashboard-overview-title">
        <h2>{{ t('dashboard.contentOverview') }}</h2>
        <span v-if="refreshing" class="dashboard-sync-meta" role="status">{{ t('dashboard.refreshing') }}</span>
        <span v-else-if="updatedLabel" class="dashboard-sync-meta">{{ updatedLabel }}</span>
      </div>
      <div class="dashboard-header-actions">
        <button
          type="button"
          class="button secondary dashboard-refresh-btn"
          :disabled="refreshing"
          :aria-busy="refreshing"
          @click="void loadDashboard(true)"
        >
          <RefreshCw :size="15" :class="{ 'is-spinning': refreshing }" />
          <span>{{ refreshing ? t('dashboard.refreshing') : t('dashboard.refresh') }}</span>
        </button>
        <a class="button secondary" :href="homeLink" target="_blank" rel="noreferrer"><ExternalLink :size="17" /> {{ t('dashboard.openHome') }}</a>
        <RouterLink class="button" to="/dashboard/site"><Settings :size="17" /> {{ t('dashboard.siteSettings') }}</RouterLink>
      </div>
    </header>

    <div class="ops-metric-grid" :aria-label="t('dashboard.contentOverview')">
      <RouterLink
        :aria-label="foldersState === 'ready' ? t('dashboard.notabCount', { count: notabCount }) : t('dashboard.loadFailedShort')"
        to="/dashboard/notabs"
        class="ops-metric-card metric-tone-green"
        :class="{ 'is-degraded': foldersState === 'error' }"
      >
        <span class="ops-metric-icon"><Layers :size="18" /></span>
        <span class="ops-metric-copy">
          <span>NoTab</span>
          <small>{{ foldersState === 'loading' ? t('dashboard.loadingData') : foldersState === 'error' ? t('dashboard.loadFailed') : t('dashboard.notabScope') }}</small>
        </span>
        <strong>{{ foldersMetricDisplay ?? notabCount }}</strong>
        <ArrowRight :size="16" />
      </RouterLink>

      <RouterLink
        :aria-label="foldersState === 'ready' ? t('dashboard.folderCount', { count: contentFolders.length }) : t('dashboard.loadFailedShort')"
        to="/dashboard/links#folder-management"
        class="ops-metric-card metric-tone-blue"
        :class="{ 'is-degraded': foldersState === 'error' }"
      >
        <span class="ops-metric-icon"><FolderIcon :size="20" /></span>
        <span class="ops-metric-copy">
          <span>{{ t('dashboard.folders') }}</span>
          <small>{{ foldersState === 'loading' ? t('dashboard.loadingData') : foldersState === 'error' ? t('dashboard.loadFailed') : t('dashboard.folderScope') }}</small>
        </span>
        <strong>{{ foldersMetricDisplay ?? contentFolders.length }}</strong>
        <ArrowRight :size="16" />
      </RouterLink>

      <RouterLink
        :aria-label="linksState === 'ready' ? t('dashboard.bookmarkCount', { count: links.length, average: averageLinksPerFolder }) : t('dashboard.loadFailedShort')"
        to="/dashboard/links"
        class="ops-metric-card metric-tone-amber"
        :class="{ 'is-degraded': linksState === 'error' }"
      >
        <span class="ops-metric-icon"><Link2 :size="18" /></span>
        <span class="ops-metric-copy">
          <span>{{ t('dashboard.bookmarks') }}</span>
          <small>{{ linksState === 'loading' ? t('dashboard.loadingData') : linksState === 'error' ? t('dashboard.loadFailed') : t('dashboard.bookmarkAverage', { average: averageLinksPerFolder }) }}</small>
        </span>
        <strong>{{ linksMetricDisplay ?? links.length }}</strong>
        <ArrowRight :size="16" />
      </RouterLink>

      <RouterLink
        :aria-label="foldersState === 'ready' ? t('dashboard.lockedCount', { count: lockedCount }) : t('dashboard.loadFailedShort')"
        to="/dashboard/links#folder-management"
        class="ops-metric-card metric-tone-rose"
        :class="{ 'is-degraded': foldersState === 'error' }"
      >
        <span class="ops-metric-icon"><Lock :size="18" /></span>
        <span class="ops-metric-copy">
          <span>{{ t('dashboard.lockedFolders') }}</span>
          <small>{{ foldersState === 'loading' ? t('dashboard.loadingData') : foldersState === 'error' ? t('dashboard.loadFailed') : t('dashboard.lockedScope') }}</small>
        </span>
        <strong>{{ foldersMetricDisplay ?? lockedCount }}</strong>
        <ArrowRight :size="16" />
      </RouterLink>
    </div>

    <section v-if="attentionCards.length" class="dashboard-attention-section" :aria-label="t('dashboard.attentionTitle')">
      <header class="dashboard-attention-head">
        <div class="dashboard-attention-title-group">
          <h2>{{ t('dashboard.attentionTitle') }}</h2>
          <div v-if="!allUnavailable" class="dashboard-attention-pills">
            <span v-if="attentionCounts.loading > 0" class="dashboard-status-pill is-muted">{{ t('dashboard.loadingData') }}</span>
            <template v-else>
              <span v-if="attentionCounts.critical > 0" class="dashboard-status-pill is-critical">{{ t('dashboard.summaryCritical', { count: attentionCounts.critical }) }}</span>
              <span v-if="attentionCounts.warning > 0" class="dashboard-status-pill is-warning">{{ t('dashboard.summaryWarning', { count: attentionCounts.warning }) }}</span>
              <span v-if="attentionCounts.unavailable > 0" class="dashboard-status-pill is-muted">{{ t('dashboard.summaryUnavailable', { count: attentionCounts.unavailable }) }}</span>
              <span
                v-if="attentionCounts.critical === 0 && attentionCounts.warning === 0 && attentionCounts.unavailable === 0"
                class="dashboard-status-pill is-ok"
              >
                {{ attentionCounts.actionable > 0 ? t('dashboard.summaryActionable', { count: attentionCounts.actionable }) : t('dashboard.summaryAllClear') }}
              </span>
            </template>
          </div>
        </div>

        <div v-if="attentionCards.length > 1 && !allUnavailable" class="dashboard-attention-tabs" role="group" :aria-label="t('dashboard.attentionTitle')">
          <button
            type="button"
            class="dashboard-filter-tab"
            :class="{ 'is-active': attentionFilter === 'pending' }"
            :aria-pressed="attentionFilter === 'pending'"
            @click="attentionFilter = 'pending'"
          >
            {{ t('dashboard.filterPending') }}
            <span class="dashboard-filter-count">{{ attentionCounts.actionable }}</span>
          </button>
          <button
            type="button"
            class="dashboard-filter-tab"
            :class="{ 'is-active': attentionFilter === 'all' }"
            :aria-pressed="attentionFilter === 'all'"
            @click="attentionFilter = 'all'"
          >
            {{ t('dashboard.filterAll') }}
            <span class="dashboard-filter-count">{{ attentionCounts.total }}</span>
          </button>
        </div>
      </header>

      <div v-if="allUnavailable" class="dashboard-degraded-note" role="status">
        <Activity :size="16" />
        <span>{{ t('dashboard.overviewDegraded') }}</span>
        <button type="button" class="dashboard-inline-retry" :disabled="refreshing" @click="void loadDashboard(true)">
          <RefreshCw :size="14" /> {{ t('dashboard.retry') }}
        </button>
      </div>

      <div v-else-if="visibleAttentionCards.length" class="dashboard-attention-grid" :class="{ 'is-single': visibleAttentionCards.length === 1 }">
        <template v-for="card in visibleAttentionCards" :key="card.id">
          <a
            v-if="card.external"
            class="dashboard-attention-card"
            :data-card-id="card.id"
            :data-tone="card.tone"
            :data-status="card.status"
            :href="card.to"
          >
            <span class="dashboard-attention-icon"><component :is="card.icon" :size="17" /></span>
            <span class="dashboard-attention-copy">
              <span class="dashboard-attention-row">
                <strong>{{ card.title }}</strong>
                <span class="dashboard-attention-badge" :class="`is-${card.tone}`">{{ card.badge }}</span>
              </span>
              <small v-if="card.detail">{{ card.detail }}</small>
            </span>
            <span class="dashboard-attention-cta">
              <span>{{ card.cta }}</span>
              <ExternalLink :size="14" />
            </span>
          </a>
          <RouterLink
            v-else
            class="dashboard-attention-card"
            :data-card-id="card.id"
            :data-tone="card.tone"
            :data-status="card.status"
            :to="card.to"
          >
            <span class="dashboard-attention-icon"><component :is="card.icon" :size="17" /></span>
            <span class="dashboard-attention-copy">
              <span class="dashboard-attention-row">
                <strong>{{ card.title }}</strong>
                <span class="dashboard-attention-badge" :class="`is-${card.tone}`">{{ card.badge }}</span>
              </span>
              <small v-if="card.detail">{{ card.detail }}</small>
            </span>
            <span class="dashboard-attention-cta">
              <span>{{ card.cta }}</span>
              <ArrowRight :size="14" />
            </span>
          </RouterLink>
        </template>
      </div>

      <div v-else class="dashboard-attention-empty" role="status">
        <template v-if="attentionCounts.loading > 0">
          <span>{{ t('dashboard.loadingData') }}</span>
        </template>
        <template v-else-if="attentionCounts.unavailable > 0">
          <AlertTriangle :size="16" />
          <span>{{ t('dashboard.pendingEmptyDegraded', { count: attentionCounts.unavailable }) }}</span>
          <button type="button" class="button secondary dashboard-empty-toggle" @click="attentionFilter = 'all'">{{ t('dashboard.showAllStatus') }}</button>
        </template>
        <template v-else>
          <CheckCircle2 :size="16" />
          <span>{{ t('dashboard.pendingEmptyClear') }}</span>
          <button type="button" class="button secondary dashboard-empty-toggle" @click="attentionFilter = 'all'">{{ t('dashboard.showAllStatus') }}</button>
        </template>
      </div>
    </section>

    <div class="dashboard-action-layout">
      <section class="dashboard-primary-section">
        <header class="dashboard-section-head">
          <h2>{{ t('dashboard.quickActions') }}</h2>
        </header>
        <div class="dashboard-primary-grid">
          <RouterLink v-for="shortcut in primaryShortcuts" :key="shortcut.to" class="dashboard-primary-action" :to="shortcut.to">
            <span class="dashboard-primary-icon"><component :is="shortcut.icon" :size="19" /></span>
            <span class="dashboard-action-copy">
              <strong>{{ t(shortcut.labelKey) }}</strong>
            </span>
            <ArrowRight :size="15" />
          </RouterLink>
        </div>
      </section>

      <aside class="dashboard-tools-column">
        <section class="dashboard-tool-section">
          <header class="dashboard-section-head">
            <h2>{{ t('dashboard.managementTools') }}</h2>
          </header>
          <div class="dashboard-tool-list">
            <RouterLink v-for="shortcut in toolShortcuts" :key="shortcut.to + shortcut.labelKey" class="dashboard-tool-link" :to="shortcut.to">
              <span class="dashboard-tool-icon"><component :is="shortcut.icon" :size="17" /></span>
              <span class="dashboard-action-copy">
                <strong>{{ t(shortcut.labelKey) }}</strong>
              </span>
              <ArrowRight :size="15" />
            </RouterLink>
          </div>
        </section>

        <section class="dashboard-tool-section">
          <header class="dashboard-section-head">
            <h2>{{ t('dashboard.connectedApps') }}</h2>
          </header>
          <div class="dashboard-tool-list">
            <a v-for="shortcut in appShortcuts" :key="shortcut.to" class="dashboard-tool-link" :href="shortcut.to">
              <span class="dashboard-tool-icon"><component :is="shortcut.icon" :size="17" /></span>
              <span class="dashboard-action-copy">
                <strong>{{ t(shortcut.labelKey) }}</strong>
              </span>
              <ExternalLink :size="15" />
            </a>
          </div>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.ops-metric-card strong,
.dashboard-primary-action strong,
.dashboard-tool-link strong,
.dashboard-attention-row strong,
.dashboard-section-head h2,
.dashboard-attention-head h2 {
  letter-spacing: 0;
}

.ops-metric-card strong,
.dashboard-sync-meta,
.dashboard-filter-count {
  font-variant-numeric: tabular-nums;
}

.ops-metric-card {
  border-radius: var(--ui-radius-lg);
}

.ops-metric-card:hover {
  background: color-mix(in srgb, var(--ui-accent-soft) 32%, var(--ui-surface));
  border-color: color-mix(in srgb, var(--ui-accent) 32%, transparent);
}

.ops-metric-card > svg:last-child,
.dashboard-primary-action > svg:last-child,
.dashboard-tool-link > svg:last-child,
.dashboard-attention-cta > svg {
  transition: transform var(--ui-dur-fast) var(--ui-ease), color var(--ui-dur-fast) var(--ui-ease);
}

.ops-metric-card:hover > svg:last-child,
.dashboard-primary-action:hover > svg:last-child,
.dashboard-tool-link:hover > svg:last-child,
.dashboard-attention-card:hover .dashboard-attention-cta > svg {
  color: var(--ui-accent);
  transform: translateX(2px);
}

.dashboard-attention-card,
.dashboard-primary-action {
  border-radius: var(--ui-radius-lg);
}

.dashboard-attention-card:hover,
.dashboard-primary-action:hover {
  background: color-mix(in srgb, var(--ui-accent-soft) 28%, var(--ui-surface));
  border-color: color-mix(in srgb, var(--ui-accent) 30%, transparent);
}

.dashboard-status-pill,
.dashboard-attention-badge {
  border: 1px solid transparent;
  font-variant-numeric: tabular-nums;
}

.dashboard-status-pill.is-ok,
.dashboard-attention-badge.is-ok {
  background: var(--ui-success-soft);
  border-color: color-mix(in srgb, var(--ui-success) 28%, transparent);
  color: var(--ui-success);
}

.dashboard-status-pill.is-warning,
.dashboard-attention-badge.is-warning {
  background: var(--ui-warning-soft);
  border-color: color-mix(in srgb, var(--ui-warning) 28%, transparent);
  color: var(--ui-warning);
}

.dashboard-status-pill.is-critical,
.dashboard-attention-badge.is-critical {
  background: var(--ui-danger-soft);
  border-color: color-mix(in srgb, var(--ui-danger) 28%, transparent);
  color: var(--ui-danger);
}

.dashboard-attention-badge.is-info {
  background: var(--ui-info-soft);
  border-color: color-mix(in srgb, var(--ui-info) 28%, transparent);
  color: var(--ui-info);
}

.dashboard-status-pill.is-muted,
.dashboard-attention-badge.is-muted {
  background: var(--ui-surface-sunken);
  border-color: var(--ui-border);
  color: var(--ui-text-muted);
}

.dashboard-primary-action,
.dashboard-tool-link,
.dashboard-attention-card,
.dashboard-action-copy,
.dashboard-attention-copy {
  min-width: 0;
}

.dashboard-action-copy strong,
.dashboard-action-copy small,
.dashboard-attention-copy strong,
.dashboard-attention-copy small {
  overflow-wrap: anywhere;
}
</style>
