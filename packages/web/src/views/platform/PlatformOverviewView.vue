<script setup lang="ts">
import { computed, onMounted, ref, type Component } from 'vue';
import {
  ArrowRight,
  Crown,
  KeyRound,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  UserPlus,
  Users,
  UsersRound,
} from '@lucide/vue';
import { apiRequest } from '@/api/client';
import AdminStateBanner from '@/components/admin/AdminStateBanner.vue';
import type {
  AccessPolicyPayload,
  AdminConfig,
  AuditLogEntry,
  AuditLogPage,
  ManagedUser,
  PlatformPermission,
} from '@/api/types';
import { useAuthStore } from '@/stores/auth';
import { useI18n } from '@/composables/useI18n';
import type { MessageKey } from '@/locales';
import { formatShanghaiDateTime } from '@/utils/dateTime';

const { t, locale } = useI18n();
const auth = useAuthStore();

const users = ref<ManagedUser[]>([]);
const policy = ref<AccessPolicyPayload | null>(null);
const config = ref<AdminConfig | null>(null);
const recentAudit = ref<AuditLogEntry[]>([]);
const loading = ref(true);
const error = ref('');

const activeUsersCount = computed(() => users.value.filter((u) => u.status !== 'disabled').length);
const disabledUsersCount = computed(() => users.value.filter((u) => u.status === 'disabled').length);
const vipCount = computed(() => users.value.filter((u) => u.membership === 'vip').length);
const adminCount = computed(() => users.value.filter((u) => u.role === 'admin').length);

type QuickLink = {
  to: string;
  labelKey: MessageKey;
  icon: Component;
  permission?: PlatformPermission;
  ownerOnly?: boolean;
};

const quickLinks = computed<QuickLink[]>(() => {
  const all: QuickLink[] = [
    { to: '/admin/users', labelKey: 'platform.navUsers', icon: Users, permission: 'users:read' },
    { to: '/admin/groups', labelKey: 'platform.navGroups', icon: UsersRound, permission: 'users:read' },
    { to: '/admin/plans', labelKey: 'platform.navPlans', icon: Crown, permission: 'users:read' },
    { to: '/admin/attributes', labelKey: 'platform.navAttributes', icon: SlidersHorizontal, permission: 'users:read' },
    { to: '/admin/permissions', labelKey: 'platform.navPermissions', icon: ShieldCheck, permission: 'users:read' },
    { to: '/admin/registration', labelKey: 'platform.navRegistration', icon: UserPlus, ownerOnly: true },
    { to: '/admin/login', labelKey: 'platform.navLoginPolicy', icon: KeyRound, ownerOnly: true },
    { to: '/admin/audit', labelKey: 'admin.navAudit', icon: ScrollText, permission: 'audit:read' },
  ];
  return all.filter((item) => (
    item.ownerOnly ? auth.isPlatformOwner : item.permission ? auth.hasPlatformPermission(item.permission) : true
  ));
});

async function load() {
  loading.value = true;
  error.value = '';
  const tasks: Promise<void>[] = [];
  if (auth.hasPlatformPermission('users:read')) {
    tasks.push(
      apiRequest<ManagedUser[]>('/api/admin/users').then((data) => { users.value = data; }),
      apiRequest<AccessPolicyPayload>('/api/admin/permissions').then((data) => { policy.value = data; }),
    );
  }
  if (auth.isPlatformOwner) {
    tasks.push(
      apiRequest<AdminConfig>('/api/admin/config').then((data) => { config.value = data; }),
    );
  }
  if (auth.hasPlatformPermission('audit:read')) {
    tasks.push(
      apiRequest<AuditLogPage>('/api/admin/audit?page=1&pageSize=5').then((data) => { recentAudit.value = data.items; }),
    );
  }
  try {
    await Promise.all(tasks);
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.loadFailed');
  } finally {
    loading.value = false;
  }
}

