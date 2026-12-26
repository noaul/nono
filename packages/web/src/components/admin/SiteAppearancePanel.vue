<script setup lang="ts">
import { computed, ref } from 'vue';
import { Check, Palette, Plus, Save, Sparkles, Trash2 } from '@lucide/vue';
import AppearanceEditor from '@/components/admin/AppearanceEditor.vue';
import { useI18n } from '@/composables/useI18n';
import type { AppearanceSettings } from '@/utils/appearance';
import { PUBLIC_THEMES, accentCssVars, getTheme, type PublicTheme } from '@/utils/themes';

export interface SiteAppearancePreset {
  id: string;
  name: string;
  appearance: AppearanceSettings;
  theme: { id: string; accent: string; sceneIntensity: number };
  backgroundColor: string;
  fontColor: string;
}

const props = defineProps<{
  appearance: AppearanceSettings;
  theme: { id: string; accent: string; sceneIntensity: number };
  backgroundColor: string;
  fontColor: string;
  presets: SiteAppearancePreset[];
  hasBackgroundImage?: boolean;
  saving?: boolean;
}>();

const emit = defineEmits<{
  'apply-theme': [preset: PublicTheme];
  'apply-preset': [preset: SiteAppearancePreset];
  'save-preset': [name: string];
  'remove-preset': [preset: SiteAppearancePreset];
}>();

const { t } = useI18n();
const presetName = ref('');
const selectedTheme = computed(() => getTheme(props.theme.id));
const presetsFull = computed(() => props.presets.length >= 3);

function themePreviewStyle(preset: PublicTheme) {
  return {
    ...accentCssVars(preset.accent),
    '--theme-bg': preset.backgroundColor,
    '--theme-font': preset.fontColor,
    '--theme-card': preset.appearance.cardColor,
    '--theme-tab': preset.appearance.searchColor,
    '--theme-border': preset.surface.border,
  };
}

function userPresetStyle(preset: SiteAppearancePreset) {
  return {
    '--preset-bg': preset.backgroundColor,
    '--preset-text': preset.fontColor,
    '--preset-card': preset.appearance.cardColor,
    '--preset-accent': preset.theme.accent || '#1677ff',
  };
}

function submitPreset() {
  if (props.saving || presetsFull.value) return;
  emit('save-preset', presetName.value.trim());
  presetName.value = '';
}
</script>

<template>
  <div class="site-appearance-stack" data-testid="site-appearance-panel">
    <section class="admin-card">
      <header class="admin-card-head">
        <h2><Palette :size="17" /> {{ t('appearance.theme') }}</h2>
        <span v-if="selectedTheme" class="theme-current-pill">
          <Check :size="13" /> {{ t(selectedTheme.nameKey) }}
        </span>
      </header>

      <div class="theme-grid">
        <button
          v-for="preset in PUBLIC_THEMES"
          :key="preset.id"
          type="button"
          class="theme-card"
          :class="{ active: theme.id === preset.id }"
          :style="themePreviewStyle(preset)"
          :aria-pressed="theme.id === preset.id"
          :data-testid="`site-theme-${preset.id}`"
          @click="emit('apply-theme', preset)"
        >
          <span class="theme-swatch-bar" aria-hidden="true">
            <span class="theme-swatch-tab"></span>
            <span class="theme-swatch-card"></span>
            <span class="theme-swatch-dot"></span>
          </span>
          <strong>{{ t(preset.nameKey) }}</strong>
          <small>{{ t(preset.descriptionKey) }}</small>
        </button>
      </div>

      <div class="scene-intensity-block">
        <div class="scene-intensity-head">
          <label for="site-scene-intensity"><Sparkles :size="15" /> {{ t('appearance.sceneIntensity') }}</label>
          <strong>{{ theme.sceneIntensity }}%</strong>
        </div>
        <input
          id="site-scene-intensity"
          v-model.number="theme.sceneIntensity"
          class="scene-slider"
          type="range"
          min="0"
          max="100"
          step="5"
          data-testid="site-scene-intensity"
        />
        <small>{{ t('appearance.sceneIntensityHint') }}</small>
      </div>
    </section>

    <section class="admin-card">
      <header class="admin-card-head">
        <h2><Save :size="17" /> {{ t('appearance.presets') }}</h2>
        <span class="preset-count">{{ presets.length }}/3</span>
      </header>

      <div v-if="presets.length" class="preset-grid">
        <div
          v-for="preset in presets"
          :key="preset.id"
          class="preset-chip"
          :style="userPresetStyle(preset)"
        >
          <button
            type="button"
            class="preset-apply-btn"
            :data-testid="`site-preset-apply-${preset.id}`"
            @click="emit('apply-preset', preset)"
          >
            <span class="preset-dot" aria-hidden="true"></span>
            <span>{{ preset.name }}</span>
          </button>
          <button
            type="button"
            class="icon-button compact danger"
            :title="t('common.delete')"
            :aria-label="t('common.delete')"
            :disabled="saving"
            @click="emit('remove-preset', preset)"
          >
            <Trash2 :size="14" />
          </button>
        </div>
      </div>

      <div class="preset-create-row">
        <input
          v-model="presetName"
          type="text"
          maxlength="20"
          :disabled="saving || presetsFull"
          :placeholder="t('appearance.presetNamePlaceholder')"
          data-testid="site-preset-name"
          @keydown.enter.prevent="submitPreset"
        />
        <button
          class="button secondary"
          type="button"
          :disabled="saving || presetsFull"
          data-testid="site-preset-save"
          @click="submitPreset"
        >
          <Plus :size="15" /> {{ t('appearance.presetSaveCurrent') }}
        </button>
      </div>
    </section>

    <AppearanceEditor
      :appearance="appearance"
      :scene-kind="selectedTheme?.scene?.kind"
      :has-background-image="hasBackgroundImage"
    />
  </div>
