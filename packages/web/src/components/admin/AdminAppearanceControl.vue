<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { Check, Palette, RotateCcw } from '@lucide/vue';
import { useI18n } from '@/composables/useI18n';
import {
  useAdminAppearance,
  type AdminBorderStrength,
  type AdminDensity,
  type AdminRadiusScale,
} from '@/utils/adminAppearance';

const { t } = useI18n();
const { prefs, update, reset, presets } = useAdminAppearance();
const open = ref(false);
const rootRef = ref<HTMLElement | null>(null);

const densityOptions: Array<{ value: AdminDensity; labelKey: 'admin.appearanceDensityCompact' | 'admin.appearanceDensityComfortable' | 'admin.appearanceDensitySpacious' }> = [
  { value: 'compact', labelKey: 'admin.appearanceDensityCompact' },
  { value: 'comfortable', labelKey: 'admin.appearanceDensityComfortable' },
  { value: 'spacious', labelKey: 'admin.appearanceDensitySpacious' },
];

const radiusOptions: Array<{ value: AdminRadiusScale; labelKey: 'admin.appearanceRadiusNone' | 'admin.appearanceRadiusSmall' | 'admin.appearanceRadiusMedium' | 'admin.appearanceRadiusLarge' }> = [
  { value: 'none', labelKey: 'admin.appearanceRadiusNone' },
  { value: 'small', labelKey: 'admin.appearanceRadiusSmall' },
  { value: 'medium', labelKey: 'admin.appearanceRadiusMedium' },
  { value: 'large', labelKey: 'admin.appearanceRadiusLarge' },
];

const borderOptions: Array<{ value: AdminBorderStrength; labelKey: 'admin.appearanceBorderSoft' | 'admin.appearanceBorderNormal' | 'admin.appearanceBorderStrong' }> = [
  { value: 'soft', labelKey: 'admin.appearanceBorderSoft' },
  { value: 'normal', labelKey: 'admin.appearanceBorderNormal' },
  { value: 'strong', labelKey: 'admin.appearanceBorderStrong' },
];

function onDocumentClick(event: MouseEvent) {
  if (!open.value) return;
  if (rootRef.value && event.target instanceof Node && !rootRef.value.contains(event.target)) {
    open.value = false;
  }
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') open.value = false;
}

onMounted(() => {
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('keydown', onDocumentKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener('click', onDocumentClick);
  document.removeEventListener('keydown', onDocumentKeydown);
});
</script>

<template>
  <div ref="rootRef" class="admin-appearance-control">
    <button
      class="icon-button"
      type="button"
      data-testid="admin-appearance-trigger"
      :title="t('admin.appearanceTitle')"
      :aria-label="t('admin.appearanceTitle')"
      aria-haspopup="dialog"
      :aria-expanded="open"
      @click="open = !open"
    >
      <Palette :size="16" />
    </button>

    <div
      v-if="open"
      class="admin-appearance-popover"
      role="dialog"
      :aria-label="t('admin.appearanceTitle')"
      data-testid="admin-appearance-popover"
    >
      <div class="appearance-popover-head">
        <strong>{{ t('admin.appearanceTitle') }}</strong>
        <button
          class="appearance-reset-btn"
          type="button"
          data-testid="admin-appearance-reset"
          @click="reset()"
        >
          <RotateCcw :size="12" />
          <span>{{ t('appearance.glassReset') }}</span>
        </button>
      </div>

      <div class="appearance-group">
        <span class="appearance-label">{{ t('admin.appearanceAccent') }}</span>
        <div class="appearance-swatches">
          <button
            v-for="preset in presets"
            :key="preset.id"
            type="button"
            class="appearance-swatch"
            :class="{ 'is-active': prefs.accent === preset.id }"
            :style="{ backgroundColor: preset.swatch }"
            :aria-label="preset.id"
            :aria-pressed="prefs.accent === preset.id"
            :data-testid="`admin-accent-${preset.id}`"
            @click="update({ accent: preset.id })"
          >
            <Check v-if="prefs.accent === preset.id" :size="12" />
          </button>
        </div>
      </div>

      <div class="appearance-group appearance-group-inline">
        <span class="appearance-label">{{ t('admin.appearanceGlass') }}</span>
        <div class="appearance-segmented">
          <button
            type="button"
            class="appearance-seg-btn"
            :class="{ 'is-active': prefs.glass === 'on' }"
            data-testid="admin-glass-on"
            @click="update({ glass: 'on' })"
          >
            {{ t('admin.appearanceGlassOn') }}
          </button>
          <button
            type="button"
            class="appearance-seg-btn"
            :class="{ 'is-active': prefs.glass === 'off' }"
            data-testid="admin-glass-off"
            @click="update({ glass: 'off' })"
          >
            {{ t('admin.appearanceGlassOff') }}
          </button>
        </div>
      </div>

      <div class="appearance-group">
        <span class="appearance-label">{{ t('admin.appearanceDensity') }}</span>
        <div class="appearance-segmented">
          <button
            v-for="opt in densityOptions"
            :key="opt.value"
            type="button"
            class="appearance-seg-btn"
            :class="{ 'is-active': prefs.density === opt.value }"
            :data-testid="`admin-density-${opt.value}`"
            @click="update({ density: opt.value })"
          >
            {{ t(opt.labelKey) }}
          </button>
        </div>
      </div>

      <div class="appearance-group">
        <span class="appearance-label">{{ t('admin.appearanceRadius') }}</span>
        <div class="appearance-segmented">
          <button
            v-for="opt in radiusOptions"
            :key="opt.value"
            type="button"
            class="appearance-seg-btn"
            :class="{ 'is-active': prefs.radius === opt.value }"
            :data-testid="`admin-radius-${opt.value}`"
            @click="update({ radius: opt.value })"
          >
            {{ t(opt.labelKey) }}
          </button>
        </div>
      </div>

      <div class="appearance-group">
        <span class="appearance-label">{{ t('admin.appearanceBorder') }}</span>
        <div class="appearance-segmented">
          <button
            v-for="opt in borderOptions"
            :key="opt.value"
            type="button"
            class="appearance-seg-btn"
            :class="{ 'is-active': prefs.border === opt.value }"
            :data-testid="`admin-border-${opt.value}`"
            @click="update({ border: opt.value })"
          >
            {{ t(opt.labelKey) }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
