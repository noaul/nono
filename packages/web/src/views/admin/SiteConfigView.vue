<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ArrowUpRight, Image, Link2, Palette, Plus, Save, Search, SlidersHorizontal, Trash2 } from '@lucide/vue';
import AdminStateBanner from '@/components/admin/AdminStateBanner.vue';
import AdminTabs from '@/components/admin/AdminTabs.vue';
import LoadingOverlay from '@/components/admin/LoadingOverlay.vue';
import SiteAppearancePanel, { type SiteAppearancePreset } from '@/components/admin/SiteAppearancePanel.vue';
import { apiRequest, jsonBody } from '@/api/client';
import type { Site } from '@/api/types';
import { appearanceDefaults, getAppearanceSettings, type AppearanceSettings } from '@/utils/appearance';
import { getPortalSettings, portalDefaults } from '@/utils/portal';
import { getSearchEngineSettings, type SearchEngineSettings } from '@/utils/searchEngines';
import { getSceneIntensity, getTheme, type PublicTheme } from '@/utils/themes';
import { useHashTabs } from '@/composables/useHashTabs';
import { useI18n } from '@/composables/useI18n';
import { useSpacesStore } from '@/stores/spaces';
import { isCloudflare } from '@/utils/deployment';

const { t } = useI18n();

const tabs = computed(() => [
  { id: 'basics', label: t('site.basics'), icon: SlidersHorizontal },
  { id: 'appearance', label: t('appearance.entry'), icon: Palette },
  { id: 'search', label: t('site.searchEngines'), icon: Search },
  { id: 'portal', label: t('site.portal'), icon: Link2 },
]);
const { active: activeTab, select: selectTab } = useHashTabs(['basics', 'appearance', 'search', 'portal'] as const);

const form = reactive({
  name: '',
  description: '',
  slug: 'admin',
  backgroundImage: '',
  backgroundColor: '#000000',
  fontColor: '#ffffff',
  searchUrlTemplate: 'https://www.google.com/search?q={query}',
  localSearchFirst: true,
  settings: {} as Record<string, unknown>,
});
const appearance = reactive<AppearanceSettings>({ ...appearanceDefaults });
const theme = reactive({ id: '', accent: '', sceneIntensity: 100 });
const appearancePresets = ref<SiteAppearancePreset[]>([]);
const linkHealthCheckEnabled = ref(false);
const portal = reactive({ ...portalDefaults });
const searchEngines = reactive<SearchEngineSettings>({ defaultId: 'default', items: [] });
const message = ref('');
const error = ref('');
const saving = ref(false);
// The form waits for the saved site rather than flashing its empty defaults first.
const loaded = ref(false);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readPresets(settings?: Record<string, unknown>): SiteAppearancePreset[] {
  const raw = settings?.appearancePresets;
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).slice(0, 3).map((item, index) => {
    const savedTheme = isRecord(item.theme) ? item.theme : {};
    return {
      id: typeof item.id === 'string' && item.id ? item.id : `preset-${index + 1}`,
      name: typeof item.name === 'string' && item.name.trim()
        ? item.name.trim().slice(0, 20)
        : t('appearance.presetDefaultName', { index: index + 1 }),
      appearance: getAppearanceSettings({ appearance: item.appearance }),
      theme: {
        id: typeof savedTheme.id === 'string' ? savedTheme.id : '',
        accent: typeof savedTheme.accent === 'string' ? savedTheme.accent : '',
        sceneIntensity: getSceneIntensity({ theme: savedTheme }),
      },
      backgroundColor: typeof item.backgroundColor === 'string' ? item.backgroundColor : '#090a0f',
      fontColor: typeof item.fontColor === 'string' ? item.fontColor : '#ffffff',
    };
  });
}

function hydrateAppearance(site: Site) {
  Object.assign(appearance, getAppearanceSettings(site.settings, document.documentElement.dataset.colorMode === 'dark' ? 'dark' : 'light'));
  const savedTheme = (site.settings as { theme?: { id?: string; accent?: string } } | null)?.theme;
  const resolved = getTheme(savedTheme?.id);
  theme.id = resolved?.id || savedTheme?.id || '';
  theme.accent = savedTheme?.accent || resolved?.accent || '';
  theme.sceneIntensity = getSceneIntensity(site.settings);
  appearancePresets.value = readPresets(site.settings);
}

