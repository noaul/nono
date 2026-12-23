<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Fingerprint, KeyRound, LogOut, Save, ShieldCheck } from '@lucide/vue';
import { apiRequest, jsonBody } from '@/api/client';
import type { AdminConfig, LoginPolicyPayload, ManagedUser } from '@/api/types';
import AdminStateBanner from '@/components/admin/AdminStateBanner.vue';
import { useAuthStore } from '@/stores/auth';
import { useConfirm } from '@/composables/useConfirm';
import { useI18n } from '@/composables/useI18n';

const { t } = useI18n();
const auth = useAuthStore();
const confirmApi = useConfirm();

const theme = ref<'auto' | 'light' | 'dark'>('auto');
const loginMethods = ref<Array<'password' | 'passkey'>>(['password', 'passkey']);
const ownerPasswordAvailable = ref(true);
const ownerPasskeyAvailable = ref(true);
const users = ref<ManagedUser[]>([]);
const selectedUserId = ref<number>(0);
const loaded = ref(false);
const busy = ref(false);
const error = ref('');
const message = ref('');

const canSaveLoginMethods = computed(() => (
  loginMethods.value.length > 0 && (
    (loginMethods.value.includes('password') && ownerPasswordAvailable.value)
    || (loginMethods.value.includes('passkey') && ownerPasskeyAvailable.value)
  )
));

function toggleMethod(method: 'password' | 'passkey') {
  loginMethods.value = loginMethods.value.includes(method)
    ? loginMethods.value.filter((item) => item !== method)
    : [...loginMethods.value, method];
}

async function load() {
  busy.value = true;
  error.value = '';
  try {
    const [config, memberList, loginPolicy] = await Promise.all([
      apiRequest<AdminConfig>('/api/admin/config'),
      apiRequest<ManagedUser[]>('/api/admin/users'),
      apiRequest<LoginPolicyPayload>('/api/admin/login-policy').catch(() => null),
    ]);
    theme.value = config.settings?.theme || 'auto';
    users.value = memberList;
    if (loginPolicy) {
      loginMethods.value = [...loginPolicy.loginMethods];
      ownerPasswordAvailable.value = loginPolicy.ownerPasswordAvailable;
      ownerPasskeyAvailable.value = loginPolicy.ownerPasskeyAvailable;
      auth.loginMethods = [...loginPolicy.loginMethods];
    } else {
      loginMethods.value = auth.loginMethods.filter((m): m is 'password' | 'passkey' => m === 'password' || m === 'passkey');
    }
    if (!selectedUserId.value && memberList.length) selectedUserId.value = memberList[0].id;
    loaded.value = true;
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.loadFailed');
  } finally {
    busy.value = false;
  }
}

