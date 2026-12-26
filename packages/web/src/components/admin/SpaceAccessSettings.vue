<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { Save } from '@lucide/vue';
import { apiRequest, jsonBody } from '@/api/client';
import type { Space, Site } from '@/api/types';
import { useI18n } from '@/composables/useI18n';
import { useAuthStore } from '@/stores/auth';
import { spacePath } from '@/utils/spaceAddress';

type Access = Pick<Site, 'splashEnabled' | 'guestAccessEnabled' | 'guestAccessPasswordSet'>;
type Row = Space & Access & { password: string; saving: boolean; saved: boolean; error: string };
const rows = ref<Row[]>([]);
const error = ref('');
const auth = useAuthStore();
const { t } = useI18n();

async function load() {
  error.value = '';
  try {
    const { items } = await apiRequest<{ items: (Space & Access)[] }>('/api/admin/spaces/access');
    rows.value = items.map(space => ({ ...space, password: '', saving: false, saved: false, error: '' }));
  } catch {
    error.value = t('account.guestLoadFailed');
  }
}

function resetPassword(row: Row) {
  if (!row.splashEnabled) row.guestAccessEnabled = false;
  if (!row.guestAccessEnabled) row.password = '';
}

function invalid(row: Row) {
  if (!row.guestAccessEnabled || (!row.password && row.guestAccessPasswordSet)) return false;
  return row.password.length < 4;
}

async function save(row: Row) {
  if (row.saving || invalid(row)) return;
  row.saving = true;
  row.error = '';
  row.saved = false;
  try {
    const result = await apiRequest<Site>('/api/admin/site', {
      method: 'PUT',
      headers: { 'x-space-id': String(row.id) },
      body: jsonBody({
        splashEnabled: row.splashEnabled,
        guestAccessEnabled: row.guestAccessEnabled,
        ...(row.guestAccessEnabled && row.password ? { guestAccessPassword: row.password } : {}),
      }),
    });
    row.guestAccessPasswordSet = result.guestAccessPasswordSet;
    row.password = '';
    row.saved = true;
  } catch {
    row.error = t('account.guestSaveFailed');
  } finally {
    row.saving = false;
  }
}

onMounted(load);
</script>

<template>
  <div v-if="error" class="admin-section" role="alert">
    {{ error }} <button class="button secondary" type="button" @click="load">{{ t('common.retry') }}</button>
  </div>
  <form v-for="row in rows" :key="row.id" class="admin-section guest-access-section"
    :data-space-id="row.id" :aria-label="row.name" @submit.prevent="save(row)" @input="row.saved = false; row.error = ''">
    <div class="access-name">
      <strong>{{ row.name }}</strong>
      <small>{{ spacePath(auth.user?.username || '', row) }}<template v-if="row.visibility === 'private'"> · {{ t('spaces.privateBadge') }}</template></small>
    </div>
    <label class="access-toggle">
      {{ t('account.showSplash') }}
      <input v-model="row.splashEnabled" type="checkbox" role="switch" data-testid="splash-enabled" :disabled="row.saving" @change="resetPassword(row)" />
    </label>
    <label class="access-toggle">
      {{ t('account.requirePassword') }}
      <input v-model="row.guestAccessEnabled" type="checkbox" role="switch" data-testid="guest-access-enabled" :disabled="!row.splashEnabled || row.saving" @change="resetPassword(row)" />
    </label>
    <div class="field">
      <input v-model="row.password" data-testid="guest-access-password" type="password" autocomplete="new-password" minlength="4" maxlength="72"
        :aria-label="t('account.splash')" :disabled="!row.guestAccessEnabled || row.saving"
        :placeholder="!row.guestAccessEnabled ? t('account.disabled') : row.guestAccessPasswordSet ? t('account.keepCurrentPassword') : t('account.setMinPassword')" />
    </div>
    <button class="button" type="submit" data-testid="save-guest-access" :disabled="row.saving || invalid(row)">
      <Save :size="16" /> {{ row.saving ? t('common.saving') : row.saved ? t('account.accessSaved') : t('common.save') }}
    </button>
    <small v-if="row.error" role="alert">{{ row.error }}</small>
  </form>
</template>

<style scoped>
.guest-access-section {
  align-items: center;
  border-radius: var(--ui-radius-sm);
  display: grid;
  gap: 16px;
  grid-template-columns: minmax(120px, 1fr) auto auto minmax(150px, 1fr) 96px;
  padding: 6px 4px;
  transition: background-color var(--ui-dur-fast) var(--ui-ease);
}

.guest-access-section + .guest-access-section {
  border-top: 1px solid var(--ui-border);
  border-top-left-radius: 0;
  border-top-right-radius: 0;
  padding-top: 16px;
}

.access-name {
  display: grid;
  gap: 3px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.access-name strong {
  color: var(--ui-text);
  font-size: 13.5px;
  font-weight: 600;
}

.access-name small {
  color: var(--ui-text-muted);
  font-size: 12px;
}

.access-toggle {
  align-items: center;
  color: var(--ui-text-muted);
  cursor: pointer;
  display: flex;
  font-size: 12.5px;
  gap: 8px;
  justify-content: space-between;
}

.access-toggle input {
  appearance: none;
  background: var(--ui-border-strong);
  border: 0;
  border-radius: 999px;
  cursor: pointer;
  height: 21px;
  margin: 0;
  padding: 3px;
  transition: background-color var(--ui-dur-fast) var(--ui-ease);
  width: 36px;
}

.access-toggle input::before {
  background: var(--ui-surface);
  border-radius: 50%;
  box-shadow: var(--ui-shadow-sm);
  content: '';
  display: block;
  height: 15px;
  transition: transform var(--ui-dur-fast) var(--ui-ease);
  width: 15px;
}

.access-toggle input:checked {
  background: var(--ui-accent);
}

.access-toggle input:checked::before {
  transform: translateX(15px);
}

.access-toggle input:disabled {
  cursor: default;
  opacity: 0.4;
}

[role="alert"] {
  color: var(--ui-danger);
  font-size: 12.5px;
  grid-column: 1 / -1;
}

@media (max-width: 1050px) {
  .guest-access-section {
    gap: 12px 20px;
    grid-template-columns: minmax(0, 1fr) minmax(104px, 0.7fr);
  }
  .access-name {
    grid-column: 1 / -1;
  }
}
</style>