function applyTheme(preset: PublicTheme) {
  theme.id = preset.id;
  theme.accent = preset.accent;
  form.backgroundColor = preset.backgroundColor;
  form.fontColor = preset.fontColor;
  Object.assign(appearance, preset.appearance);
}

function applyPreset(preset: SiteAppearancePreset) {
  Object.assign(appearance, preset.appearance);
  Object.assign(theme, preset.theme);
  form.backgroundColor = preset.backgroundColor;
  form.fontColor = preset.fontColor;
  message.value = t('appearance.presetApplied', { name: preset.name });
}

async function savePreset(rawName: string) {
  if (saving.value || appearancePresets.value.length >= 3) return;
  const name = rawName.slice(0, 20) || t('appearance.presetDefaultName', { index: appearancePresets.value.length + 1 });
  const preset: SiteAppearancePreset = {
    id: `preset-${Date.now()}-${appearancePresets.value.length + 1}`,
    name,
    appearance: { ...appearance },
    theme: { ...theme },
    backgroundColor: form.backgroundColor,
    fontColor: form.fontColor,
  };
  appearancePresets.value = [...appearancePresets.value, preset];
  await save(t('appearance.presetSaved', { name }));
}

async function removePreset(preset: SiteAppearancePreset) {
  if (saving.value) return;
  appearancePresets.value = appearancePresets.value.filter((item) => item.id !== preset.id);
  await save(t('appearance.presetRemoved', { name: preset.name }));
}

onMounted(async () => {
  try {
    const site = await apiRequest<Site>('/api/admin/site');
    Object.assign(form, site, { settings: { ...(site.settings || {}) } });
    hydrateAppearance(site);
    const savedHealthCheck = (site.settings as { linkHealthCheck?: { enabled?: unknown } } | null)?.linkHealthCheck;
    linkHealthCheckEnabled.value = !isCloudflare && savedHealthCheck?.enabled === true;
    Object.assign(portal, getPortalSettings(site.settings, import.meta.env.VITE_NODESK_URL));
    const savedSearchEngines = getSearchEngineSettings(site.settings, site.searchUrlTemplate);
    searchEngines.defaultId = savedSearchEngines.defaultId;
    searchEngines.items = savedSearchEngines.items.map((item) => ({
      ...item,
      template: item.template || site.searchUrlTemplate,
    }));
    loaded.value = true;
  } catch (loadError) {
    error.value = loadError instanceof Error ? loadError.message : t('common.loadFailed');
  }
});

async function save(successMessage = t('site.saved')) {
  error.value = '';
  message.value = '';
  saving.value = true;
  try {
    const payload = {
      name: form.name,
      description: form.description,
      slug: form.slug,
      backgroundImage: form.backgroundImage,
      backgroundColor: form.backgroundColor,
      fontColor: form.fontColor,
      searchUrlTemplate: form.searchUrlTemplate,
      localSearchFirst: form.localSearchFirst,
      settings: {
        ...form.settings,
        appearance: { ...appearance },
        theme: { ...theme },
        appearancePresets: appearancePresets.value,
        linkHealthCheck: isCloudflare ? undefined : { enabled: linkHealthCheckEnabled.value },
        portal: { ...portal },
        searchEngines: {
          defaultId: searchEngines.defaultId,
          items: searchEngines.items.map((item) => ({
            ...item,
            label: item.label.trim(),
            short: item.short.trim(),
            template: String(item.template || '').trim(),
          })),
        },
      },
    };
    const site = await apiRequest<Site>('/api/admin/site', { method: 'PUT', body: jsonBody(payload) });
    Object.assign(form, site, { settings: { ...payload.settings, ...(site.settings || {}) } });
    if (!isCloudflare) {
      try {
        const spacesStore = useSpacesStore();
        if (spacesStore.activeSpace) spacesStore.activeSpace.linkHealthCheckEnabled = linkHealthCheckEnabled.value;
      } catch {
        // Pinia may not be installed in isolated unit tests.
      }
      window.dispatchEvent(new CustomEvent('nono:notifications-changed'));
    }
    message.value = successMessage;
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    saving.value = false;
  }
}

