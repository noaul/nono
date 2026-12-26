<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { Copy, Pencil, Plus, Save, Trash2, UsersRound, X } from '@lucide/vue';
import { apiRequest, jsonBody } from '@/api/client';
import type { AccessPolicyPayload, ManagedUser, QuotaKey, UserGroup } from '@/api/types';
import AdminStateBanner from '@/components/admin/AdminStateBanner.vue';
import EmptyState from '@/components/admin/EmptyState.vue';
import { useAuthStore } from '@/stores/auth';
import { useConfirm } from '@/composables/useConfirm';
import { useI18n } from '@/composables/useI18n';
import {
  BUSINESS_PERMISSION_ITEMS,
  QUOTA_ITEMS,
  fromQuotaDrafts,
  fromRuleDrafts,
  isValidPolicyKey,
  toQuotaDrafts,
  toRuleDrafts,
} from '@/utils/platformPolicy';

const { t } = useI18n();
const auth = useAuthStore();
const confirmApi = useConfirm();

const groups = ref<UserGroup[]>([]);
const users = ref<ManagedUser[]>([]);
const hardLimits = ref<Record<QuotaKey, number>>({ spaces: 100, bookmarks: 100_000, folders: 10_000, batch: 10 });
const loading = ref(true);
const busy = ref(false);
const error = ref('');
const message = ref('');

const editor = reactive({
  editingId: null as string | null,
  id: '',
  name: '',
  rules: toRuleDrafts({}),
  quotas: toQuotaDrafts({}),
});

const membersByGroup = computed(() => {
  const map = new Map<string, ManagedUser[]>();
  const now = Date.now();
  for (const user of users.value) {
    for (const membership of user.groupMemberships || []) {
      if (membership.expiresAt && Date.parse(membership.expiresAt) <= now) continue;
      const list = map.get(membership.groupId) || [];
      list.push(user);
      map.set(membership.groupId, list);
    }
  }
  return map;
});

function resetEditor() {
  editor.editingId = null;
  editor.id = '';
  editor.name = '';
  editor.rules = toRuleDrafts({});
  editor.quotas = toQuotaDrafts({});
}

function editGroup(group: UserGroup) {
  editor.editingId = group.id;
  editor.id = group.id;
  editor.name = group.name;
  editor.rules = toRuleDrafts(group.businessRules);
  editor.quotas = toQuotaDrafts(group.quotaOverrides);
}

function duplicateGroup(group: UserGroup) {
  editor.editingId = null;
  editor.id = `${group.id}-copy`;
  editor.name = `${group.name} (copy)`;
  editor.rules = toRuleDrafts(group.businessRules);
  editor.quotas = toQuotaDrafts(group.quotaOverrides);
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const [policy, memberList] = await Promise.all([
      apiRequest<AccessPolicyPayload>('/api/admin/permissions'),
      apiRequest<ManagedUser[]>('/api/admin/users'),
    ]);
    groups.value = policy.groups;
    hardLimits.value = policy.hardLimits;
    users.value = memberList;
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.loadFailed');
  } finally {
    loading.value = false;
  }
}

