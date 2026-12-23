<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { ExternalLink, Save, ShieldCheck, UserPlus } from '@lucide/vue';
import { apiRequest, jsonBody } from '@/api/client';
import type { AdminConfig } from '@/api/types';
import AdminStateBanner from '@/components/admin/AdminStateBanner.vue';
import { useAuthStore } from '@/stores/auth';
import { useI18n } from '@/composables/useI18n';

const { t } = useI18n();
const auth = useAuthStore();

const allowRegistration = ref(false);
const loaded = ref(false);
const busy = ref(false);
const error = ref('');
const message = ref('');

async function load() {
  busy.value = true;
  error.value = '';
  try {
    const config = await apiRequest<AdminConfig>('/api/admin/config');
    allowRegistration.value = Boolean(config.allowRegistration);
    auth.allowRegistration = allowRegistration.value;
    auth.registrationOpen = Boolean(!auth.setupRequired && allowRegistration.value);
    loaded.value = true;
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('users.loadFailed');
  } finally {
    busy.value = false;
  }
}

async function save() {
  if (!loaded.value || busy.value || !auth.isPlatformOwner) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    const updated = await apiRequest<AdminConfig>('/api/admin/config', {
      method: 'PUT',
      body: jsonBody({ allowRegistration: allowRegistration.value }),
    });
    allowRegistration.value = Boolean(updated.allowRegistration);
    auth.allowRegistration = allowRegistration.value;
    auth.registrationOpen = Boolean(!auth.setupRequired && allowRegistration.value);
    message.value = t('platform.policySaved');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

onMounted(() => { void load(); });
</script>

<template>
  <div class="admin-page-stack" data-testid="platform-registration-page">
    <AdminStateBanner v-if="error" :message="error" tone="error" />
    <AdminStateBanner v-if="message" :message="message" tone="success" />

    <section class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><UserPlus :size="18" /> {{ t('platform.titleRegistration') }}</h2>
        <a class="button secondary compact" href="/register" target="_blank" rel="noreferrer">
          <ExternalLink :size="14" /> {{ t('platform.openRegisterPage') }}
        </a>
      </header>

      <button v-if="!loaded" class="button secondary" type="button" :disabled="busy" @click="void load()">
        {{ busy ? t('common.loading') : t('common.retry') }}
      </button>

      <form v-else class="registration-policy-form" data-testid="registration-form" @submit.prevent="save">
        <div class="status-strip">
          <span>{{ t('platform.registrationStatusLabel') }}</span>
          <strong class="status-pill" :class="allowRegistration ? 'is-on' : 'is-off'" data-testid="registration-status-badge">
            {{ allowRegistration ? t('platform.registrationOpen') : t('platform.registrationClosed') }}
          </strong>
        </div>

        <label class="switch-row">
          <input v-model="allowRegistration" data-testid="allow-registration" type="checkbox" :disabled="busy || !auth.isPlatformOwner" />
          <span>
            <strong>{{ t('users.allowRegistration') }}</strong>
            <small>{{ t('users.registrationHint') }}</small>
          </span>
        </label>

        <div class="admin-section-actions">
          <button class="button" data-testid="save-registration" type="submit" :disabled="busy || !auth.isPlatformOwner">
            <Save :size="16" /> {{ busy ? t('common.saving') : t('common.save') }}
          </button>
        </div>
      </form>
    </section>

    <section class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><ShieldCheck :size="18" /> {{ t('platform.registrationRulesTitle') }}</h2>
      </header>
      <ul class="policy-rules-list">
        <li>{{ t('platform.registrationRuleAddress') }}</li>
        <li>{{ t('platform.registrationRuleRole') }}</li>
        <li>{{ t('platform.registrationRuleRate') }}</li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.registration-policy-form {
  display: grid;
  gap: 14px;
}

.status-strip {
  align-items: center;
  background: var(--ui-surface-sunken);
  border-radius: var(--ui-radius-sm);
  display: flex;
  font-size: 13px;
  justify-content: space-between;
  padding: 10px 14px;
}

.status-pill {
  border-radius: var(--ui-radius-sm);
  font-size: 12px;
  padding: 3px 9px;
}

.status-pill.is-on {
  background: color-mix(in srgb, var(--ui-success) 16%, transparent);
  color: var(--ui-success);
}

.status-pill.is-off {
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  color: var(--ui-text-muted);
}

.policy-rules-list {
  color: var(--ui-text-muted);
  display: grid;
  font-size: 13px;
  gap: 8px;
  margin: 0;
  padding-left: 18px;
}
</style>
