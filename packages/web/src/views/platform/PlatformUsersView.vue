<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import {
  CheckSquare,
  Crown,
  LogOut,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  User as UserIcon,
  UsersRound,
  X,
} from '@lucide/vue';
import { apiRequest, jsonBody } from '@/api/client';
import type {
  AccessPolicyPayload,
  AccountStatus,
  AttributeValue,
  ComputedAccess,
  GroupMembership,
  ManagedUser,
  Membership,
  PlatformPermission,
} from '@/api/types';
import AdminStateBanner from '@/components/admin/AdminStateBanner.vue';
import AdminTabs from '@/components/admin/AdminTabs.vue';
import EmptyState from '@/components/admin/EmptyState.vue';
import { useAuthStore } from '@/stores/auth';
import { useConfirm } from '@/composables/useConfirm';
import { useI18n } from '@/composables/useI18n';
import { formatShanghaiDateTime } from '@/utils/dateTime';
import {
  BUSINESS_PERMISSION_ITEMS,
  PLATFORM_PERMISSION_ITEMS,
  QUOTA_ITEMS,
  fromDateTimeLocalInput,
  fromQuotaDrafts,
  fromRuleDrafts,
  toDateTimeLocalInput,
  toQuotaDrafts,
  toRuleDrafts,
} from '@/utils/platformPolicy';

const { t, locale } = useI18n();
const auth = useAuthStore();
const confirmApi = useConfirm();

const users = ref<ManagedUser[]>([]);
const policy = ref<AccessPolicyPayload | null>(null);
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const message = ref('');

const filters = reactive({
  q: '',
  role: '',
  status: '',
  membership: '',
  groupId: '',
  attribute: '',
  value: '',
});

const selectedIds = ref<number[]>([]);
const batchAction = ref<'addGroup' | 'removeGroup' | 'setVip' | 'setStandard' | 'disable' | 'enable'>('addGroup');
const batchGroupId = ref('');
const batchExpiresAt = ref('');
const batchPreview = ref<{ eligible: ManagedUser[]; skipped: ManagedUser[] } | null>(null);

const selectedUser = ref<ManagedUser | null>(null);
const selectedAccess = ref<ComputedAccess | null>(null);
const detailTab = ref<'profile' | 'groups' | 'membership' | 'effective' | 'security'>('profile');

const detailDraft = reactive({
  displayName: '',
  email: '',
  role: 'user' as 'admin' | 'user',
  status: 'active' as AccountStatus,
  membership: 'standard' as Membership,
  vipExpiresAtLocal: '',
  platformPermissions: [] as PlatformPermission[],
  groupMemberships: {} as Record<string, { assigned: boolean; expiresAtLocal: string }>,
  attributes: {} as Record<string, string | number | boolean>,
  businessRules: toRuleDrafts({}),
  quotaOverrides: toQuotaDrafts({}),
});

const canManage = computed(() => auth.hasPlatformPermission('users:manage'));
const isOwner = computed(() => auth.isPlatformOwner);

const detailTabs = computed(() => [
  { id: 'profile', label: t('platform.tabProfile'), icon: UserIcon },
  { id: 'groups', label: t('platform.tabGroups'), icon: UsersRound },
  { id: 'membership', label: t('platform.tabMembership'), icon: Crown },
  { id: 'effective', label: t('platform.tabEffective'), icon: ShieldCheck },
  { id: 'security', label: t('platform.tabSecurity'), icon: LogOut },
]);

function canEditTarget(target: ManagedUser) {
  if (!canManage.value) return false;
  if (isOwner.value) return true;
  return target.id !== auth.user?.id && target.role !== 'admin' && !target.isOwner;
}

function canDeleteTarget(target: ManagedUser) {
  if (!canEditTarget(target)) return false;
  if (target.id === auth.user?.id || target.isOwner) return false;
  return true;
}

function groupNameById(groupId: string) {
  return policy.value?.groups.find((group) => group.id === groupId)?.name || groupId;
}

