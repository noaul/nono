<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from '@/composables/useI18n';

type Widget = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  remove: (id: string) => void;
  reset: (id: string) => void;
};
const props = defineProps<{ siteKey: string }>();
const emit = defineEmits<{ token: [value: string] }>();
const { t } = useI18n();
const host = ref<HTMLElement | null>(null);
const failed = ref(false);
const api = () => (window as Window & { turnstile?: Widget }).turnstile;
let widgetId: string | undefined;
let script: HTMLScriptElement | undefined;

function invalidate() { emit('token', ''); }
function fail() { invalidate(); failed.value = true; }
function render() {
  if (!host.value) return;
  if (!api()) return fail();
  try {
    widgetId = api()!.render(host.value, {
      sitekey: props.siteKey, action: 'register', size: 'flexible', theme: 'auto',
      callback: (value: string) => { failed.value = false; emit('token', value); },
      'expired-callback': invalidate, 'timeout-callback': invalidate, 'error-callback': fail,
    });
  } catch { fail(); }
}
function load() {
  failed.value = false;
  if (api()) return render();
  script?.remove();
  script = document.createElement('script');
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  script.async = true;
  script.onload = render;
  script.onerror = fail;
  document.head.append(script);
}
function reset() {
  invalidate();
  failed.value = false;
  if (widgetId !== undefined && api()) api()!.reset(widgetId);
  else load();
}
defineExpose({ reset });
onMounted(load);
onBeforeUnmount(() => {
  if (script) { script.onload = null; script.onerror = null; script.remove(); }
  if (widgetId !== undefined) api()?.remove(widgetId);
});
</script>

<template>
  <div class="turnstile-box">
    <div ref="host" class="turnstile-host" />
    <div v-if="failed" role="alert" class="error turnstile-error">
      <span>{{ t('signup.challengeFailed') }}</span>
      <button class="button secondary turnstile-retry" type="button" @click="reset">{{ t('common.retry') }}</button>
    </div>
  </div>
</template>

<style scoped>
.turnstile-box {
  display: grid;
  gap: 8px;
  min-width: 0;
  width: 100%;
}

.turnstile-host {
  min-width: 0;
  overflow: hidden;
  width: 100%;
}

.turnstile-error {
  align-items: center;
  display: flex;
  gap: 10px;
  justify-content: space-between;
}

.turnstile-retry {
  flex: 0 0 auto;
  font-size: 12.5px;
  height: var(--ui-control-h-sm);
  min-height: var(--ui-control-h-sm);
  padding: 0 12px;
}
</style>
