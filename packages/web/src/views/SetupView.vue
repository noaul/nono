<script setup lang="ts">
import { reactive, ref } from 'vue';
import { ArrowLeft } from '@lucide/vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { useI18n } from '@/composables/useI18n';

const { t } = useI18n();

const auth = useAuthStore();
const router = useRouter();
const form = reactive({ username: 'admin', email: 'admin@nono.local', displayName: 'NoNo Admin', password: '', bootstrapToken: '' });
const error = ref('');

async function submit() {
  error.value = '';
  try {
    await auth.setup(form);
    await router.push('/dashboard');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('auth.setupFailed');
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
        <h1>{{ t('auth.initAdmin') }}</h1>
        <p class="auth-subtitle">{{ t('auth.setupSubtitle') }}</p>
      </header>
      <p v-if="error" class="error">{{ error }}</p>
      <div class="field"><label>{{ t('auth.username') }}</label><input v-model="form.username" /></div>
      <div class="field"><label>{{ t('auth.email') }}</label><input v-model="form.email" type="email" /></div>
      <div class="field"><label>{{ t('auth.displayName') }}</label><input v-model="form.displayName" /></div>
      <div class="field"><label>{{ t('auth.password') }}</label><input v-model="form.password" type="password" autocomplete="new-password" /></div>
      <div class="field"><label>{{ t('auth.bootstrapToken') }}</label><input v-model="form.bootstrapToken" type="password" autocomplete="off" /></div>
      <button class="button" type="submit">{{ t('auth.createAdmin') }}</button>
      <footer class="auth-footer">
        <a class="auth-footer-link" href="/"><ArrowLeft :size="14" /> {{ t('auth.backHome') }}</a>
        <RouterLink class="auth-footer-link" to="/login">{{ t('auth.backToSignIn') }}</RouterLink>
      </footer>
    </form>
  </main>
</template>
