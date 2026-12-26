<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Save, Search, ShieldCheck, ShieldOff } from '@lucide/vue';
import { apiRequest, jsonBody } from '@/api/client';
import type {
  AccessPolicyPayload,
  BusinessPermission,
  ComputedAccess,
  ManagedUser,
  PlatformPermission,
} from '@/api/types';
import AdminStateBanner from '@/components/admin/AdminStateBanner.vue';
import { useAuthStore } from '@/stores/auth';
import { useI18n } from '@/composables/useI18n';
import { BUSINESS_PERMISSION_ITEMS, PLATFORM_PERMISSION_ITEMS, QUOTA_ITEMS } from '@/utils/platformPolicy';

const { t } = useI18n();
const auth = useAuthStore();

const disabledFeatures = ref<BusinessPermission[]>([]);
const users = ref<ManagedUser[]>([]);
const adminDrafts = ref<Record<number, PlatformPermission[]>>({});
const inspectUserId = ref<number>(0);
const inspectAccess = ref<ComputedAccess | null>(null);
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const message = ref('');

const adminUsers = computed(() => users.value.filter((user) => user.role === 'admin'));

function toggleFeature(permission: BusinessPermission) {
  if (disabledFeatures.value.includes(permission)) {
    disabledFeatures.value = disabledFeatures.value.filter((item) => item !== permission);
  } else {
    disabledFeatures.value = [...disabledFeatures.value, permission];
  }
}

function toggleAdminPerm(userId: number, permission: PlatformPermission) {
  const current = adminDrafts.value[userId] || [];
  adminDrafts.value[userId] = current.includes(permission)
    ? current.filter((item) => item !== permission)
    : [...current, permission];
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const [policy, memberList] = await Promise.all([
      apiRequest<AccessPolicyPayload>('/api/admin/permissions'),
      apiRequest<ManagedUser[]>('/api/admin/users'),
    ]);
    disabledFeatures.value = [...policy.disabledBusinessPermissions];
    users.value = memberList;
    adminDrafts.value = Object.fromEntries(
      memberList.filter((u) => u.role === 'admin').map((u) => [u.id, [...(u.assignedPlatformPermissions || u.platformPermissions || [])]]),
    );
    if (!inspectUserId.value && memberList.length) inspectUserId.value = memberList[0].id;
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.loadFailed');
  } finally {
    loading.value = false;
  }
}

async function loadInspectAccess(userId: number) {
  if (!userId) {
    inspectAccess.value = null;
    return;
  }
  try {
    inspectAccess.value = await apiRequest<ComputedAccess>(`/api/admin/users/${userId}/access`);
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.loadFailed');
  }
}

watch(inspectUserId, (id) => { void loadInspectAccess(id); });

