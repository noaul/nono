<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Check, ChevronsUpDown, Layers, Settings2 } from '@lucide/vue';
import { useSpacesStore } from '@/stores/spaces';
import { useAuthStore } from '@/stores/auth';
import { spacePath } from '@/utils/spaceAddress';
import { useI18n } from '@/composables/useI18n';

const props = defineProps<{ compact?: boolean; inline?: boolean }>();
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
  <div v-if="spaces.activeSpaces.length" ref="root" class="space-picker" :class="{ compact, inline }" :data-testid="`${prefix}-selector`"
    @keydown.esc="dismiss" @focusout="focusLeft">
    <component :is="canSwitch ? 'button' : 'div'" ref="trigger" class="space-trigger"
      :type="canSwitch ? 'button' : undefined" :aria-expanded="canSwitch ? open : undefined"
      :aria-label="canSwitch ? t('spaces.selectSpace') : undefined" :data-testid="canSwitch ? `${prefix}-select` : 'dashboard-single-space'"
      @click="canSwitch && (open = !open)">
      <span v-if="!compact" class="space-icon"><Layers :size="inline ? 14 : 16" /></span>
      <span class="space-caption">
        <small v-if="!compact && !inline">{{ t('spaces.currentSpace') }}</small>
        <strong :data-testid="compact ? 'content-space-name' : undefined">{{ spaces.activeSpace?.name || t('spaces.selectSpace') }}</strong>
      </span>
      <ChevronsUpDown v-if="canSwitch" :size="14" />
    </component>
    <div v-if="open" class="space-panel" role="group" :aria-label="t('spaces.selectSpace')">
      <div class="space-options">
        <button v-for="item in spaces.activeSpaces" :key="item.id" type="button"
          :data-testid="`${prefix}-option-${item.id}`" :aria-pressed="item.id === spaces.activeSpaceId" @click="choose(item.id)">
          <span class="space-caption"><strong>{{ item.name }}</strong><small>{{ spacePath(username, item) }}</small></span>
          <Check v-if="item.id === spaces.activeSpaceId" :size="15" />
        </button>
      </div>
      <RouterLink to="/dashboard/spaces" @click="open = false"><Settings2 :size="14" />{{ t('spaces.manageSpaces') }}</RouterLink>
    </div>
  </div>
</template>

<style scoped>
.space-picker {
  flex: none;
  margin: 10px 10px 2px;
  min-width: 0;
  position: relative;
}

.space-trigger,
.space-panel button,
.space-panel a {
  align-items: center;
  background: transparent;
  border: 0;
  border-radius: var(--ui-radius-sm);
  color: var(--ui-nav-text-strong);
  display: flex;
  font: inherit;
  gap: 10px;
  padding: 8px 10px;
  text-align: left;
  transition:
    background-color var(--ui-dur-fast) var(--ui-ease),
    border-color var(--ui-dur-fast) var(--ui-ease),
    box-shadow var(--ui-dur-fast) var(--ui-ease),
    color var(--ui-dur-fast) var(--ui-ease);
  width: 100%;
}

.space-trigger {
  background: var(--ui-nav-active);
  border: 1px solid var(--ui-sep);
  border-radius: var(--ui-radius-md);
  box-shadow: var(--ui-nav-active-shadow);
}

.space-trigger:hover {
  border-color: var(--ui-border-strong);
}

.space-icon {
  background: var(--ui-accent-soft);
  border: 1px solid color-mix(in srgb, var(--ui-accent) 20%, transparent);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-accent);
  display: grid;
  flex: 0 0 auto;
  height: 30px;
  place-items: center;
  width: 30px;
}

.space-caption {
  display: grid;
  flex: 1;
  gap: 1px;
  min-width: 0;
}

.space-caption > * {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.space-caption small {
  color: var(--ui-nav-text);
  font-size: 11px;
  line-height: 14px;
}

.space-caption strong {
  color: var(--ui-nav-text-strong);
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
}

.space-trigger > svg {
  color: var(--ui-nav-icon);
  flex: 0 0 auto;
}

.space-picker button {
  cursor: pointer;
}

.space-panel {
  background: var(--ui-surface-raised);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-lg);
  box-shadow: var(--ui-shadow-md);
  inset: calc(100% + 6px) 0 auto;
  padding: 5px;
  position: absolute;
  z-index: 50;
}

.space-options {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: min(36dvh, 260px);
  overflow-y: auto;
}

.space-panel button {
  color: var(--ui-text);
}

.space-panel button .space-caption small {
  color: var(--ui-text-subtle);
}

.space-panel button .space-caption strong {
  color: inherit;
}

.space-panel button:hover {
  background: var(--ui-nav-hover);
}

.space-panel button[aria-pressed='true'] {
  background: var(--ui-accent-soft);
  color: var(--ui-accent);
}

.space-panel button[aria-pressed='true'] .space-caption small {
  color: var(--ui-accent);
  opacity: 0.85;
}

.space-panel a {
  border-radius: var(--ui-radius-sm);
  border-top: 1px solid var(--ui-border);
  color: var(--ui-text-muted);
  font-size: 12px;
  font-weight: 500;
  margin-top: 4px;
  padding-top: 9px;
  text-decoration: none;
}

.space-panel a:hover {
  background: var(--ui-nav-hover);
  color: var(--ui-accent);
}

.space-picker.compact {
  margin: 0;
  max-width: min(40vw, 260px);
}

.compact .space-trigger {
  background: transparent;
  border: 0;
  border-radius: var(--ui-radius-sm);
  box-shadow: none;
  color: var(--ui-accent);
  gap: 4px;
  padding: 2px 4px 2px 0;
}

.compact .space-trigger:hover {
  background: var(--ui-accent-soft);
  padding-left: 6px;
}

.compact .space-trigger strong {
  color: var(--ui-accent);
  font-size: 12px;
  line-height: 18px;
}

.compact .space-panel {
  width: min(240px, calc(100vw - 88px));
}

.space-picker.inline {
  margin: 0;
  max-width: min(36vw, 220px);
}

.inline .space-trigger {
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  box-shadow: none;
  gap: 7px;
  height: var(--ui-icon-btn);
  padding: 0 9px;
}

.inline .space-trigger:hover {
  background: var(--ui-nav-hover);
  border-color: var(--ui-border-strong);
}

.inline .space-icon {
  background: transparent;
  border: 0;
  height: auto;
  width: auto;
}

.inline .space-caption strong {
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.25;
}

.inline .space-panel {
  inset: calc(100% + 6px) auto auto 0;
  width: min(248px, calc(100vw - 32px));
}
</style>