function formatDate(value: string | null | undefined) {
  if (!value) return '';
  return formatShanghaiDateTime(value, locale.value === 'en' ? 'en-US' : 'zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
}

function populateDetailDraft(user: ManagedUser) {
  detailDraft.displayName = user.displayName;
  detailDraft.email = user.email;
  detailDraft.role = user.role;
  detailDraft.status = user.status || 'active';
  detailDraft.membership = user.assignedMembership || user.membership || 'standard';
  detailDraft.vipExpiresAtLocal = toDateTimeLocalInput(user.vipExpiresAt);
  detailDraft.platformPermissions = [...(user.assignedPlatformPermissions || user.platformPermissions || [])];

  const groupsMap: Record<string, { assigned: boolean; expiresAtLocal: string }> = {};
  for (const group of policy.value?.groups || []) {
    const existing = (user.groupMemberships || []).find((item) => item.groupId === group.id);
    groupsMap[group.id] = {
      assigned: Boolean(existing),
      expiresAtLocal: toDateTimeLocalInput(existing?.expiresAt),
    };
  }
  detailDraft.groupMemberships = groupsMap;

  const attrMap: Record<string, string | number | boolean> = {};
  for (const def of policy.value?.attributes || []) {
    const existing = user.attributes?.[def.key];
    if (existing !== undefined) attrMap[def.key] = existing;
    else attrMap[def.key] = def.type === 'boolean' ? false : '';
  }
  detailDraft.attributes = attrMap;

  detailDraft.businessRules = toRuleDrafts(user.businessRules);
  detailDraft.quotaOverrides = toQuotaDrafts(user.quotaOverrides);
}

async function loadUsers() {
  loading.value = true;
  error.value = '';
  try {
    const params = new URLSearchParams();
    if (filters.q.trim()) params.set('q', filters.q.trim());
    if (filters.role) params.set('role', filters.role);
    if (filters.status) params.set('status', filters.status);
    if (filters.membership) params.set('membership', filters.membership);
    if (filters.groupId) params.set('groupId', filters.groupId);
    if (filters.attribute && filters.value.trim()) {
      params.set('attribute', filters.attribute);
      params.set('value', filters.value.trim());
    }
    const qs = params.toString();
    const [memberList, loadedPolicy] = await Promise.all([
      apiRequest<ManagedUser[]>(`/api/admin/users${qs ? `?${qs}` : ''}`),
      policy.value ? Promise.resolve(policy.value) : apiRequest<AccessPolicyPayload>('/api/admin/permissions'),
    ]);
    policy.value = loadedPolicy;
    users.value = memberList;
    if (!batchGroupId.value && loadedPolicy.groups.length) batchGroupId.value = loadedPolicy.groups[0].id;
    selectedIds.value = selectedIds.value.filter((id) => memberList.some((u) => u.id === id));
    if (selectedUser.value) {
      const refreshed = memberList.find((u) => u.id === selectedUser.value?.id);
      if (refreshed) {
        selectedUser.value = refreshed;
        populateDetailDraft(refreshed);
      } else {
        selectedUser.value = null;
        selectedAccess.value = null;
      }
    }
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('users.loadFailed');
  } finally {
    loading.value = false;
  }
}

async function inspectUser(user: ManagedUser) {
  selectedUser.value = user;
  detailTab.value = 'profile';
  populateDetailDraft(user);
  selectedAccess.value = null;
  try {
    selectedAccess.value = await apiRequest<ComputedAccess>(`/api/admin/users/${user.id}/access`);
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.loadFailed');
  }
}

function buildAttributesPayload(): Record<string, AttributeValue> {
  const result: Record<string, AttributeValue> = {};
  for (const def of policy.value?.attributes || []) {
    const raw = detailDraft.attributes[def.key];
    if (def.type === 'boolean') {
      result[def.key] = Boolean(raw);
    } else if (def.type === 'number') {
      if (raw !== '' && raw !== null && raw !== undefined && Number.isFinite(Number(raw))) {
        result[def.key] = Number(raw);
      }
    } else if (typeof raw === 'string' && raw.trim()) {
      result[def.key] = raw.trim();
    }
  }
  return result;
}

function buildGroupMembershipsPayload(): GroupMembership[] {
  const list: GroupMembership[] = [];
  for (const group of policy.value?.groups || []) {
    const entry = detailDraft.groupMemberships[group.id];
    if (entry?.assigned) {
      const expiresAt = fromDateTimeLocalInput(entry.expiresAtLocal);
      list.push(expiresAt ? { groupId: group.id, expiresAt } : { groupId: group.id });
    }
  }
  return list;
}

function toggleDetailPlatformPerm(permission: PlatformPermission) {
  detailDraft.platformPermissions = detailDraft.platformPermissions.includes(permission)
    ? detailDraft.platformPermissions.filter((item) => item !== permission)
    : [...detailDraft.platformPermissions, permission];
}

async function saveDetail() {
  const target = selectedUser.value;
  if (!target || !canEditTarget(target) || busy.value) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    const payload: Record<string, unknown> = {
      displayName: detailDraft.displayName.trim(),
      email: detailDraft.email.trim(),
      attributes: buildAttributesPayload(),
    };
    if (!target.isOwner && target.id !== auth.user?.id) {
      payload.status = detailDraft.status;
    }
    if (isOwner.value) {
      if (!target.isOwner) {
        payload.role = detailDraft.role;
        payload.platformPermissions = detailDraft.role === 'admin' ? detailDraft.platformPermissions : [];
      }
      payload.membership = detailDraft.membership;
      payload.vipExpiresAt = detailDraft.membership === 'vip' ? fromDateTimeLocalInput(detailDraft.vipExpiresAtLocal) : null;
      payload.groupMemberships = buildGroupMembershipsPayload();
      payload.businessRules = fromRuleDrafts(detailDraft.businessRules);
      payload.quotaOverrides = fromQuotaDrafts(detailDraft.quotaOverrides);
    }
    const saved = await apiRequest<ManagedUser>(`/api/admin/users/${target.id}`, {
      method: 'PUT',
      body: jsonBody(payload),
    });
    users.value = users.value.map((item) => item.id === saved.id ? saved : item);
    selectedUser.value = saved;
    populateDetailDraft(saved);
    if (saved.id === auth.user?.id) auth.user = { ...auth.user, ...saved };
    selectedAccess.value = await apiRequest<ComputedAccess>(`/api/admin/users/${saved.id}/access`);
    message.value = t('users.saved');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

async function revokeSessions(target: ManagedUser) {
  if (!canEditTarget(target) || busy.value) return;
  const ok = await confirmApi.confirm({
    title: t('platform.revokeSessions'),
    message: t('platform.revokeSessionsConfirm', { name: target.username }),
    confirmText: t('platform.revokeSessions'),
    tone: 'danger',
  });
  if (!ok) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    await apiRequest(`/api/admin/users/${target.id}/revoke-sessions`, { method: 'POST' });
    message.value = t('platform.sessionsRevoked');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

async function deleteUser(target: ManagedUser) {
  if (!canDeleteTarget(target) || busy.value) return;
  const ok = await confirmApi.confirm({
    title: t('users.deleteTitle'),
    message: t('users.deleteConfirm', { name: target.username }),
    confirmText: t('common.delete'),
    tone: 'danger',
  });
  if (!ok) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    await apiRequest(`/api/admin/users/${target.id}`, { method: 'DELETE' });
    users.value = users.value.filter((item) => item.id !== target.id);
    selectedIds.value = selectedIds.value.filter((id) => id !== target.id);
    if (selectedUser.value?.id === target.id) {
      selectedUser.value = null;
      selectedAccess.value = null;
    }
    message.value = t('users.deleted');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('users.deleteFailed');
  } finally {
    busy.value = false;
  }
}

function toggleSelect(userId: number) {
  batchPreview.value = null;
  selectedIds.value = selectedIds.value.includes(userId)
    ? selectedIds.value.filter((id) => id !== userId)
    : [...selectedIds.value, userId];
}

function previewBatch() {
  const chosen = users.value.filter((u) => selectedIds.value.includes(u.id));
  const needsOwner = ['addGroup', 'removeGroup', 'setVip', 'setStandard'].includes(batchAction.value);
  const eligible: ManagedUser[] = [];
  const skipped: ManagedUser[] = [];
  for (const user of chosen) {
    const allowed = canEditTarget(user)
      && (!needsOwner || isOwner.value)
      && !(batchAction.value === 'disable' && (user.isOwner || user.id === auth.user?.id));
    if (allowed) eligible.push(user);
    else skipped.push(user);
  }
  batchPreview.value = { eligible, skipped };
}

async function applyBatch() {
  if (!batchPreview.value || !batchPreview.value.eligible.length || busy.value) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  let okCount = 0;
  let failCount = 0;
  for (const target of batchPreview.value.eligible) {
    try {
      let body: Record<string, unknown> = {};
      if (batchAction.value === 'addGroup' && batchGroupId.value) {
        const expiresAt = fromDateTimeLocalInput(batchExpiresAt.value);
        const existing = (target.groupMemberships || []).filter((item) => item.groupId !== batchGroupId.value);
        body = { groupMemberships: [...existing, expiresAt ? { groupId: batchGroupId.value, expiresAt } : { groupId: batchGroupId.value }] };
      } else if (batchAction.value === 'removeGroup' && batchGroupId.value) {
        body = { groupMemberships: (target.groupMemberships || []).filter((item) => item.groupId !== batchGroupId.value) };
      } else if (batchAction.value === 'setVip') {
        body = { membership: 'vip', vipExpiresAt: fromDateTimeLocalInput(batchExpiresAt.value) };
      } else if (batchAction.value === 'setStandard') {
        body = { membership: 'standard', vipExpiresAt: null };
      } else if (batchAction.value === 'disable') {
        body = { status: 'disabled' };
      } else if (batchAction.value === 'enable') {
        body = { status: 'active' };
      }
      const saved = await apiRequest<ManagedUser>(`/api/admin/users/${target.id}`, {
        method: 'PUT',
        body: jsonBody(body),
      });
      users.value = users.value.map((item) => item.id === saved.id ? saved : item);
      if (selectedUser.value?.id === saved.id) {
        selectedUser.value = saved;
        populateDetailDraft(saved);
      }
      okCount += 1;
    } catch {
      failCount += 1;
    }
  }
  batchPreview.value = null;
  selectedIds.value = [];
  message.value = t('platform.batchResultSummary', { ok: okCount, failed: failCount });
  busy.value = false;
}

function resetFilters() {
  filters.q = '';
  filters.role = '';
  filters.status = '';
  filters.membership = '';
  filters.groupId = '';
  filters.attribute = '';
  filters.value = '';
  void loadUsers();
}

onMounted(() => { void loadUsers(); });
</script>

<template>
  <div class="admin-page-stack" data-testid="platform-users-page">
    <AdminStateBanner v-if="error" :message="error" tone="error" />
    <AdminStateBanner v-if="message" :message="message" tone="success" />
    <AdminStateBanner v-if="!isOwner && canManage" :message="t('platform.delegatedHint')" tone="info" />
    <AdminStateBanner v-else-if="!canManage" :message="t('platform.ownerOnlyHint')" tone="info" />

    <section class="admin-card admin-section">
      <form class="users-filter-bar" data-testid="users-filter-form" @submit.prevent="void loadUsers()">
        <input v-model="filters.q" class="users-search-input" data-testid="users-search" type="search" :placeholder="t('platform.searchUsers')" :aria-label="t('platform.searchUsers')" />
        <select v-model="filters.role" data-testid="users-filter-role" :aria-label="t('platform.filterRole')">
          <option value="">{{ t('platform.allRoles') }}</option>
          <option value="admin">{{ t('admin.roleAdmin') }}</option>
          <option value="user">{{ t('admin.roleMember') }}</option>
        </select>
        <select v-model="filters.status" data-testid="users-filter-status" :aria-label="t('platform.filterStatus')">
          <option value="">{{ t('platform.allStatuses') }}</option>
          <option value="active">{{ t('platform.statusActive') }}</option>
          <option value="disabled">{{ t('platform.statusDisabled') }}</option>
        </select>
        <select v-model="filters.membership" data-testid="users-filter-membership" :aria-label="t('platform.filterMembership')">
          <option value="">{{ t('platform.allMemberships') }}</option>
          <option value="standard">{{ t('platform.membershipStandard') }}</option>
          <option value="vip">{{ t('platform.membershipVip') }}</option>
        </select>
        <select v-model="filters.groupId" data-testid="users-filter-group" :aria-label="t('platform.filterGroup')">
          <option value="">{{ t('platform.allGroups') }}</option>
          <option v-for="group in policy?.groups || []" :key="group.id" :value="group.id">{{ group.name }}</option>
        </select>
        <select v-if="policy?.attributes.length" v-model="filters.attribute" :aria-label="t('platform.filterAttribute')">
          <option value="">{{ t('platform.allAttributes') }}</option>
          <option v-for="attr in policy.attributes" :key="attr.key" :value="attr.key">{{ attr.label }}</option>
        </select>
        <input v-if="filters.attribute" v-model="filters.value" class="users-attr-input" :placeholder="t('platform.filterAttributeValue')" :aria-label="t('platform.filterAttributeValue')" />
        <div class="filter-actions">
          <button class="button compact" type="submit"><Search :size="14" /> {{ t('common.search') }}</button>
          <button class="icon-button compact" type="button" :title="t('common.reset')" :aria-label="t('common.reset')" @click="resetFilters"><RotateCcw :size="14" /></button>
          <button class="icon-button compact" type="button" :title="t('dashboard.refresh')" :aria-label="t('dashboard.refresh')" :disabled="loading" @click="void loadUsers()"><RefreshCw :size="14" /></button>
        </div>
      </form>

      <div v-if="canManage && selectedIds.length" class="batch-bar" data-testid="users-batch-bar">
        <strong><CheckSquare :size="15" /> {{ t('platform.batchTitle', { count: selectedIds.length }) }}</strong>
        <select v-model="batchAction" data-testid="batch-action-select" :aria-label="t('platform.batchAction')">
          <option v-if="isOwner" value="addGroup">{{ t('platform.batchAddGroup') }}</option>
          <option v-if="isOwner" value="removeGroup">{{ t('platform.batchRemoveGroup') }}</option>
          <option v-if="isOwner" value="setVip">{{ t('platform.batchSetVip') }}</option>
          <option v-if="isOwner" value="setStandard">{{ t('platform.batchSetStandard') }}</option>
          <option value="disable">{{ t('platform.batchDisable') }}</option>
          <option value="enable">{{ t('platform.batchEnable') }}</option>
        </select>
        <select v-if="isOwner && (batchAction === 'addGroup' || batchAction === 'removeGroup')" v-model="batchGroupId" data-testid="batch-group-select">
          <option v-for="group in policy?.groups || []" :key="group.id" :value="group.id">{{ group.name }}</option>
        </select>
        <input v-if="isOwner && (batchAction === 'addGroup' || batchAction === 'setVip')" v-model="batchExpiresAt" type="datetime-local" :aria-label="t('platform.vipExpiresAt')" />
        <button class="button secondary compact" data-testid="batch-preview-btn" type="button" @click="previewBatch">{{ t('platform.batchPreview') }}</button>
        <template v-if="batchPreview">
          <span class="batch-preview-note" data-testid="batch-preview-summary">
            {{ t('platform.batchPreviewSummary', { eligible: batchPreview.eligible.length, skipped: batchPreview.skipped.length }) }}
          </span>
          <button class="button compact" data-testid="batch-apply-btn" type="button" :disabled="busy || !batchPreview.eligible.length" @click="applyBatch">
            {{ t('platform.batchApply') }}
          </button>
        </template>
      </div>

      <EmptyState v-if="!loading && !users.length" :title="t('platform.noUsers')" description="" />

      <div v-else class="admin-table mobile-card-table users-table">
        <div class="admin-table-head">
          <span></span>
          <span>{{ t('platform.colUser') }}</span>
          <span>{{ t('platform.colStatus') }}</span>
          <span>{{ t('platform.colMembership') }}</span>
          <span>{{ t('platform.colGroups') }}</span>
          <span class="col-right">{{ t('platform.colActions') }}</span>
        </div>
        <div
          v-for="user in users"
          :key="user.id"
          class="admin-table-row"
          :class="{ 'is-selected-row': selectedUser?.id === user.id }"
          :data-testid="`user-row-${user.id}`"
        >
          <div class="check-cell">
            <input
              v-if="canManage"
              type="checkbox"
              :data-testid="`select-user-${user.id}`"
              :checked="selectedIds.includes(user.id)"
              :aria-label="user.username"
              @change="toggleSelect(user.id)"
            />
          </div>
          <div class="user-cell" :data-label="t('platform.colUser')">
            <div class="user-cell-head">
              <strong>{{ user.displayName }}</strong>
              <code>@{{ user.username }}</code>
              <span v-if="user.isOwner" class="role-chip is-owner">{{ t('admin.roleOwner') }}</span>
              <span v-else-if="user.role === 'admin'" class="role-chip is-admin">{{ t('admin.roleAdmin') }}</span>
            </div>
            <small>{{ user.email }}</small>
          </div>
          <span :data-label="t('platform.colStatus')">
            <span class="state-chip" :class="user.status === 'disabled' ? 'is-disabled' : 'is-active'">
              {{ user.status === 'disabled' ? t('platform.statusDisabled') : t('platform.statusActive') }}
            </span>
          </span>
          <div :data-label="t('platform.colMembership')">
            <span class="state-chip" :class="user.membership === 'vip' ? 'is-vip' : ''">
              {{ user.membership === 'vip' ? t('platform.membershipVip') : t('platform.membershipStandard') }}
            </span>
            <small v-if="user.vipExpiresAt" class="cell-sub">{{ formatDate(user.vipExpiresAt) }}</small>
          </div>
          <div class="group-chips" :data-label="t('platform.colGroups')">
            <span v-for="entry in user.groupMemberships || []" :key="entry.groupId" class="group-chip">
              {{ groupNameById(entry.groupId) }}
            </span>
            <small v-if="!(user.groupMemberships || []).length" class="cell-sub">—</small>
          </div>
          <div class="row-actions" :data-label="t('platform.colActions')">
            <button class="button secondary compact" :data-testid="`inspect-user-${user.id}`" type="button" @click="void inspectUser(user)">
              {{ t('platform.inspectUser') }}
            </button>
          </div>
        </div>
      </div>
    </section>

    <section v-if="selectedUser" class="admin-card admin-card-group" data-testid="user-detail-panel">
      <header class="admin-card-head">
        <h2>{{ t('platform.userDetailTitle', { name: `${selectedUser.displayName} (@${selectedUser.username})` }) }}</h2>
        <div class="admin-section-actions">
          <button
            v-if="canEditTarget(selectedUser)"
            class="button compact"
            data-testid="save-user-detail"
            type="button"
            :disabled="busy"
            @click="saveDetail"
          >
            <Save :size="15" /> {{ busy ? t('common.saving') : t('common.save') }}
          </button>
          <button class="icon-button compact" type="button" :title="t('platform.closeDetail')" :aria-label="t('platform.closeDetail')" @click="selectedUser = null">
            <X :size="15" />
          </button>
        </div>
      </header>

      <AdminStateBanner v-if="selectedUser.isOwner" :message="t('platform.protectedOwner')" tone="info" />

      <AdminTabs :items="detailTabs" :active="detailTab" :label="t('platform.titleUsers')" @select="(id) => detailTab = id as typeof detailTab" />

      <div v-show="detailTab === 'profile'" class="detail-pane">
        <div class="admin-settings-grid">
          <label class="field">
            <span>{{ t('auth.displayName') }}</span>
            <input v-model="detailDraft.displayName" data-testid="detail-display-name" :disabled="!canEditTarget(selectedUser) || busy" maxlength="80" />
          </label>
          <label class="field">
            <span>{{ t('auth.email') }}</span>
            <input v-model="detailDraft.email" data-testid="detail-email" type="email" :disabled="!canEditTarget(selectedUser) || busy" />
          </label>
          <label class="field">
            <span>{{ t('users.role') }}</span>
            <select v-model="detailDraft.role" data-testid="detail-role" :disabled="!isOwner || selectedUser.isOwner || busy">
              <option value="user">{{ t('admin.roleMember') }}</option>
              <option value="admin">{{ t('admin.roleAdmin') }}</option>
            </select>
          </label>
          <label class="field">
            <span>{{ t('platform.colStatus') }}</span>
            <select v-model="detailDraft.status" data-testid="detail-status" :disabled="!canEditTarget(selectedUser) || selectedUser.isOwner || selectedUser.id === auth.user?.id || busy">
              <option value="active">{{ t('platform.statusActive') }}</option>
              <option value="disabled">{{ t('platform.statusDisabled') }}</option>
            </select>
          </label>
        </div>

        <div v-if="detailDraft.role === 'admin' && !selectedUser.isOwner" class="admin-section">
          <header class="admin-section-head">
            <h3><ShieldCheck :size="15" /> {{ t('platform.platformPermissionsLabel') }}</h3>
          </header>
          <div class="perm-check-grid">
            <label v-for="perm in PLATFORM_PERMISSION_ITEMS" :key="perm.key" class="switch-row">
              <input
                type="checkbox"
                :data-testid="`detail-platform-perm-${perm.key}`"
                :checked="detailDraft.platformPermissions.includes(perm.key)"
                :disabled="!isOwner || busy"
                @change="toggleDetailPlatformPerm(perm.key)"
              />
              <span><strong>{{ t(perm.labelKey) }}</strong></span>
            </label>
          </div>
        </div>

        <div v-if="policy?.attributes.length" class="admin-section">
          <header class="admin-section-head">
            <h3><SlidersHorizontal :size="15" /> {{ t('platform.navAttributes') }}</h3>
          </header>
          <div class="admin-settings-grid">
            <template v-for="attr in policy.attributes" :key="attr.key">
              <label v-if="attr.type === 'boolean'" class="switch-row">
                <input
                  v-model="detailDraft.attributes[attr.key]"
                  :data-testid="`detail-attr-${attr.key}`"
                  type="checkbox"
                  :disabled="!canEditTarget(selectedUser) || busy"
                />
                <span><strong>{{ attr.label }}</strong></span>
              </label>
              <label v-else-if="attr.type === 'enum'" class="field">
                <span>{{ attr.label }}</span>
                <select v-model="detailDraft.attributes[attr.key]" :data-testid="`detail-attr-${attr.key}`" :disabled="!canEditTarget(selectedUser) || busy">
                  <option value="">—</option>
                  <option v-for="option in attr.options || []" :key="option" :value="option">{{ option }}</option>
                </select>
              </label>
              <label v-else class="field">
                <span>{{ attr.label }}</span>
                <input
                  v-model="detailDraft.attributes[attr.key]"
                  :data-testid="`detail-attr-${attr.key}`"
                  :type="attr.type === 'number' ? 'number' : attr.type === 'date' ? 'date' : 'text'"
                  :disabled="!canEditTarget(selectedUser) || busy"
                />
              </label>
            </template>
          </div>
        </div>
      </div>

      <div v-show="detailTab === 'groups'" class="detail-pane">
        <EmptyState v-if="!policy?.groups.length" :title="t('platform.noGroupsDefined')" description="" />
        <div v-else class="group-assign-list">
          <div v-for="group in policy.groups" :key="group.id" class="group-assign-row">
            <label class="group-assign-check">
              <input
                v-model="detailDraft.groupMemberships[group.id].assigned"
                :data-testid="`detail-group-${group.id}`"
                type="checkbox"
                :disabled="!isOwner || busy"
              />
              <span><strong>{{ group.name }}</strong> <small>{{ group.id }}</small></span>
            </label>
            <input
              v-if="detailDraft.groupMemberships[group.id]?.assigned"
              v-model="detailDraft.groupMemberships[group.id].expiresAtLocal"
              type="datetime-local"
              :disabled="!isOwner || busy"
              :aria-label="t('platform.groupExpiresAt')"
            />
          </div>
        </div>
      </div>

      <div v-show="detailTab === 'membership'" class="detail-pane">
        <div class="admin-settings-grid">
          <label class="field">
            <span>{{ t('platform.colMembership') }}</span>
            <select v-model="detailDraft.membership" data-testid="detail-membership" :disabled="!isOwner || busy">
              <option value="standard">{{ t('platform.membershipStandard') }}</option>
              <option value="vip">{{ t('platform.membershipVip') }}</option>
            </select>
          </label>
          <label v-if="detailDraft.membership === 'vip'" class="field">
            <span>{{ t('platform.vipExpiresAt') }}</span>
            <input v-model="detailDraft.vipExpiresAtLocal" data-testid="detail-vip-expires" type="datetime-local" :disabled="!isOwner || busy" />
          </label>
        </div>

        <div class="admin-section">
          <header class="admin-section-head">
            <h3>{{ t('platform.personalQuotaOverrides') }}</h3>
          </header>
          <div class="admin-settings-grid">
            <div v-for="quota in QUOTA_ITEMS" :key="quota.key" class="quota-field">
              <label class="field">
                <span>{{ t(quota.labelKey) }}</span>
                <select v-model="detailDraft.quotaOverrides[quota.key].mode" :data-testid="`detail-quota-mode-${quota.key}`" :disabled="!isOwner || busy">
                  <option value="inherit">{{ t('platform.quotaInherit') }}</option>
                  <option value="custom">{{ t('platform.quotaCustom') }}</option>
                  <option value="unlimited">{{ t('platform.quotaUnlimited') }}</option>
                </select>
              </label>
              <input
                v-if="detailDraft.quotaOverrides[quota.key].mode === 'custom'"
                v-model.number="detailDraft.quotaOverrides[quota.key].value"
                type="number"
                min="0"
                :max="policy?.hardLimits[quota.key] ?? 100000"
                :disabled="!isOwner || busy"
              />
            </div>
          </div>
        </div>
      </div>

      <div v-show="detailTab === 'effective'" class="detail-pane">
        <div v-if="selectedAccess" class="effective-grid" data-testid="detail-effective-access">
          <div v-for="perm in BUSINESS_PERMISSION_ITEMS" :key="perm.key" class="effective-card">
            <strong>{{ t(perm.labelKey) }}</strong>
            <span class="state-chip" :class="selectedAccess.permissions[perm.key]?.allowed ? 'is-active' : 'is-disabled'">
              {{ selectedAccess.permissions[perm.key]?.allowed ? t('platform.effectiveAllowed') : t('platform.effectiveDenied') }}
            </span>
            <small>{{ t('platform.effectiveSource', { source: selectedAccess.permissions[perm.key]?.source || '-' }) }}</small>
            <small v-if="selectedAccess.permissions[perm.key]?.expiresAt">{{ t('platform.effectiveExpires', { date: formatDate(selectedAccess.permissions[perm.key]?.expiresAt) }) }}</small>
          </div>
          <div v-for="quota in QUOTA_ITEMS" :key="quota.key" class="effective-card">
            <strong>{{ t(quota.labelKey) }}</strong>
            <span class="effective-number">{{ selectedAccess.quotas[quota.key]?.limit }}</span>
            <small>{{ t('platform.effectiveSource', { source: selectedAccess.quotas[quota.key]?.source || '-' }) }}</small>
          </div>
        </div>

        <div class="admin-section">
          <header class="admin-section-head">
            <h3>{{ t('platform.personalBusinessRules') }}</h3>
          </header>
          <div class="admin-settings-grid">
            <label v-for="perm in BUSINESS_PERMISSION_ITEMS" :key="perm.key" class="field">
              <span>{{ t(perm.labelKey) }}</span>
              <select v-model="detailDraft.businessRules[perm.key]" :data-testid="`detail-biz-rule-${perm.key}`" :disabled="!isOwner || busy">
                <option value="">{{ t('platform.ruleInherit') }}</option>
                <option value="allow">{{ t('platform.ruleAllow') }}</option>
                <option value="deny">{{ t('platform.ruleDeny') }}</option>
              </select>
            </label>
          </div>
        </div>
      </div>

      <div v-show="detailTab === 'security'" class="detail-pane">
        <div class="security-actions-row">
          <button
            v-if="canEditTarget(selectedUser)"
            class="button secondary"
            data-testid="detail-revoke-sessions"
            type="button"
            :disabled="busy"
            @click="revokeSessions(selectedUser)"
          >
            <LogOut :size="16" /> {{ t('platform.revokeSessions') }}
          </button>
          <button
            v-if="canDeleteTarget(selectedUser)"
            class="button danger"
            data-testid="detail-delete-user"
            type="button"
            :disabled="busy"
            @click="deleteUser(selectedUser)"
          >
            <Trash2 :size="16" /> {{ t('users.deleteTitle') }}
          </button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.users-filter-bar {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.users-filter-bar > input,
.users-filter-bar > select {
  height: var(--ui-icon-btn);
  min-height: var(--ui-icon-btn);
}

.users-search-input {
  flex: 1 1 200px;
  min-width: 180px;
}

.users-filter-bar > select {
  flex: 0 1 132px;
  width: auto;
}

.users-attr-input {
  flex: 0 1 150px;
  width: auto;
}

.filter-actions {
  align-items: center;
  display: flex;
  gap: 6px;
  margin-left: auto;
}

.filter-actions .button.compact {
  height: var(--ui-icon-btn);
  min-height: var(--ui-icon-btn);
}

.filter-actions .icon-button.compact {
  height: var(--ui-icon-btn);
  width: var(--ui-icon-btn);
}

.batch-bar {
  align-items: center;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-md);
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 12px;
}

.batch-bar strong {
  align-items: center;
  display: inline-flex;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  gap: 6px;
}

.batch-bar select,
.batch-bar input {
  height: var(--ui-control-h-sm);
  min-height: var(--ui-control-h-sm);
  width: auto;
}

.batch-preview-note {
  color: var(--ui-text-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.users-table .admin-table-head,
.users-table .admin-table-row {
  grid-template-columns: 40px minmax(200px, 1.5fr) 92px 136px minmax(120px, 1fr) 96px;
  min-width: 720px;
}

.col-right {
  text-align: right;
}

.is-selected-row {
  background: color-mix(in srgb, var(--ui-accent-soft) 72%, transparent);
}

.check-cell {
  align-items: center;
  display: flex;
  justify-content: center;
}

.check-cell input {
  accent-color: var(--ui-accent);
  height: 16px;
  width: 16px;
}

.user-cell {
  display: grid;
  gap: 2px;
}

.user-cell-head {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.user-cell code,
.user-cell small,
.cell-sub {
  color: var(--ui-text-muted);
  font-size: 11.5px;
}

.cell-sub {
  display: block;
  font-variant-numeric: tabular-nums;
  margin-top: 2px;
}

.role-chip,
.state-chip,
.group-chip {
  align-items: center;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  display: inline-flex;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.25;
  padding: 2px 7px;
}

.role-chip.is-owner {
  background: var(--ui-accent-soft);
  border-color: color-mix(in srgb, var(--ui-accent) 28%, transparent);
  color: var(--ui-accent);
}

.role-chip.is-admin {
  background: var(--ui-surface-sunken);
  border-color: var(--ui-border-strong);
  color: var(--ui-text);
}

.state-chip {
  background: var(--ui-surface-sunken);
  color: var(--ui-text-muted);
}

.state-chip.is-active {
  background: var(--ui-success-soft);
  border-color: color-mix(in srgb, var(--ui-success) 28%, transparent);
  color: var(--ui-success);
}

.state-chip.is-disabled {
  background: var(--ui-danger-soft);
  border-color: color-mix(in srgb, var(--ui-danger) 28%, transparent);
  color: var(--ui-danger);
}

.state-chip.is-vip {
  background: var(--ui-warning-soft);
  border-color: color-mix(in srgb, var(--ui-warning) 28%, transparent);
  color: var(--ui-warning);
}

.group-chips {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.group-chip {
  background: var(--ui-surface-sunken);
  border-color: var(--ui-border);
  color: var(--ui-text-muted);
}

.detail-pane {
  display: grid;
  gap: 14px;
}

.detail-pane .admin-settings-grid {
  align-items: start;
}

.perm-check-grid {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
}

.group-assign-list {
  display: grid;
  gap: 8px;
}

.group-assign-row {
  align-items: center;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-md);
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(180px, 1fr) minmax(180px, 240px);
  min-height: 52px;
  padding: 8px 12px;
  transition: border-color var(--ui-dur-fast) var(--ui-ease);
}

.group-assign-row:hover {
  border-color: var(--ui-border-strong);
}

.group-assign-check {
  align-items: center;
  cursor: pointer;
  display: flex;
  gap: 8px;
}

.group-assign-check input {
  accent-color: var(--ui-accent);
  height: 17px;
  width: 17px;
}

.group-assign-check small {
  color: var(--ui-text-subtle);
  font-size: 11px;
}

.quota-field {
  align-content: start;
  display: grid;
  gap: 6px;
}

.effective-grid {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
}

.effective-card {
  align-content: start;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-md);
  display: grid;
  gap: 5px;
  padding: 11px 13px;
  transition: border-color var(--ui-dur-fast) var(--ui-ease);
}

.effective-card:hover {
  border-color: var(--ui-border-strong);
}

.effective-card strong {
  font-size: 12.5px;
}

.effective-card small {
  color: var(--ui-text-subtle);
  font-size: 11px;
}

.effective-card .state-chip {
  justify-self: start;
}

.effective-number {
  font-size: 16px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.security-actions-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

@media (max-width: 767px) {
  .users-filter-bar {
    display: grid;
    grid-template-columns: 1fr;
  }

  .users-filter-bar > select,
  .users-attr-input {
    width: 100%;
  }

  .filter-actions {
    justify-content: flex-end;
    margin-left: 0;
  }

  .users-table .admin-table-row {
    min-width: 0;
  }

  .group-assign-row {
    grid-template-columns: 1fr;
  }
}
</style>