function formatTime(value: string) {
  return formatShanghaiDateTime(value, locale.value === 'en' ? 'en-US' : 'zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

onMounted(() => { void load(); });
</script>

<template>
  <div class="admin-page-stack platform-overview" data-testid="platform-overview">
    <AdminStateBanner v-if="error" :message="error" tone="error" />

    <div class="platform-overview-head">
      <span v-if="!auth.isPlatformOwner" class="platform-role-note">
        {{ auth.hasPlatformPermission('users:manage') ? t('platform.delegatedHint') : t('platform.ownerOnlyHint') }}
      </span>
      <button type="button" class="button secondary compact" :disabled="loading" @click="void load()">
        <RefreshCw :size="15" /> {{ t('dashboard.refresh') }}
      </button>
    </div>

    <div class="ops-metric-grid" data-testid="platform-metrics">
      <RouterLink v-if="auth.hasPlatformPermission('users:read')" to="/admin/users" class="ops-metric-card metric-tone-blue">
        <span class="ops-metric-icon"><Users :size="18" /></span>
        <span class="ops-metric-copy">
          <span>{{ t('platform.overviewUsers') }}</span>
          <small>{{ loading ? t('dashboard.loadingData') : t('platform.overviewUsersDetail', { active: activeUsersCount, disabled: disabledUsersCount }) }}</small>
        </span>
        <strong>{{ loading ? '…' : users.length }}</strong>
        <ArrowRight :size="16" />
      </RouterLink>

      <RouterLink v-if="auth.hasPlatformPermission('users:read')" to="/admin/plans" class="ops-metric-card metric-tone-amber">
        <span class="ops-metric-icon"><Crown :size="18" /></span>
        <span class="ops-metric-copy">
          <span>{{ t('platform.overviewVip') }}</span>
          <small>{{ loading ? t('dashboard.loadingData') : t('platform.overviewVipDetail', { admins: adminCount }) }}</small>
        </span>
        <strong>{{ loading ? '…' : vipCount }}</strong>
        <ArrowRight :size="16" />
      </RouterLink>

      <RouterLink v-if="auth.hasPlatformPermission('users:read')" to="/admin/groups" class="ops-metric-card metric-tone-green">
        <span class="ops-metric-icon"><UsersRound :size="18" /></span>
        <span class="ops-metric-copy">
          <span>{{ t('platform.overviewGroups') }}</span>
          <small>{{ loading ? t('dashboard.loadingData') : t('platform.overviewGroupsDetail', { attrs: policy?.attributes.length ?? 0 }) }}</small>
        </span>
        <strong>{{ loading ? '…' : (policy?.groups.length ?? 0) }}</strong>
        <ArrowRight :size="16" />
      </RouterLink>

      <RouterLink v-if="auth.isPlatformOwner" to="/admin/registration" class="ops-metric-card metric-tone-rose">
        <span class="ops-metric-icon"><UserPlus :size="18" /></span>
        <span class="ops-metric-copy">
          <span>{{ t('platform.overviewRegistration') }}</span>
          <small>{{ loading ? t('dashboard.loadingData') : config?.allowRegistration ? t('platform.registrationOpen') : t('platform.registrationClosed') }}</small>
        </span>
        <strong>{{ loading ? '…' : config?.allowRegistration ? 'ON' : 'OFF' }}</strong>
        <ArrowRight :size="16" />
      </RouterLink>
    </div>

    <div class="platform-overview-grid">
      <section class="admin-card admin-section">
        <header class="admin-section-head">
          <h2>{{ t('platform.overviewQuickLinks') }}</h2>
        </header>
        <div class="platform-quick-grid">
          <RouterLink v-for="link in quickLinks" :key="link.to" class="platform-quick-link" :to="link.to">
            <component :is="link.icon" :size="16" />
            <span>{{ t(link.labelKey) }}</span>
            <ArrowRight :size="14" />
          </RouterLink>
        </div>
      </section>

      <section v-if="auth.hasPlatformPermission('audit:read')" class="admin-card admin-section">
        <header class="admin-section-head">
          <h2>{{ t('platform.overviewRecentAudit') }}</h2>
          <RouterLink class="text-button" to="/admin/audit">{{ t('ui.viewAll') }}</RouterLink>
        </header>
        <div v-if="!recentAudit.length" class="platform-empty-hint">{{ t('platform.overviewNoAudit') }}</div>
        <ul v-else class="platform-audit-list">
          <li v-for="item in recentAudit" :key="item.id">
            <strong>{{ item.actorUsername }}</strong>
            <span>{{ item.action }} · {{ item.resourceLabel || item.resourceType }}</span>
            <time :datetime="item.createdAt">{{ formatTime(item.createdAt) }}</time>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>

<style scoped>
.platform-overview-head {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  justify-content: flex-end;
}

.platform-role-note {
  color: var(--ui-text-muted);
  font-size: 12px;
  margin-right: auto;
}

.platform-overview :deep(.ops-metric-card strong) {
  font-variant-numeric: tabular-nums;
}

.platform-overview-grid {
  display: grid;
  gap: var(--ui-space-4);
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
}

.platform-quick-grid {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
}

.platform-quick-link {
  align-items: center;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-md);
  color: var(--ui-text);
  display: grid;
  font-size: 13px;
  font-weight: 500;
  gap: 8px;
  grid-template-columns: 18px minmax(0, 1fr) 14px;
  min-height: 42px;
  padding: 0 12px;
  text-decoration: none;
  transition:
    background-color var(--ui-dur-fast) var(--ui-ease),
    border-color var(--ui-dur-fast) var(--ui-ease),
    color var(--ui-dur-fast) var(--ui-ease);
}

.platform-quick-link > svg:last-child {
  color: var(--ui-text-subtle);
  transition:
    color var(--ui-dur-fast) var(--ui-ease),
    transform var(--ui-dur-fast) var(--ui-ease);
}

.platform-quick-link:hover {
  background: color-mix(in srgb, var(--ui-accent-soft) 55%, var(--ui-surface));
  border-color: color-mix(in srgb, var(--ui-accent) 32%, transparent);
  color: var(--ui-accent);
}

.platform-quick-link:hover > svg:last-child {
  color: var(--ui-accent);
  transform: translateX(2px);
}

.platform-audit-list {
  display: grid;
  gap: 2px;
  list-style: none;
  margin: 0;
  padding: 0;
}

.platform-audit-list li {
  align-items: center;
  border-bottom: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  display: grid;
  font-size: 12.5px;
  gap: 10px;
  grid-template-columns: minmax(76px, auto) minmax(0, 1fr) auto;
  padding: 9px 8px;
  transition: background-color var(--ui-dur-fast) var(--ui-ease);
}

.platform-audit-list li:hover {
  background: var(--ui-surface-sunken);
}

.platform-audit-list li:last-child {
  border-bottom: 0;
}

.platform-audit-list span {
  color: var(--ui-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.platform-audit-list time {
  color: var(--ui-text-subtle);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.platform-empty-hint {
  color: var(--ui-text-muted);
  font-size: 12.5px;
  padding: 8px 0;
}
</style>
