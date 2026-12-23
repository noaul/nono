<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Check, ChevronsUpDown, Layers, Settings2 } from '@lucide/vue';
import { useSpacesStore } from '@/stores/spaces';
import { useAuthStore } from '@/stores/auth';
import { spacePath } from '@/utils/spaceAddress';
import { useI18n } from '@/composables/useI18n';

const props = defineProps<{ compact?: boolean }>();
const prefix = computed(() => props.compact ? 'content-space' : 'dashboard-space');
const { t } = useI18n();
const spaces = useSpacesStore();
const auth = useAuthStore();
const root = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const open = ref(false);
const username = computed(() => auth.user?.username || '');
const canSwitch = computed(() => spaces.activeSpaces.length > 1 || !spaces.activeSpace);

function choose(id: number) {
  spaces.selectSpace(id);
  dismiss();
}
function dismiss() {
  if (!open.value) return;
  open.value = false;
  trigger.value?.focus();
}
function focusLeft(event: FocusEvent) {
  if (event.relatedTarget instanceof Node && !root.value?.contains(event.relatedTarget)) open.value = false;
}
function outside(event: Event) {
  if (!root.value?.contains(event.target as Node)) open.value = false;
}
watch(() => spaces.activeSpaceId, () => { open.value = false; });
onMounted(() => document.addEventListener('pointerdown', outside));
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside));
</script>

<template>
  <div v-if="spaces.activeSpaces.length" ref="root" class="space-picker" :class="{ compact }" :data-testid="`${prefix}-selector`"
    @keydown.esc="dismiss" @focusout="focusLeft">
    <component :is="canSwitch ? 'button' : 'div'" ref="trigger" class="space-trigger"
      :type="canSwitch ? 'button' : undefined" :aria-expanded="canSwitch ? open : undefined"
      :aria-label="canSwitch ? t('spaces.selectSpace') : undefined" :data-testid="canSwitch ? `${prefix}-select` : 'dashboard-single-space'"
      @click="canSwitch && (open = !open)">
      <span v-if="!compact" class="space-icon"><Layers :size="17" /></span>
      <span class="space-caption">
        <small v-if="!compact">{{ t('spaces.currentSpace') }}</small>
        <strong :data-testid="compact ? 'content-space-name' : undefined">{{ spaces.activeSpace?.name || t('spaces.selectSpace') }}</strong>
      </span>
      <ChevronsUpDown v-if="canSwitch" :size="15" />
    </component>
    <div v-if="open" class="space-panel" role="group" :aria-label="t('spaces.selectSpace')">
      <div class="space-options">
        <button v-for="item in spaces.activeSpaces" :key="item.id" type="button"
          :data-testid="`${prefix}-option-${item.id}`" :aria-pressed="item.id === spaces.activeSpaceId" @click="choose(item.id)">
          <span class="space-caption"><strong>{{ item.name }}</strong><small>{{ spacePath(username, item) }}</small></span>
          <Check v-if="item.id === spaces.activeSpaceId" :size="16" />
        </button>
      </div>
      <RouterLink to="/dashboard/spaces" @click="open = false"><Settings2 :size="15" />{{ t('spaces.manageSpaces') }}</RouterLink>
    </div>
  </div>
</template>

<style scoped>
.space-picker { position: relative; flex: none; min-width: 0; margin: 14px 12px 2px; }
.space-trigger, .space-panel button, .space-panel a {
  display: flex; align-items: center; gap: 10px; text-align: left; width: 100%;
  font: inherit; color: var(--ui-text); border-radius: 9px; padding: 9px 10px;
  background: transparent; border: 0;
}
.space-trigger { border: 1px solid var(--ui-border); background: var(--ui-surface-sunken); }
.space-icon { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 8px; background: var(--ui-accent-soft); color: var(--ui-accent); }
.space-caption { display: grid; flex: 1; min-width: 0; gap: 2px; }
.space-caption > * { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.space-caption small { color: var(--ui-text-muted); font-size: 11px; line-height: 15px; }
.space-caption strong { font-size: 13px; font-weight: 600; line-height: 18px; }
.space-trigger > svg { color: var(--ui-text-subtle); }
.space-picker button { cursor: pointer; }
.space-panel { position: absolute; inset: calc(100% + 5px) 0 auto; z-index: 5; padding: 5px;
  border: 1px solid var(--ui-border); background: var(--ui-surface); border-radius: 12px; box-shadow: 0 10px 28px rgb(15 23 42 / 13%); }
.space-options { max-height: min(36dvh, 260px); overflow-y: auto; }
.space-panel a { border-top: 1px solid var(--ui-border); border-radius: 0; margin-top: 4px; font-size: 12px; color: var(--ui-text-muted); text-decoration: none; }
.space-picker button:hover, .space-panel a:hover, .space-panel button[aria-pressed=true] { background: var(--ui-accent-soft); color: var(--ui-accent); }
.space-picker.compact { margin: 0; max-width: min(40vw, 260px); }
.compact .space-trigger { background: transparent; border: none; padding: 0; gap: 4px; color: var(--ui-accent); }
.compact .space-trigger strong { font-size: 12px; line-height: 18px; }
.compact .space-panel { width: min(240px, calc(100vw - 88px)); }
</style>
