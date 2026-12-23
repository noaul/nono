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
  display: grid;
  grid-template-columns: minmax(120px, 1fr) auto auto minmax(150px, 1fr) 96px;
  gap: 16px;
  align-items: center;
}
.guest-access-section + .guest-access-section { border-top: 1px solid var(--admin-border); padding-top: 16px; }
.access-name { display: grid; gap: 4px; min-width: 0; overflow-wrap: anywhere; }
.access-name small { color: var(--admin-text-muted); }
.access-toggle { display: flex; align-items: center; justify-content: space-between; gap: 8px; cursor: pointer; }
.access-toggle input {
  appearance: none;
  width: 36px;
  height: 21px;
  margin: 0;
  border-radius: 12px;
  background: var(--admin-text-muted);
  cursor: pointer;
  padding: 3px;
  border: 0;
}
.access-toggle input::before {
  content: '';
  display: block;
  width: 15px;
  height: 15px;
  background: white;
  border-radius: 50%;
  transition: transform .15s;
}
.access-toggle input:checked { background: var(--admin-accent); }
.access-toggle input:checked::before { transform: translateX(15px); }
.access-toggle input:disabled { opacity: .4; cursor: default; }
[role="alert"] { color: var(--admin-danger); grid-column: 1 / -1; }
@media (max-width: 1050px) {
  .guest-access-section { grid-template-columns: minmax(0, 1fr) minmax(104px, .7fr); gap: 12px 20px; }
  .access-name { grid-column: 1 / -1; }
}
</style>
