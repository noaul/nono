<script setup lang="ts">
import { dashboardPath, spacePath } from '@/utils/spaceAddress';
import { computed, onMounted, reactive, ref } from 'vue';
import { Archive, Check, Copy, Eye, Globe, Home, Layers, Lock, Plus, RotateCcw, Save, Star } from '@lucide/vue';
import AdminStateBanner from '@/components/admin/AdminStateBanner.vue';
import { useAuthStore } from '@/stores/auth';
import { useSpacesStore } from '@/stores/spaces';
import type { Space } from '@/api/types';
import { useConfirm } from '@/composables/useConfirm';
import { useI18n } from '@/composables/useI18n';

const { t } = useI18n();
const auth = useAuthStore();
const spaces = useSpacesStore();
const confirmApi = useConfirm();

const createForm = reactive({ name: '', slug: '' });
const editingId = ref<number | null>(null);
const editingName = ref('');
const busy = ref(false);
const error = ref('');
const message = ref('');

const slugPattern = /^[a-z][a-z0-9_-]{0,39}$/;
const slugInvalid = computed(() => Boolean(createForm.slug.trim()) && !slugPattern.test(createForm.slug.trim().toLowerCase()));
const username = computed(() => auth.user?.username || 'admin');

const spaceAddressPreview = computed(() => {
  const slug = createForm.slug.trim().toLowerCase();
  return auth.user?.isOwner ? '/' + slug : spacePath(username.value, { slug, isDefault: false });
});

function spaceAddress(space: Space) {
  return spacePath(username.value, space);
}

function visibilityLabel(space: Space) {
  if (space.visibility === 'private') return t('spaces.privateBadge');
  if (space.visibility === 'legacy') return t('spaces.legacyBadge');
  return t('spaces.publicBadge');
}

async function createSpace() {
  if (!createForm.name.trim() || !createForm.slug.trim() || slugInvalid.value || busy.value) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    const created = await spaces.createSpace({ name: createForm.name, slug: createForm.slug.trim() });
    spaces.selectSpace(created.id);
    createForm.name = '';
    createForm.slug = '';
    message.value = t('spaces.created');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

function startRename(space: Space) {
  editingId.value = space.id;
  editingName.value = space.name;
}

async function saveRename(space: Space) {
  const next = editingName.value.trim();
  if (!next || busy.value) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    await spaces.updateSpace(space.id, { name: next });
    editingId.value = null;
    message.value = t('spaces.updated');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

async function patchSpace(
  space: Space,
  patch: Parameters<typeof spaces.updateSpace>[1],
) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    await spaces.updateSpace(space.id, patch);
    message.value = t('spaces.updated');
  } catch (event) {
    error.value = event instanceof Error ? event.message : t('common.saveFailed');
  } finally {
    busy.value = false;
  }
}

async function makeHome(space: Space) {
  const confirmed = await confirmApi.confirm({
    title: t('spaces.makeHomeTitle'),
    message: t('spaces.makeHomeConfirm', { name: space.name, visibility: visibilityLabel(space) }),
    confirmText: t('spaces.makeHome'),
  });
  if (!confirmed) return;
  await patchSpace(space, { makeHome: true });
}

async function archiveSpace(space: Space) {
  const confirmed = await confirmApi.confirm({
    title: t('spaces.archiveTitle'),
    message: t('spaces.archiveConfirm', { name: space.name }),
    confirmText: t('spaces.archive'),
    tone: 'danger',
  });
  if (!confirmed) return;
  await patchSpace(space, { archived: true });
}

async function copyFixedLink(space: Space) {
  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  const url = `${origin}${spaceAddress(space)}`;
  try {
    await navigator.clipboard.writeText(url);
    message.value = t('spaces.copiedLink');
  } catch {
    error.value = t('common.saveFailed');
  }
}

onMounted(() => {
  void spaces.load(auth.user?.id ?? null, true).catch((event) => {
    error.value = event instanceof Error ? event.message : t('common.loadFailed');
  });
});
</script>