</template>

<style scoped>
.site-appearance-stack {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-4);
}

.theme-current-pill {
  align-items: center;
  background: var(--ui-accent-soft);
  border: 1px solid color-mix(in srgb, var(--ui-accent) 24%, transparent);
  border-radius: 999px;
  color: var(--ui-accent);
  display: inline-flex;
  font-size: 12px;
  font-weight: 600;
  gap: 5px;
  padding: 3px 10px;
}

.theme-grid {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
}

.theme-card {
  background: var(--theme-bg, var(--ui-surface-sunken));
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-md);
  color: var(--theme-font, var(--ui-text));
  cursor: pointer;
  display: grid;
  gap: 4px;
  padding: 12px;
  text-align: left;
  transition: border-color var(--ui-dur-fast) var(--ui-ease), box-shadow var(--ui-dur-fast) var(--ui-ease), transform var(--ui-dur-fast) var(--ui-ease);
}

.theme-card:hover {
  border-color: var(--ui-border-strong);
  transform: translateY(-1px);
}

.theme-card.active {
  border-color: var(--ui-accent);
  box-shadow: 0 0 0 2px var(--ui-accent-soft);
}

.theme-swatch-bar {
  align-items: center;
  display: flex;
  gap: 6px;
  margin-bottom: 6px;
}

.theme-swatch-tab {
  background: var(--theme-tab, rgba(255, 255, 255, 0.7));
  border-radius: 999px;
  height: 7px;
  width: 28px;
}

.theme-swatch-card {
  background: var(--theme-card, rgba(255, 255, 255, 0.85));
  border: 1px solid var(--theme-border, rgba(15, 23, 42, 0.12));
  border-radius: 4px;
  height: 12px;
  width: 18px;
}

.theme-swatch-dot {
  background: var(--accent, var(--ui-accent));
  border-radius: 50%;
  height: 10px;
  width: 10px;
}

.theme-card strong {
  font-size: 13px;
  font-weight: 600;
}

.theme-card small {
  font-size: 11.5px;
  opacity: 0.78;
}

.scene-intensity-block {
  border-top: 1px solid var(--ui-border);
  display: grid;
  gap: 6px;
  margin-top: 16px;
  padding-top: 14px;
}

.scene-intensity-head {
  align-items: center;
  display: flex;
  justify-content: space-between;
}

.scene-intensity-head label {
  align-items: center;
  color: var(--ui-text);
  display: inline-flex;
  font-size: 13px;
  font-weight: 600;
  gap: 6px;
}

.scene-intensity-head strong {
  color: var(--ui-accent);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.scene-slider {
  accent-color: var(--ui-accent);
  width: 100%;
}

.scene-intensity-block small {
  color: var(--ui-text-subtle);
  font-size: 12px;
}

.preset-count {
  color: var(--ui-text-subtle);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.preset-grid {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  margin-bottom: 12px;
}

.preset-chip {
  align-items: center;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-md);
  display: flex;
  gap: 6px;
  padding: 5px 6px 5px 10px;
}

.preset-apply-btn {
  align-items: center;
  background: transparent;
  border: 0;
  color: var(--ui-text);
  cursor: pointer;
  display: flex;
  flex: 1 1 auto;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  gap: 8px;
  min-width: 0;
  padding: 4px 0;
  text-align: left;
}

.preset-apply-btn span:last-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset-dot {
  background: var(--preset-accent, var(--ui-accent));
  border: 2px solid var(--preset-bg, var(--ui-surface));
  border-radius: 50%;
  box-shadow: 0 0 0 1px var(--ui-border-strong);
  flex: 0 0 auto;
  height: 14px;
  width: 14px;
}

.preset-create-row {
  display: flex;
  gap: 8px;
}

.preset-create-row input {
  flex: 1 1 auto;
}

@media (max-width: 640px) {
  .preset-create-row {
    flex-direction: column;
  }
}
</style>