function addSearchEngine() {
  const id = `custom-${Date.now()}-${searchEngines.items.length + 1}`;
  searchEngines.items.push({
    id,
    label: t('site.customSearch'),
    short: '#',
    template: 'https://example.com/search?q={query}',
    enabled: true,
  });
}

function removeSearchEngine(id: string) {
  if (searchEngines.items.length <= 1) return;
  searchEngines.items = searchEngines.items.filter((item) => item.id !== id);
  if (searchEngines.defaultId === id) {
    searchEngines.defaultId = searchEngines.items.find((item) => item.enabled)?.id || searchEngines.items[0].id;
  }
}

function setEngineEnabled(id: string, enabled: boolean) {
  const engine = searchEngines.items.find((item) => item.id === id);
  if (!engine) return;
  engine.enabled = enabled;
  if (!enabled && searchEngines.defaultId === id) {
    searchEngines.defaultId = searchEngines.items.find((item) => item.enabled)?.id || id;
  }
}

function setDefaultSearchEngine(id: string) {
  const engine = searchEngines.items.find((item) => item.id === id);
  if (!engine) return;
  engine.enabled = true;
  searchEngines.defaultId = id;
}
</script>

<template>
  <div class="admin-page-stack">
    <div class="site-config-toolbar">
      <AdminTabs class="subnav-fallback-tabs" :items="tabs" :active="activeTab" :label="t('admin.navSite')" @select="selectTab" />
      <div class="site-config-toolbar-actions">
        <button class="button" type="submit" form="site-config-form" :disabled="!loaded || saving">
          <Save :size="16" /> {{ saving ? t('common.saving') : t('site.saveSettings') }}
        </button>
      </div>
    </div>

    <AdminStateBanner v-if="message" :message="message" tone="success" />
    <AdminStateBanner v-if="error" :message="error" tone="error" />

    <LoadingOverlay v-if="!loaded && !error" />
    <form v-if="loaded" id="site-config-form" class="site-config-form" @submit.prevent="save()">

      <section v-show="activeTab === 'basics'" id="basics" class="admin-card site-basics" role="tabpanel" aria-labelledby="basics-tab">
        <header class="admin-card-head">
          <h2><SlidersHorizontal :size="17" /> {{ t('site.basics') }}</h2>
        </header>
        <div class="config-fields">
          <div class="field"><label>{{ t('site.name') }}</label><input v-model="form.name" /></div>
          <div class="field"><label>{{ t('site.slug') }}</label><input v-model="form.slug" /></div>
          <div class="field wide"><label>{{ t('site.description') }}</label><textarea v-model="form.description" /></div>
          <div class="field wide"><label>{{ t('site.backgroundImage') }}</label><input v-model="form.backgroundImage" /></div>
          <div class="field wide"><label>{{ t('site.legacyTemplate') }}</label><input v-model="form.searchUrlTemplate" /></div>
          <label class="switch-row wide">
            <input v-model="form.localSearchFirst" type="checkbox" />
            <span><strong>{{ t('site.localFirst') }}</strong></span>
          </label>
          <label v-if="!isCloudflare" class="switch-row wide">
            <input v-model="linkHealthCheckEnabled" data-testid="site-link-health-check" type="checkbox" />
            <span>
              <strong>{{ t('site.linkHealthCheck') }}</strong>
              <small>{{ t('site.linkHealthCheckHint') }}</small>
            </span>
          </label>
        </div>
      </section>

      <section v-show="activeTab === 'appearance'" id="appearance" role="tabpanel" aria-labelledby="appearance-tab">
        <SiteAppearancePanel
          :appearance="appearance"
          :theme="theme"
          :background-color="form.backgroundColor"
          :font-color="form.fontColor"
          :presets="appearancePresets"
          :has-background-image="Boolean(form.backgroundImage)"
          :saving="saving"
          @apply-theme="applyTheme"
          @apply-preset="applyPreset"
          @save-preset="savePreset"
          @remove-preset="removePreset"
        />
      </section>

      <section v-show="activeTab === 'search'" id="search" class="admin-card search-engine-editor" role="tabpanel" aria-labelledby="search-tab">
        <header class="admin-card-head">
          <h2><Search :size="18" /> {{ t('site.searchEngines') }}</h2>
          <button class="button secondary" data-testid="add-search-engine" type="button" @click="addSearchEngine">
            <Plus :size="16" /> {{ t('site.addEngine') }}
          </button>
        </header>

        <div class="search-engine-list">
          <article
            v-for="engine in searchEngines.items"
            :key="engine.id"
            class="search-engine-row"
            :data-testid="`search-engine-row-${engine.id}`"
          >
            <div class="field engine-name-field">
              <label>{{ t('tokens.name') }}</label>
              <input v-model="engine.label" data-testid="search-engine-label" maxlength="60" />
            </div>
            <div class="field engine-short-field">
              <label>{{ t('site.engineShort') }}</label>
              <input v-model="engine.short" data-testid="search-engine-short" maxlength="4" />
            </div>
            <div class="field engine-template-field">
              <label>{{ t('site.engineTemplate') }}</label>
              <input v-model="engine.template" data-testid="search-engine-template" type="url" />
            </div>
            <label class="engine-toggle">
              <input
                :checked="engine.enabled"
                data-testid="search-engine-enabled"
                type="checkbox"
                @change="setEngineEnabled(engine.id, ($event.target as HTMLInputElement).checked)"
              />
              <span>{{ t('site.enabled') }}</span>
            </label>
            <label
              class="engine-default"
              :checked="searchEngines.defaultId === engine.id"
              :data-testid="`default-search-engine-${engine.id}`"
            >
              <input
                :checked="searchEngines.defaultId === engine.id"
                data-testid="search-engine-default"
                name="default-search-engine"
                type="radio"
                @change="setDefaultSearchEngine(engine.id)"
              />
              <span>{{ t('site.default') }}</span>
            </label>
            <button
              class="icon-button danger"
              type="button"
              :title="t('site.deleteEngine')"
              :disabled="searchEngines.items.length <= 1"
              @click="removeSearchEngine(engine.id)"
            >
              <Trash2 :size="16" />
            </button>
          </article>
        </div>
      </section>

      <section v-show="activeTab === 'portal'" id="portal" class="admin-card portal-editor" role="tabpanel" aria-labelledby="portal-tab">
        <header class="admin-card-head">
          <h2><Link2 :size="18" /> {{ t('site.portal') }}</h2>
          <label class="portal-enabled">
            <input v-model="portal.enabled" type="checkbox" />
            <span>{{ t('site.portalEnabled') }}</span>
          </label>
        </header>

        <div class="portal-layout">
          <div class="config-fields">
            <div class="field">
              <label>{{ t('site.portalLabel') }}</label>
              <input v-model="portal.label" data-testid="portal-label" :placeholder="t('site.portalLabelPlaceholder')" />
            </div>
            <div class="field">
              <label>{{ t('site.portalUrl') }}</label>
              <input v-model="portal.url" data-testid="portal-url" type="url" placeholder="https://example.com/nodesk" />
            </div>
            <div class="field wide">
              <label>{{ t('site.portalImage') }}</label>
              <input v-model="portal.imageUrl" data-testid="portal-image-url" type="url" placeholder="https://cdn.example.com/avatar.png" />
            </div>
            <label class="switch-row wide">
              <input v-model="portal.openInNewTab" type="checkbox" />
              <span><strong>{{ t('site.portalNewTab') }}</strong></span>
            </label>
          </div>

          <div class="portal-preview" :class="{ disabled: !portal.enabled }">
            <span class="portal-preview-kicker"><ArrowUpRight :size="14" /> {{ portal.label || t('site.portalLabelPlaceholder') }}</span>
            <div class="portal-preview-avatar">
              <img v-if="portal.imageUrl" :src="portal.imageUrl" alt="" />
              <Image v-else :size="28" />
            </div>
            <strong>{{ form.name || 'NoNo' }}</strong>
            <small v-if="portal.url">{{ portal.url }}</small>
          </div>
        </div>
      </section>

    </form>
  </div>