<template>
  <div class="admin-page-stack" data-testid="spaces-view">
    <AdminStateBanner v-if="error" :message="error" tone="error" />
    <AdminStateBanner v-if="message" :message="message" tone="success" />

    <section class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><Plus :size="17" /> {{ t('spaces.createTitle') }}</h2>
      </header>
      <form class="create-space-form" data-testid="create-space-form" @submit.prevent="createSpace">
        <div class="space-create-grid">
          <label class="field">
            <span>{{ t('spaces.nameLabel') }}</span>
            <input v-model="createForm.name" data-testid="new-space-name" :placeholder="t('spaces.namePlaceholder')" maxlength="120" required :disabled="busy" />
          </label>
          <label class="field">
            <span>{{ t('spaces.slugLabel') }}</span>
            <input v-model="createForm.slug" data-testid="new-space-slug" required :placeholder="t('spaces.slugPlaceholder')" maxlength="40" spellcheck="false" :disabled="busy" />
            <small v-if="createForm.slug.trim()" class="space-hint">{{ slugInvalid ? t('spaces.slugHint') : spaceAddressPreview }}</small>
          </label>
        </div>
        <div class="admin-section-actions">
          <button class="button" data-testid="create-space-submit" type="submit" :disabled="busy || !createForm.name.trim() || !createForm.slug.trim() || slugInvalid">
            <Plus :size="16" /> {{ t('spaces.createButton') }}
          </button>
        </div>
      </form>
    </section>

    <section class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><Layers :size="17" /> {{ t('admin.titleSpaces') }}</h2>
      </header>
      <div class="space-list">
        <article
          v-for="space in spaces.activeSpaces"
          :key="space.id"
          class="space-row"
          :class="{ 'is-active': spaces.activeSpaceId === space.id }"
          :data-testid="`space-row-${space.id}`"
        >
          <div class="space-main">
            <div v-if="editingId === space.id" class="rename-row">
              <input v-model="editingName" :data-testid="`rename-space-input-${space.id}`" maxlength="120" />
              <button class="button compact" :data-testid="`save-space-name-${space.id}`" type="button" :disabled="busy || !editingName.trim()" @click="saveRename(space)">
                <Save :size="14" /> {{ t('common.save') }}
              </button>
              <button class="button secondary compact" type="button" @click="editingId = null">{{ t('common.cancel') }}</button>
            </div>
            <div v-else class="space-title-row">
              <strong>{{ space.name }}</strong>
              <span v-if="spaces.activeSpaceId === space.id" class="space-chip is-accent">{{ t('spaces.activeBadge') }}</span>
              <span v-if="space.isDefault" class="space-chip is-default">{{ t('spaces.defaultBadge') }}</span>
              <span v-if="space.isHome" class="space-chip is-home">{{ t('spaces.homeBadge') }}</span>
              <span class="space-chip" :class="space.visibility === 'private' ? 'is-private' : 'is-public'">
                <Lock v-if="space.visibility === 'private'" :size="11" />
                <Globe v-else :size="11" />
                {{ visibilityLabel(space) }}
              </span>
            </div>
            <div class="space-url-row">
              <a :href="spaceAddress(space)" target="_blank" rel="noreferrer">{{ spaceAddress(space) }}</a>
              <button class="text-button" :data-testid="`copy-space-link-${space.id}`" type="button" @click="copyFixedLink(space)">
                <Copy :size="13" /> {{ t('spaces.copyLink') }}
              </button>
            </div>
          </div>

          <div class="space-controls">
            <a class="button secondary compact" :data-testid="`manage-content-${space.id}`" :href="dashboardPath('/dashboard/links', space.id)">
              <Layers :size="14" /> {{ t('admin.navContentManagement') }}
            </a>
            <button
              v-if="spaces.activeSpaceId !== space.id"
              class="button secondary compact"
              :data-testid="`switch-space-${space.id}`"
              type="button"
              @click="spaces.selectSpace(space.id)"
            >
              <Check :size="14" /> {{ t('spaces.switchHere') }}
            </button>
            <button class="button secondary compact" :data-testid="`rename-space-${space.id}`" type="button" :disabled="busy" @click="startRename(space)">
              {{ t('common.edit') }}
            </button>
            <button
              class="button secondary compact"
              :data-testid="`toggle-visibility-${space.id}`"
              type="button"
              :disabled="busy"
              @click="patchSpace(space, { visibility: space.visibility === 'private' ? 'public' : 'private' })"
            >
              <Eye :size="14" /> {{ space.visibility === 'private' ? t('spaces.publicBadge') : t('spaces.privateBadge') }}
            </button>
            <label v-if="space.visibility !== 'private'" class="listed-check">
              <input
                type="checkbox"
                :data-testid="`toggle-listed-${space.id}`"
                :checked="space.listed"
                :disabled="busy"
                @change="patchSpace(space, { listed: !space.listed })"
              />
              <span>{{ t('spaces.listedOnProfile') }}</span>
            </label>
            <button
              v-if="!space.isDefault"
              class="button secondary compact"
              :data-testid="`make-default-${space.id}`"
              type="button"
              :disabled="busy"
              @click="patchSpace(space, { makeDefault: true })"
            >
              <Star :size="14" /> {{ t('spaces.makeDefault') }}
            </button>
            <button
              v-if="auth.isPlatformOwner && !space.isHome"
              class="button secondary compact"
              :data-testid="`make-home-${space.id}`"
              type="button"
              :disabled="busy"
              @click="makeHome(space)"
            >
              <Home :size="14" /> {{ t('spaces.makeHome') }}
            </button>
            <button
              v-if="!space.isDefault"
              class="button danger compact"
              :data-testid="`archive-space-${space.id}`"
              type="button"
              :disabled="busy"
              @click="archiveSpace(space)"
            >
              <Archive :size="14" /> {{ t('spaces.archive') }}
            </button>
          </div>
        </article>
      </div>
    </section>

    <section v-if="spaces.archivedSpaces.length" class="admin-card admin-section">
      <header class="admin-section-head">
        <h2><Archive :size="17" /> {{ t('spaces.archivedSection') }}</h2>
      </header>
      <div class="space-list">
        <article v-for="space in spaces.archivedSpaces" :key="space.id" class="space-row" :data-testid="`archived-space-row-${space.id}`">
          <div class="space-main">
            <div class="space-title-row">
              <strong>{{ space.name }}</strong>
              <code>{{ spaceAddress(space) }}</code>
            </div>
          </div>
          <div class="space-controls">
            <button class="button secondary compact" :data-testid="`unarchive-space-${space.id}`" type="button" :disabled="busy" @click="patchSpace(space, { archived: false })">
              <RotateCcw :size="14" /> {{ t('spaces.unarchive') }}
            </button>
          </div>
        </article>
      </div>
    </section>
  </div>