async function saveFeatures() {
  if (!auth.isPlatformOwner || busy.value) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    const saved = await apiRequest<{ disabledBusinessPermissions: BusinessPermission[] }>('/api/admin/permissions/features', {
      method: 'PUT',
      body: jsonBody({ disabledBusinessPermissions: disabledFeatures.value }),
    });
    disabledFeatures.value = [...saved.disabledBusinessPermissions];
    message.value = t('platform.featuresSaved');
    if (inspectUserId.value) void loadInspectAccess(inspectUserId.value);
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

async function saveAdminPermissions(user: ManagedUser) {
  if (!auth.isPlatformOwner || user.isOwner || busy.value) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    const saved = await apiRequest<ManagedUser>(`/api/admin/users/${user.id}`, {
      method: 'PUT',
      body: jsonBody({ platformPermissions: adminDrafts.value[user.id] || [] }),
    });
    users.value = users.value.map((item) => item.id === saved.id ? saved : item);
    adminDrafts.value[saved.id] = [...saved.assignedPlatformPermissions];
    message.value = t('users.saved');
    if (inspectUserId.value === saved.id) void loadInspectAccess(saved.id);
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

onMounted(() => { void load(); });
</script>

<template>
  <div class="admin-page-stack" data-testid="platform-permissions-page">
    <AdminStateBanner v-if="error" :message="error" tone="error" />
    <AdminStateBanner v-if="message" :message="message" tone="success" />
    <AdminStateBanner v-if="!auth.isPlatformOwner" :message="t('platform.ownerOnlyHint')" tone="info" />

    <section class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><ShieldOff :size="17" /> {{ t('platform.featureSwitchesTitle') }}</h2>
        <button
          v-if="auth.isPlatformOwner"
          class="button compact"
          data-testid="save-features"
          type="button"
          :disabled="busy || loading"
          @click="saveFeatures"
        >
          <Save :size="15" /> {{ t('common.save') }}
        </button>
      </header>
      <div class="feature-grid">
        <label v-for="perm in BUSINESS_PERMISSION_ITEMS" :key="perm.key" class="switch-row">
          <input
            type="checkbox"
            :data-testid="`feature-enabled-${perm.key}`"
            :checked="!disabledFeatures.includes(perm.key)"
            :disabled="!auth.isPlatformOwner || busy"
            @change="toggleFeature(perm.key)"
          />
          <span>
            <strong>{{ t(perm.labelKey) }}</strong>
            <small>{{ disabledFeatures.includes(perm.key) ? t('platform.featureDisabled') : t('platform.featureEnabled') }}</small>
          </span>
        </label>
      </div>
    </section>

    <section class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><ShieldCheck :size="17" /> {{ t('platform.adminMatrixTitle') }}</h2>
      </header>
      <div class="admin-table mobile-card-table matrix-table">
        <div class="admin-table-head">
          <span>{{ t('platform.colUser') }}</span>
          <span v-for="perm in PLATFORM_PERMISSION_ITEMS" :key="perm.key" class="col-center">{{ t(perm.labelKey) }}</span>
          <span class="col-right">{{ t('platform.colActions') }}</span>
        </div>
        <div v-for="admin in adminUsers" :key="admin.id" class="admin-table-row" :data-testid="`admin-matrix-row-${admin.id}`">
          <div :data-label="t('platform.colUser')">
            <strong>{{ admin.displayName }}</strong>
            <small class="muted-inline"> @{{ admin.username }}</small>
            <span v-if="admin.isOwner" class="owner-pill">{{ t('admin.roleOwner') }}</span>
          </div>
          <label v-for="perm in PLATFORM_PERMISSION_ITEMS" :key="perm.key" class="matrix-check" :data-label="t(perm.labelKey)">
            <input
              type="checkbox"
              :checked="admin.isOwner || (adminDrafts[admin.id] || []).includes(perm.key)"
              :disabled="!auth.isPlatformOwner || admin.isOwner || busy"
              @change="toggleAdminPerm(admin.id, perm.key)"
            />
          </label>
          <div class="row-actions" :data-label="t('platform.colActions')">
            <button
              v-if="auth.isPlatformOwner && !admin.isOwner"
              class="button secondary compact"
              :data-testid="`save-admin-perms-${admin.id}`"
              type="button"
              :disabled="busy"
              @click="saveAdminPermissions(admin)"
            >
              <Save :size="14" /> {{ t('common.save') }}
            </button>
          </div>
        </div>
      </div>
    </section>

    <section class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><Search :size="17" /> {{ t('platform.effectiveInspectorTitle') }}</h2>
        <select v-model.number="inspectUserId" class="inspect-select" data-testid="inspect-access-user" :aria-label="t('platform.selectUserToInspect')">
          <option v-for="user in users" :key="user.id" :value="user.id">{{ user.username }} ({{ user.displayName }})</option>
        </select>
      </header>

      <div v-if="inspectAccess" class="effective-grid" data-testid="effective-inspector-result">
        <div v-for="perm in BUSINESS_PERMISSION_ITEMS" :key="perm.key" class="effective-card">
          <strong>{{ t(perm.labelKey) }}</strong>
          <span class="effective-badge" :class="inspectAccess.permissions[perm.key]?.allowed ? 'is-allow' : 'is-deny'">
            {{ inspectAccess.permissions[perm.key]?.allowed ? t('platform.effectiveAllowed') : t('platform.effectiveDenied') }}
          </span>
          <small>{{ t('platform.effectiveSource', { source: inspectAccess.permissions[perm.key]?.source || '-' }) }}</small>
        </div>
        <div v-for="quota in QUOTA_ITEMS" :key="quota.key" class="effective-card">
          <strong>{{ t(quota.labelKey) }}</strong>
          <span class="effective-limit">{{ inspectAccess.quotas[quota.key]?.limit }}</span>
          <small>{{ t('platform.effectiveSource', { source: inspectAccess.quotas[quota.key]?.source || '-' }) }}</small>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.feature-grid {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
}

.matrix-table .admin-table-head,
.matrix-table .admin-table-row {
  grid-template-columns: minmax(180px, 1.4fr) repeat(3, minmax(96px, 0.7fr)) 104px;
  min-width: 640px;
}

.col-center {
  text-align: center;
}

.col-right {
  text-align: right;
}

.matrix-check {
  align-items: center;
  display: flex;
  justify-content: center;
}

.matrix-check input {
  accent-color: var(--ui-accent);
  height: 17px;
  width: 17px;
}

.owner-pill {
  background: var(--ui-accent-soft);
  border: 1px solid color-mix(in srgb, var(--ui-accent) 28%, transparent);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-accent);
  font-size: 10.5px;
  font-weight: 600;
  margin-left: 6px;
  padding: 2px 6px;
}

.muted-inline {
  color: var(--ui-text-subtle);
  font-size: 11px;
}

.inspect-select {
  height: var(--ui-control-h-sm);
  max-width: 260px;
  min-height: var(--ui-control-h-sm);
}

.effective-grid {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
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

.effective-badge {
  border: 1px solid transparent;
  border-radius: var(--ui-radius-sm);
  font-size: 11.5px;
  font-weight: 600;
  justify-self: start;
  padding: 2px 7px;
}

.effective-badge.is-allow {
  background: var(--ui-success-soft);
  border-color: color-mix(in srgb, var(--ui-success) 28%, transparent);
  color: var(--ui-success);
}

.effective-badge.is-deny {
  background: var(--ui-danger-soft);
  border-color: color-mix(in srgb, var(--ui-danger) 28%, transparent);
  color: var(--ui-danger);
}

.effective-limit {
  color: var(--ui-text);
  font-size: 16px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

@media (max-width: 767px) {
  .matrix-table .admin-table-row {
    min-width: 0;
  }

  .matrix-check {
    justify-content: flex-start;
  }
}
</style>