</template>

<style scoped>
.site-config-toolbar {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  justify-content: space-between;
}

.site-config-toolbar-actions {
  display: flex;
  margin-left: auto;
}

.site-config-form {
  display: grid;
  gap: 20px;
}

.site-config-feedback {
  display: grid;
  gap: 8px;
}

.site-config-feedback p {
  margin: 0;
}

.admin-card {
  margin: 0;
}

.admin-card-head h2 {
  align-items: center;
  display: flex;
  gap: 8px;
}

.config-fields {
  display: grid;
  gap: 16px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.search-engine-list {
  display: grid;
  gap: 10px;
}

.search-engine-row {
  align-items: end;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-md);
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(120px, 0.7fr) 72px minmax(260px, 1.6fr) auto auto var(--ui-control-h);
  padding: 12px;
  transition: border-color var(--ui-dur-fast) var(--ui-ease);
}

.search-engine-row:hover {
  border-color: var(--ui-border-strong);
}

.search-engine-row > .icon-button {
  height: var(--ui-control-h);
  width: var(--ui-control-h);
}

.search-engine-row .field {
  gap: 5px;
}

.engine-toggle,
.engine-default {
  align-items: center;
  color: var(--ui-text-muted);
  cursor: pointer;
  display: inline-flex;
  font-size: 12px;
  font-weight: 600;
  gap: 6px;
  min-height: var(--ui-control-h);
}

