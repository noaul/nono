<script setup lang="ts">
import { useMobileBackLayer } from '@/mobile/back-layers';
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { Lock } from '@lucide/vue';
import type { Folder, Link } from '@/api/types';
import { apiRequest, jsonBody } from '@/api/client';
import { useI18n } from '@/composables/useI18n';

const props = defineProps<{ folder: Folder; username: string; spaceSlug?: string }>();
const emit = defineEmits<{ close: []; verified: [links: Link[], subtree: Record<number, Link[]>] }>();
useMobileBackLayer(() => true, () => emit('close'));

const { t } = useI18n();

const rootRef = ref<HTMLElement | null>(null);
const password = ref('');
const error = ref('');

async function verify() {
  error.value = '';
  try {
    const suffix = props.spaceSlug ? `?space=${encodeURIComponent(props.spaceSlug)}` : '';
    const result = await apiRequest<{ verified: boolean; links: Link[]; subtree?: Record<number, Link[]> }>(
      `/api/navigation/${encodeURIComponent(props.username)}/folder/${props.folder.id}/verify${suffix}`,
      { method: 'POST', body: jsonBody({ password: password.value }) },
    );
    if (!result.verified) {
      error.value = t('folder.wrongPassword');
      return;
    }
    emit('verified', result.links, result.subtree || {});
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : t('folder.verifyFailed');
  }
}

function trapFocus(event: KeyboardEvent) {
  const modal = rootRef.value;
  if (!modal) return;
  const focusables = Array.from(
    modal.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'),
  );
  if (!focusables.length) {
    event.preventDefault();
    modal.focus();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !modal.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !modal.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.stopPropagation();
    emit('close');
    return;
  }
  if (event.key === 'Tab') trapFocus(event);
}

let lastFocused: HTMLElement | null = null;

onMounted(() => {
  lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  window.addEventListener('keydown', onKeydown, true);
  rootRef.value?.querySelector<HTMLElement>('input')?.focus();
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown, true);
  lastFocused?.focus();
});
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <form ref="rootRef" class="modal" role="dialog" aria-modal="true" :aria-label="folder.name" tabindex="-1" @submit.prevent="verify">
      <div class="modal-head">
        <div class="modal-icon-lock">
          <Lock :size="22" />
        </div>
        <h2>{{ folder.name }}</h2>
      </div>
      <p v-if="folder.passwordHint" class="password-hint">{{ t('folder.hint', { hint: folder.passwordHint }) }}</p>
      <p v-if="error" class="error">{{ error }}</p>
      <div class="field">
        <label>{{ t('folder.enterPassword') }}</label>
        <input v-model="password" type="password" autofocus placeholder="••••••" />
      </div>
      <div class="toolbar modal-actions">
        <button class="button" type="submit">{{ t('folder.confirmUnlock') }}</button>
        <button class="button secondary" type="button" @click="emit('close')">{{ t('common.cancel') }}</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.modal-backdrop {
  align-items: center;
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  background: rgba(var(--public-overlay-rgb, 8, 12, 18), 0.48);
  display: grid;
  inset: 0;
  padding: 24px;
  position: fixed;
  z-index: 120;
  animation: fadeIn 0.2s ease-out;
}

.modal {
  background: rgba(var(--public-card-color-rgb, 247, 248, 251), var(--public-card-opacity, 0.26));
  border: 1px solid rgba(var(--public-border-rgb, 51, 65, 61), 0.38);
  border-radius: var(--public-card-radius, 8px);
  color: var(--public-bookmark-text, #ffffff);
  display: grid;
  gap: 20px;
  margin: 0 auto;
  max-width: 380px;
  padding: 28px;
  width: 100%;
  box-shadow: 0 24px 60px rgba(var(--public-shadow-rgb, 5, 15, 18), 0.28), inset 0 1px 0 rgba(var(--public-highlight-rgb, 255, 255, 255), 0.58);
  animation: modal-pop 0.28s var(--ui-ease);
}

.modal-head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.modal-icon-lock {
  background: rgba(var(--public-hover-rgb, 255, 255, 255), 0.18);
  border: 1px solid rgba(var(--public-border-rgb, 255, 255, 255), 0.24);
  color: rgba(var(--public-folder-text-rgb, 255, 255, 255), 0.9);
  width: 44px;
  height: 44px;
  border-radius: 8px;
  display: grid;
  place-items: center;
}

.modal h2 {
  font-size: var(--public-folder-text-size, 18px);
  font-weight: 600;
  margin: 0;
  color: var(--public-folder-text, #ffffff);
}

.password-hint {
  color: rgba(var(--public-bookmark-text-rgb, 255, 255, 255), 0.78);
  font-size: calc(var(--public-bookmark-text-size, 14px) - 1px);
  margin: 0;
  line-height: 1.4;
  background: rgba(var(--public-hover-rgb, 255, 255, 255), 0.18);
  padding: 8px 12px;
  border-radius: 6px;
  border-left: 3px solid rgba(var(--accent-rgb), 0.42);
}

.modal .field label {
  color: rgba(var(--public-bookmark-text-rgb, 255, 255, 255), 0.82);
  font-size: var(--public-bookmark-text-size, 14px);
}

.modal .field input {
  background: rgba(var(--public-highlight-rgb, 255, 255, 255), 0.34);
  border-color: rgba(var(--public-border-rgb, 51, 65, 61), 0.34);
  color: var(--public-bookmark-text, #17211d);
}

.modal .field input:focus {
  background: rgba(var(--public-highlight-rgb, 255, 255, 255), 0.46);
  border-color: rgba(var(--accent-rgb), 0.72);
  box-shadow: 0 0 0 3px rgba(var(--accent-rgb), 0.18);
}

.modal .field input::placeholder {
  color: rgba(var(--public-bookmark-text-rgb, 82, 97, 92), 0.48);
}

.modal .button.secondary {
  background: rgba(var(--public-hover-rgb, 255, 255, 255), 0.28);
  border-color: rgba(var(--public-border-rgb, 51, 65, 61), 0.3);
  color: var(--public-bookmark-text, #26332f);
}

.modal .button.secondary:hover {
  background: rgba(var(--public-hover-rgb, 255, 255, 255), 0.42);
  border-color: rgba(var(--public-border-rgb, 51, 65, 61), 0.44);
}

.modal-actions {
  margin-top: 6px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.modal-actions .button {
  width: 100%;
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes modal-pop {
  from { transform: translateY(14px) scale(0.94); opacity: 0; }
  to { transform: translateY(0) scale(1); opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .modal-backdrop,
  .modal {
    animation: none;
  }
}
</style>