async function saveGroup() {
  if (!auth.isPlatformOwner || busy.value) return;
  const id = editor.id.trim();
  const name = editor.name.trim();
  if (!isValidPolicyKey(id) || !name) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    const saved = await apiRequest<UserGroup>(`/api/admin/permissions/groups/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: jsonBody({
        name,
        businessRules: fromRuleDrafts(editor.rules),
        quotaOverrides: fromQuotaDrafts(editor.quotas),
      }),
    });
    groups.value = [...groups.value.filter((item) => item.id !== saved.id), saved];
    message.value = t('platform.groupSaved');
    resetEditor();
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

async function removeGroup(group: UserGroup) {
  if (!auth.isPlatformOwner || busy.value) return;
  const memberCount = membersByGroup.value.get(group.id)?.length || 0;
  const ok = await confirmApi.confirm({
    title: t('platform.deleteGroup'),
    message: t('platform.deleteGroupConfirm', { name: group.name, count: memberCount }),
    confirmText: t('common.delete'),
    tone: 'danger',
  });
  if (!ok) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    await apiRequest(`/api/admin/permissions/groups/${encodeURIComponent(group.id)}`, { method: 'DELETE' });
    groups.value = groups.value.filter((item) => item.id !== group.id);
    if (editor.editingId === group.id) resetEditor();
    message.value = t('platform.groupDeleted');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

onMounted(() => { void load(); });
</script>

<template>
  <div class="admin-page-stack" data-testid="platform-groups-page">
    <AdminStateBanner v-if="error" :message="error" tone="error" />
    <AdminStateBanner v-if="message" :message="message" tone="success" />
    <AdminStateBanner v-if="!auth.isPlatformOwner" :message="t('platform.ownerOnlyHint')" tone="info" />

    <section v-if="auth.isPlatformOwner" class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><Plus :size="17" /> {{ editor.editingId ? editor.editingId : t('platform.createGroup') }}</h2>
        <button v-if="editor.editingId" class="button secondary compact" type="button" @click="resetEditor">
          <X :size="15" /> {{ t('common.cancel') }}
        </button>
      </header>

      <form class="group-editor-form" data-testid="group-form" @submit.prevent="saveGroup">
        <div class="admin-settings-grid">
          <label class="field">
            <span>{{ t('platform.groupId') }}</span>
            <input v-model="editor.id" data-testid="group-id" :disabled="busy || Boolean(editor.editingId)" placeholder="beta-testers" maxlength="64" required />
          </label>
          <label class="field">
            <span>{{ t('platform.groupName') }}</span>
            <input v-model="editor.name" data-testid="group-name" :disabled="busy" maxlength="80" required />
          </label>
        </div>

        <div class="policy-subgrid">
          <label v-for="perm in BUSINESS_PERMISSION_ITEMS" :key="perm.key" class="field">
            <span>{{ t(perm.labelKey) }}</span>
            <select v-model="editor.rules[perm.key]" :data-testid="`group-rule-${perm.key}`" :disabled="busy">
              <option value="">{{ t('platform.ruleInherit') }}</option>
              <option value="allow">{{ t('platform.ruleAllow') }}</option>
              <option value="deny">{{ t('platform.ruleDeny') }}</option>
            </select>
          </label>
        </div>

        <div class="policy-subgrid">
          <div v-for="quota in QUOTA_ITEMS" :key="quota.key" class="quota-field">
            <label class="field">
              <span>{{ t(quota.labelKey) }}</span>
              <select v-model="editor.quotas[quota.key].mode" :data-testid="`group-quota-mode-${quota.key}`" :disabled="busy">
                <option value="inherit">{{ t('platform.quotaInherit') }}</option>
                <option value="custom">{{ t('platform.quotaCustom') }}</option>
                <option value="unlimited">{{ t('platform.quotaUnlimited') }}</option>
              </select>
            </label>
            <input
              v-if="editor.quotas[quota.key].mode === 'custom'"
              v-model.number="editor.quotas[quota.key].value"
              :data-testid="`group-quota-value-${quota.key}`"
              type="number"
              min="0"
              :max="hardLimits[quota.key]"
              :disabled="busy"
            />
          </div>
        </div>

        <div class="admin-section-actions">
          <button class="button" data-testid="save-group" type="submit" :disabled="busy || !isValidPolicyKey(editor.id) || !editor.name.trim()">
            <Save :size="16" /> {{ t('common.save') }}
          </button>
        </div>
      </form>
    </section>

    <section class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><UsersRound :size="17" /> {{ t('platform.titleGroups') }}</h2>
      </header>

      <EmptyState v-if="!loading && !groups.length" :title="t('platform.noGroupsDefined')" description="" />

      <div v-else class="group-card-list">
        <article v-for="group in groups" :key="group.id" class="group-card" :data-testid="`group-row-${group.id}`">
          <header class="group-card-head">
            <div>
              <strong>{{ group.name }}</strong>
              <code>{{ group.id }}</code>
              <span class="group-members-badge">
                {{ t('platform.groupMembersCount', { count: membersByGroup.get(group.id)?.length || 0 }) }}
              </span>
            </div>
            <div v-if="auth.isPlatformOwner" class="row-actions">
              <button class="icon-button" type="button" :title="t('common.edit')" :aria-label="t('common.edit')" @click="editGroup(group)"><Pencil :size="15" /></button>
              <button class="icon-button" type="button" :title="t('platform.duplicateGroup')" :aria-label="t('platform.duplicateGroup')" @click="duplicateGroup(group)"><Copy :size="15" /></button>
              <button class="icon-button danger" type="button" :data-testid="`delete-group-${group.id}`" :title="t('platform.deleteGroup')" :aria-label="t('platform.deleteGroup')" @click="removeGroup(group)"><Trash2 :size="15" /></button>
            </div>
          </header>

          <div class="group-meta-tags">
            <span v-for="perm in BUSINESS_PERMISSION_ITEMS" :key="perm.key" class="policy-tag" :class="group.businessRules[perm.key] ? `is-${group.businessRules[perm.key]}` : ''">
              {{ t(perm.labelKey) }}:
              {{ group.businessRules[perm.key] === 'allow' ? t('platform.ruleAllow') : group.businessRules[perm.key] === 'deny' ? t('platform.ruleDeny') : t('platform.ruleInherit') }}
            </span>
            <span v-for="quota in QUOTA_ITEMS" :key="quota.key" class="policy-tag">
              {{ t(quota.labelKey) }}:
              {{ group.quotaOverrides[quota.key] === undefined ? t('platform.quotaInherit') : group.quotaOverrides[quota.key] === null ? t('platform.quotaUnlimited') : group.quotaOverrides[quota.key] }}
            </span>
          </div>
        </article>
      </div>
    </section>
  </div>
</template>

<style scoped>
.group-editor-form {
  display: grid;
  gap: 14px;
}

.policy-subgrid {
  align-items: start;
  border-top: 1px solid var(--ui-border);
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  padding-top: 12px;
}

.quota-field {
  align-content: start;
  display: grid;
  gap: 6px;
}

.quota-field input {
  font-variant-numeric: tabular-nums;
}

.quota-field small {
  color: var(--ui-text-subtle);
  font-size: 11px;
}

.group-card-list {
  display: grid;
  gap: 10px;
}

.group-card {
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-md);
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  transition: border-color var(--ui-dur-fast) var(--ui-ease);
}

.group-card:hover {
  border-color: var(--ui-border-strong);
}

.group-card-head {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: space-between;
}

.group-card-head > div:first-child {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.group-card-head code {
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11.5px;
  padding: 2px 6px;
}

.group-members-badge {
  background: var(--ui-accent-soft);
  border: 1px solid color-mix(in srgb, var(--ui-accent) 28%, transparent);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-accent);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  padding: 2px 7px;
}

.group-meta-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.policy-tag {
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text-muted);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  padding: 3px 8px;
}

.policy-tag.is-allow {
  background: var(--ui-success-soft);
  border-color: color-mix(in srgb, var(--ui-success) 28%, transparent);
  color: var(--ui-success);
}

.policy-tag.is-deny {
  background: var(--ui-danger-soft);
  border-color: color-mix(in srgb, var(--ui-danger) 28%, transparent);
  color: var(--ui-danger);
}

.row-actions {
  display: flex;
  gap: 6px;
}
</style>
