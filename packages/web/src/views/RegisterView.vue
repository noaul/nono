<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { ArrowLeft } from '@lucide/vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { useI18n } from '@/composables/useI18n';
import { validateAccountAddress } from '@/utils/address';

const { t } = useI18n();

const auth = useAuthStore();
const router = useRouter();
const form = reactive({ username: '', email: '', displayName: '', password: '' });
const error = ref('');
const message = ref('');
const submitting = ref(false);

const trimmedUsername = computed(() => form.username.trim());
const addressStatus = computed(() => validateAccountAddress(form.username));
const addressPreview = computed(() => {
  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  const path = `/${trimmedUsername.value || 'your-name'}`;
  return origin ? `${origin}${path}` : path;
});
const canSubmit = computed(() => (
  auth.registrationOpen
  && !submitting.value
  && addressStatus.value === 'ok'
  && Boolean(form.email.trim())
  && Boolean(form.password)
));

async function submit() {
  if (!auth.registrationOpen || submitting.value) return;
  error.value = '';
  message.value = '';
  if (addressStatus.value === 'reserved') {
    error.value = t('auth.addressReserved');
    return;
  }
  if (addressStatus.value !== 'ok') {
    error.value = t('auth.addressInvalid');
    return;
  }
  submitting.value = true;
  try {
    await auth.register({
      username: trimmedUsername.value,
      email: form.email.trim(),
      displayName: form.displayName.trim() || undefined,
      password: form.password,
    });
    message.value = t('auth.registerOk');
    await router.push('/login');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('auth.registerFailed');
  } finally {
    submitting.value = false;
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
        <h1>{{ t('auth.registerTitle') }}</h1>
        <p class="auth-subtitle">{{ t('auth.registerSubtitle') }}</p>
      </header>

      <div v-if="!auth.registrationOpen" class="notice" data-testid="registration-closed" role="status">
        <strong>{{ t('auth.registrationClosed') }}</strong>
        <p class="closed-hint">{{ t('auth.registrationClosedHint') }}</p>
      </div>

      <template v-else>
        <p v-if="error" class="error">{{ error }}</p>
        <p v-if="message" class="notice">{{ message }}</p>
        <div class="field">
          <label for="register-username">{{ t('auth.username') }}</label>
          <input
            id="register-username"
            v-model="form.username"
            data-testid="register-username"
            autocomplete="username"
            spellcheck="false"
            maxlength="40"
            required
          />
          <small class="register-hint" data-testid="address-preview">
            {{ t('auth.addressPreview', { path: addressPreview }) }}
          </small>
          <small v-if="addressStatus === 'reserved'" class="register-error" data-testid="address-error">
            {{ t('auth.addressReserved') }}
          </small>
          <small v-else-if="addressStatus === 'invalid'" class="register-error" data-testid="address-error">
            {{ t('auth.addressInvalid') }}
          </small>
          <small v-else class="register-hint">{{ t('auth.addressRule') }}</small>
        </div>
        <div class="field">
          <label for="register-email">{{ t('auth.email') }}</label>
          <input id="register-email" v-model="form.email" data-testid="register-email" type="email" autocomplete="email" required />
        </div>
        <div class="field">
          <label for="register-display-name">{{ t('auth.displayName') }}</label>
          <input id="register-display-name" v-model="form.displayName" data-testid="register-display-name" maxlength="80" />
        </div>
        <div class="field">
          <label for="register-password">{{ t('auth.password') }}</label>
          <input id="register-password" v-model="form.password" data-testid="register-password" type="password" autocomplete="new-password" required />
          <small class="register-hint">{{ t('auth.passwordRule') }}</small>
        </div>
        <button class="button" data-testid="register-submit" type="submit" :disabled="!canSubmit">
          {{ t('auth.register') }}
        </button>
      </template>

      <footer class="auth-footer">
        <a class="auth-footer-link" href="/"><ArrowLeft :size="14" /> {{ t('auth.backHome') }}</a>
        <RouterLink class="auth-footer-link" to="/login">{{ t('auth.backToSignIn') }}</RouterLink>
      </footer>
    </form>
  </main>
</template>

<style scoped>
.register-hint {
  color: var(--ui-text-subtle);
  font-size: 11.5px;
  line-height: 1.4;
}

.register-error {
  color: var(--ui-danger);
  font-size: 11.5px;
  line-height: 1.4;
}

.closed-hint {
  margin: 4px 0 0;
}
</style>