async function saveLoginMethods() {
  if (busy.value || !auth.isPlatformOwner || !canSaveLoginMethods.value) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    const updated = await apiRequest<LoginPolicyPayload>('/api/admin/login-policy', {
      method: 'PUT',
      body: jsonBody({ loginMethods: loginMethods.value }),
    });
    loginMethods.value = [...updated.loginMethods];
    ownerPasswordAvailable.value = updated.ownerPasswordAvailable;
    ownerPasskeyAvailable.value = updated.ownerPasskeyAvailable;
    auth.loginMethods = [...updated.loginMethods];
    message.value = t('platform.policySaved');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

async function saveTheme() {
  if (busy.value || !auth.isPlatformOwner) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    const updated = await apiRequest<AdminConfig>('/api/admin/config', {
      method: 'PUT',
      body: jsonBody({ settings: { theme: theme.value } }),
    });
    theme.value = updated.settings?.theme || theme.value;
    message.value = t('platform.policySaved');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

async function revokeSelectedUserSessions() {
  const target = users.value.find((user) => user.id === selectedUserId.value);
  if (!target || busy.value) return;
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

onMounted(() => { void load(); });
</script>

<template>
  <div class="admin-page-stack" data-testid="platform-login-policy-page">
    <AdminStateBanner v-if="error" :message="error" tone="error" />
    <AdminStateBanner v-if="message" :message="message" tone="success" />

    <section class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><KeyRound :size="18" /> {{ t('platform.loginMethodsTitle') }}</h2>
        <button
          v-if="auth.isPlatformOwner"
          class="button compact"
          data-testid="save-login-methods"
          type="button"
          :disabled="busy || !loaded || !canSaveLoginMethods"
          @click="saveLoginMethods"
        >
          <Save :size="15" /> {{ t('common.save') }}
        </button>
      </header>
      <div class="method-grid">
        <label class="switch-row">
          <input
            type="checkbox"
            data-testid="login-method-password"
            :checked="loginMethods.includes('password')"
            :disabled="busy || !auth.isPlatformOwner"
            @change="toggleMethod('password')"
          />
          <span>
            <strong><KeyRound :size="14" /> {{ t('platform.loginMethodPassword') }}</strong>
            <small>{{ ownerPasswordAvailable ? (loginMethods.includes('password') ? t('platform.featureEnabled') : t('platform.featureDisabled')) : t('platform.ownerUnavailable') }}</small>
          </span>
        </label>
        <label class="switch-row">
          <input
            type="checkbox"
            data-testid="login-method-passkey"
            :checked="loginMethods.includes('passkey')"
            :disabled="busy || !auth.isPlatformOwner"
            @change="toggleMethod('passkey')"
          />
          <span>
            <strong><Fingerprint :size="14" /> {{ t('platform.loginMethodPasskey') }}</strong>
            <small>{{ ownerPasskeyAvailable ? (loginMethods.includes('passkey') ? t('platform.featureEnabled') : t('platform.featureDisabled')) : t('platform.ownerUnavailable') }}</small>
          </span>
        </label>
      </div>
      <small class="guard-hint">{{ t('platform.loginMethodsGuardHint') }}</small>
    </section>

    <section class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><ShieldCheck :size="18" /> {{ t('platform.loginPolicySummaryTitle') }}</h2>
      </header>
      <ul class="policy-list">
        <li>{{ t('platform.loginPolicyPasswordRule') }}</li>
        <li>{{ t('platform.loginPolicySessionRule') }}</li>
        <li>{{ t('platform.registrationRuleRate') }}</li>
      </ul>

      <form v-if="loaded" class="theme-row" @submit.prevent="saveTheme">
        <label class="field">
          <span>{{ t('platform.defaultThemeLabel') }}</span>
          <select v-model="theme" data-testid="login-policy-theme" :disabled="busy || !auth.isPlatformOwner">
            <option value="auto">{{ t('platform.themeAuto') }}</option>
            <option value="light">{{ t('platform.themeLight') }}</option>
            <option value="dark">{{ t('platform.themeDark') }}</option>
          </select>
        </label>
        <button class="button" data-testid="save-login-policy" type="submit" :disabled="busy || !auth.isPlatformOwner">
          <Save :size="16" /> {{ t('common.save') }}
        </button>
      </form>
    </section>

    <section v-if="users.length" class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><LogOut :size="18" /> {{ t('platform.loginPolicyRevokeTitle') }}</h2>
      </header>
      <div class="revoke-row">
        <select v-model.number="selectedUserId" data-testid="revoke-user-select" :disabled="busy">
          <option v-for="user in users" :key="user.id" :value="user.id">
            {{ user.username }} ({{ user.displayName }})
          </option>
        </select>
        <button class="button danger" data-testid="revoke-user-sessions-btn" type="button" :disabled="busy || !selectedUserId" @click="revokeSelectedUserSessions">
          <LogOut :size="16" /> {{ t('platform.revokeSessions') }}
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.method-grid {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
}

.guard-hint {
  color: var(--ui-text-subtle);
  font-size: 11.5px;
}

.policy-list {
  color: var(--ui-text-muted);
  display: grid;
  font-size: 13px;
  gap: 7px;
  margin: 0;
  padding-left: 18px;
}

.theme-row {
  align-items: end;
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(200px, 320px) auto;
  justify-content: start;
}

.revoke-row {
  align-items: center;
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(200px, 320px) auto;
  justify-content: start;
}

@media (max-width: 767px) {
  .theme-row,
  .revoke-row {
    grid-template-columns: 1fr;
  }
}
</style>