.engine-toggle input,
.engine-default input {
  accent-color: var(--ui-accent);
  height: 17px;
  width: 17px;
}

.wide {
  grid-column: 1 / -1;
}

.portal-layout {
  align-items: stretch;
  display: grid;
  gap: 24px;
  grid-template-columns: minmax(0, 1.2fr) minmax(260px, 0.8fr);
}

.portal-enabled {
  align-items: center;
  color: var(--ui-text-muted);
  cursor: pointer;
  display: inline-flex;
  font-size: 12px;
  font-weight: 600;
  gap: 8px;
}

.portal-enabled input {
  accent-color: var(--ui-accent);
  height: 17px;
  width: 17px;
}

.portal-preview {
  align-content: center;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-lg);
  display: grid;
  gap: 9px;
  justify-items: center;
  min-height: 250px;
  overflow: hidden;
  padding: 24px;
  text-align: center;
  transition: opacity var(--ui-dur-base) var(--ui-ease);
}

.portal-preview.disabled {
  opacity: 0.48;
}

.portal-preview-kicker {
  align-items: center;
  color: var(--ui-accent);
  display: inline-flex;
  font-size: 12px;
  font-weight: 600;
  gap: 5px;
}

.portal-preview-avatar {
  align-items: center;
  background: var(--ui-surface-raised);
  border: 1px solid var(--ui-border);
  border-radius: 50%;
  box-shadow: var(--ui-shadow-sm);
  color: var(--ui-text-muted);
  display: inline-flex;
  height: 82px;
  justify-content: center;
  overflow: hidden;
  width: 82px;
}

.portal-preview-avatar img {
  height: 100%;
  object-fit: cover;
  width: 100%;
}

.portal-preview strong {
  color: var(--ui-text);
  font-size: 20px;
}

.portal-preview small {
  color: var(--ui-text-muted);
  font-size: 11px;
  max-width: 240px;
  overflow-wrap: anywhere;
}

.site-config-actions {
  align-items: center;
  background: var(--ui-surface-raised);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-md);
  bottom: 16px;
  display: flex;
  justify-content: space-between;
  min-height: 64px;
  padding: 12px 16px;
  position: sticky;
  z-index: 5;
}

.site-config-actions span {
  color: var(--ui-text-muted);
  font-size: 12px;
}

@media (max-width: 860px) {
  .portal-layout {
    grid-template-columns: 1fr;
  }

  .search-engine-row {
    grid-template-columns: minmax(0, 1fr) 72px auto auto var(--ui-control-h);
  }

  .engine-template-field {
    grid-column: 1 / -1;
    grid-row: 2;
  }
}

@media (max-width: 640px) {
  .config-fields {
    grid-template-columns: 1fr;
  }

  .wide {
    grid-column: auto;
  }

  .search-engine-row {
    align-items: stretch;
    grid-template-columns: minmax(0, 1fr) 64px var(--ui-control-h);
  }

  .engine-template-field {
    grid-column: 1 / -1;
  }

  .admin-card-head,
  .site-config-actions {
    align-items: stretch;
    flex-direction: column;
  }

  .site-config-actions {
    gap: 10px;
    position: static;
  }
}
</style>
