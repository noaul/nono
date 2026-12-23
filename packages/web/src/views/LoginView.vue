<script setup lang="ts">
import { ref } from 'vue';
import { ArrowLeft, Fingerprint } from '@lucide/vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { requiresDocumentNavigation, resolveInternalRedirect } from '@/utils/redirect';
import { useI18n } from '@/composables/useI18n';

const { t } = useI18n();

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();
const username = ref('admin');
const password = ref('');
const error = ref('');
const isPasskeyLoading = ref(false);

async function enterApplication() {
  const requested = resolveInternalRedirect(route.query.next, '/dashboard');
  const nextPath = (requested === '/admin' || requested.startsWith('/admin/')) && !auth.canAccessPlatform
    ? '/dashboard'
    : requested;
  if (requiresDocumentNavigation(nextPath)) {
    window.location.assign(nextPath);
    return;
  }
  await router.push(nextPath);
}

async function submit() {
  error.value = '';
  try {
    await auth.login({ username: username.value, password: password.value });
    await enterApplication();
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('auth.signInFailed');
  }
}

async function loginWithPasskey() {
  if (isPasskeyLoading.value) return;
  error.value = '';
  isPasskeyLoading.value = true;
  try {
    await auth.loginWithPasskey();
    await enterApplication();
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('auth.passkeyFailed');
  } finally {
    isPasskeyLoading.value = false;
  }
}
</script>

<template>
  <main class="auth-page">
    <form class="auth-card" @submit.prevent="submit">
      <header class="auth-header">
        <div class="auth-brand-mark" aria-hidden="true">
          <svg viewBox="-24 -24 560 560" width="26" height="26" fill="none">
            <path
              d="M103 263c0-69 48-121 116-121 54 0 88 29 117 78 18 31 34 48 57 48 22 0 38-15 38-38 0-25-18-41-44-41-19 0-33 8-47 24l-38-55c24-27 54-42 94-42 70 0 116 45 116 112 0 65-45 112-109 112-54 0-88-29-117-78-18-31-34-48-57-48-25 0-43 18-43 45 0 28 20 47 48 47 20 0 36-8 52-25l38 55c-26 28-59 43-101 43-70 0-120-48-120-116Z"
              fill="currentColor"
              opacity="0.34"
            />
            <path
              d="M103 263c0-69 48-121 116-121 54 0 88 29 117 78 18 31 34 48 57 48 22 0 38-15 38-38 0-25-18-41-44-41-19 0-33 8-47 24"
              stroke="currentColor"
              stroke-linecap="round"
              stroke-width="72"
            />
            <circle cx="402" cy="132" r="20" fill="currentColor" />
          </svg>
        </div>
        <h1>{{ t('auth.signInTitle') }}</h1>
        <p class="auth-subtitle">{{ t('auth.signInSubtitle') }}</p>
      </header>
      <p v-if="auth.setupRequired" class="notice">{{ t('auth.setupNotice') }}</p>
      <p v-if="error" class="error">{{ error }}</p>
      <template v-if="auth.loginMethods.includes('password')">
        <div class="field">
          <label>{{ t('auth.username') }}</label>
          <input v-model="username" autocomplete="username" />
        </div>
        <div class="field">
          <label>{{ t('auth.password') }}</label>
          <input v-model="password" type="password" autocomplete="current-password" />
        </div>
        <button class="button" type="submit">{{ t('auth.signIn') }}</button>
      </template>
      <div v-if="auth.loginMethods.includes('password') && auth.loginMethods.includes('passkey')" class="auth-divider"><span>{{ t('auth.or') }}</span></div>
      <button v-if="auth.loginMethods.includes('passkey')" class="button secondary passkey-login" data-testid="passkey-login" type="button" :disabled="isPasskeyLoading" @click="loginWithPasskey">
        <Fingerprint :size="18" /> {{ isPasskeyLoading ? t('auth.passkeyVerifying') : t('auth.usePasskey') }}
      </button>
      <footer class="auth-footer">
        <a class="auth-footer-link" href="/"><ArrowLeft :size="14" /> {{ t('auth.backHome') }}</a>
        <div class="auth-footer-actions">
          <RouterLink v-if="auth.registrationOpen" class="auth-footer-link" data-testid="register-link" to="/register">
            {{ t('auth.createAccount') }}
          </RouterLink>
          <RouterLink v-if="auth.setupRequired" class="auth-footer-link" to="/setup">
            {{ t('auth.initAdmin') }}
          </RouterLink>
        </div>
      </footer>
    </form>
  </main>
</template>

<style scoped>
.auth-divider {
  align-items: center;
  color: var(--ui-text-subtle);
  display: grid;
  font-size: 12px;
  gap: 10px;
  grid-template-columns: 1fr auto 1fr;
}

.auth-divider::before,
.auth-divider::after {
  background: var(--ui-border);
  content: '';
  height: 1px;
}

.passkey-login {
  align-items: center;
  display: inline-flex;
  gap: 8px;
  justify-content: center;
}

.auth-footer-actions {
  align-items: center;
  display: inline-flex;
  gap: 14px;
}
</style>