</template>

<style scoped>
.create-space-form {
  display: grid;
  gap: 14px;
}

.space-create-grid {
  align-items: start;
  display: grid;
  gap: var(--ui-space-3);
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.space-hint {
  color: var(--ui-text-subtle);
  font-size: 11px;
  line-height: 1.4;
}

.space-list {
  display: grid;
  gap: 10px;
}

.space-row {
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-md);
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  transition: border-color var(--ui-dur-fast) var(--ui-ease), background-color var(--ui-dur-fast) var(--ui-ease);
}

.space-row:hover {
  border-color: var(--ui-border-strong);
}

.space-row.is-active {
  background: color-mix(in srgb, var(--ui-accent-soft) 28%, var(--ui-surface-sunken));
  border-color: color-mix(in srgb, var(--ui-accent) 48%, transparent);
}

.space-main {
  display: grid;
  gap: 6px;
}

.space-title-row,
.space-url-row,
.space-controls,
.rename-row {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.space-controls {
  border-top: 1px solid var(--ui-border);
  padding-top: 10px;
}

.space-url-row a {
  color: var(--ui-accent);
  font-size: 12.5px;
  text-decoration: none;
}

.space-url-row a:hover {
  text-decoration: underline;
}

.space-chip {
  align-items: center;
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text-muted);
  display: inline-flex;
  font-size: 11px;
  font-weight: 600;
  gap: 4px;
  line-height: 1.25;
  padding: 2px 7px;
}

.space-chip.is-accent {
  background: var(--ui-accent-soft);
  border-color: color-mix(in srgb, var(--ui-accent) 28%, transparent);
  color: var(--ui-accent);
}

.space-chip.is-default,
.space-chip.is-home {
  background: var(--ui-info-soft);
  border-color: color-mix(in srgb, var(--ui-info) 28%, transparent);
  color: var(--ui-info);
}

.space-chip.is-public {
  background: var(--ui-success-soft);
  border-color: color-mix(in srgb, var(--ui-success) 28%, transparent);
  color: var(--ui-success);
}

.space-chip.is-private {
  background: var(--ui-warning-soft);
  border-color: color-mix(in srgb, var(--ui-warning) 28%, transparent);
  color: var(--ui-warning);
}

.listed-check {
  align-items: center;
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text-muted);
  cursor: pointer;
  display: inline-flex;
  font-size: 12px;
  font-weight: 500;
  gap: 6px;
  height: var(--ui-control-h-sm);
  padding: 0 10px;
  transition: border-color var(--ui-dur-fast) var(--ui-ease);
}

.listed-check:hover {
  border-color: var(--ui-border-strong);
}

.listed-check input {
  accent-color: var(--ui-accent);
  height: 15px;
  width: 15px;
}

.rename-row input {
  height: var(--ui-control-h-sm);
  max-width: 260px;
  min-height: var(--ui-control-h-sm);
}

@media (max-width: 767px) {
  .space-create-grid {
    grid-template-columns: 1fr;
  }
}
</style>
