<script setup lang="ts">
import { computed, onMounted, reactive, ref, shallowRef } from 'vue';
import { GripVertical, Link2, MoveDown, MoveUp, Pencil, Plus, Save, Trash2, X } from '@lucide/vue';
import FolderGlyph from '@/components/FolderGlyph.vue';
import ContentManagementTabs from '@/components/admin/ContentManagementTabs.vue';
import LoadingOverlay from '@/components/admin/LoadingOverlay.vue';
import SortableList from '@/components/admin/SortableList.vue';
import { apiRequest, jsonBody } from '@/api/client';
import type { Folder, FolderVisibility, Link, NavigationEntry, Site } from '@/api/types';
import { useConfirm } from '@/composables/useConfirm';
import { notifyError, notifySuccess } from '@/composables/useToasts';
import { defaultNavigationEntries, getNavigationEntries, navigationEntriesVersion } from '@/utils/navigationEntries';
import { getPortalSettings, portalDefaults } from '@/utils/portal';
import { useI18n } from '@/composables/useI18n';

const { t } = useI18n();

const confirmApi = useConfirm();
const folders = ref<Folder[]>([]);
const links = ref<Link[]>([]);
const site = ref<Site | null>(null);
const isInitialLoading = ref(true);
const editingNotabId = ref<number | null>(null);
const editingName = ref('');
const savingNotabIds = ref(new Set<number>());
const deletingNotabIds = ref(new Set<number>());
const sortMode = ref(false);
const draftNotabIds = shallowRef<number[]>([]);
const isSavingSort = ref(false);
const isCreatingNotab = ref(false);
const isSavingNotab = ref(false);
const newNotab = reactive({ name: '', icon: '', description: '', visibility: 'inherited' as FolderVisibility });
const portal = reactive({ ...portalDefaults, label: 'NoDesk', url: '/nodesk' });
const navigationEntries = ref<NavigationEntry[]>(defaultNavigationEntries.map((entry) => ({ ...entry })));
const isSavingEntries = ref(false);

const folderById = computed(() => new Map(folders.value.map((folder) => [folder.id, folder])));
const notabs = computed(() => [...folders.value]
  .filter((folder) => !folder.parentId || !folderById.value.has(folder.parentId))
  .sort((a, b) => b.sortOrder - a.sortOrder || a.id - b.id));
const displayedNotabs = computed(() => {
  if (!sortMode.value) return notabs.value;
  return draftNotabIds.value.map((id) => folderById.value.get(id)).filter((folder): folder is Folder => Boolean(folder));
});

async function load() {
  isInitialLoading.value = true;
  try {
    const [loadedFolders, loadedLinks, loadedSite] = await Promise.all([
      apiRequest<Folder[]>('/api/admin/folders'),
      apiRequest<Link[]>('/api/admin/links'),
      apiRequest<Site>('/api/admin/site'),
    ]);
    folders.value = loadedFolders;
    if (!loadedFolders.length && window.location.hash === '#new-notab') startCreateNotab();
    links.value = loadedLinks;
    site.value = loadedSite;
    Object.assign(portal, getPortalSettings(loadedSite?.settings, '/nodesk'));
    navigationEntries.value = getNavigationEntries(loadedSite?.settings);
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('notabs.loadFailed'));
  } finally {
    isInitialLoading.value = false;
  }
}

function startCreateNotab() {
  Object.assign(newNotab, { name: '', icon: '', description: '', visibility: 'inherited' });
  isCreatingNotab.value = true;
  stopSorting();
}

function cancelCreateNotab() {
  isCreatingNotab.value = false;
  Object.assign(newNotab, { name: '', icon: '', description: '', visibility: 'inherited' });
}

async function saveNewNotab() {
  const name = newNotab.name.trim();
  if (!name || isSavingNotab.value) return;
  isSavingNotab.value = true;
  try {
    const saved = await apiRequest<Folder>('/api/admin/folders', {
      method: 'POST',
      body: jsonBody({
        parentId: null,
        name,
        icon: newNotab.icon,
        description: newNotab.description,
        visibility: newNotab.visibility,
      }),
    });
    folders.value = [...folders.value, saved];
    cancelCreateNotab();
    notifySuccess(t('notabs.created'));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('notabs.createFailed'));
  } finally {
    isSavingNotab.value = false;
  }
}

function addNavigationEntry() {
  const index = navigationEntries.value.length + 1;
  navigationEntries.value = [...navigationEntries.value, {
    id: `entry-${index}`,
    label: '',
    url: '',
    icon: 'link',
    enabled: true,
    openInNewTab: false,
  }];
}

function removeNavigationEntry(index: number) {
  navigationEntries.value = navigationEntries.value.filter((_, entryIndex) => entryIndex !== index);
}

async function saveNavigationEntries() {
  // Saving rewrites the whole settings object, so it must start from the loaded site, never `{}`.
  if (isSavingEntries.value || !site.value) return;
  isSavingEntries.value = true;
  try {
    const settings = {
      ...(site.value.settings || {}),
      portal: { ...portal },
      navigationEntries: navigationEntries.value.map((entry) => ({
        ...entry,
        label: entry.label.trim(),
        url: entry.url.trim(),
      })),
      navigationEntriesVersion,
    };
    const saved = await apiRequest<Site>('/api/admin/site', {
      method: 'PUT',
      body: jsonBody({ settings }),
    });
    site.value = saved;
    Object.assign(portal, getPortalSettings(saved?.settings || settings, '/nodesk'));
    navigationEntries.value = getNavigationEntries(saved?.settings || settings);
    notifySuccess(t('notabs.entriesSaved'));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('notabs.entriesSaveFailed'));
  } finally {
    isSavingEntries.value = false;
  }
}

function folderTreeIds(rootId: number) {
  const ids = new Set<number>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const folder of folders.value) {
      if (folder.parentId && ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id);
        changed = true;
      }
    }
  }
  return ids;
}

function descendantFolderCount(notabId: number) {
  return Math.max(0, folderTreeIds(notabId).size - 1);
}

function bookmarkCount(notabId: number) {
  const ids = folderTreeIds(notabId);
  return links.value.filter((link) => ids.has(link.folderId)).length;
}

function startRename(notab: Folder) {
  editingNotabId.value = notab.id;
  editingName.value = notab.name;
  stopSorting();
}

function cancelRename() {
  editingNotabId.value = null;
  editingName.value = '';
}

async function saveRename(notab: Folder) {
  const name = editingName.value.trim();
  if (!name || savingNotabIds.value.has(notab.id)) return;
  savingNotabIds.value = new Set([...savingNotabIds.value, notab.id]);
  try {
    const saved = await apiRequest<Folder>(`/api/admin/folders/${notab.id}`, {
      method: 'PUT',
      body: jsonBody({ name }),
    });
    folders.value = folders.value.map((folder) => (folder.id === notab.id ? { ...folder, ...saved } : folder));
    cancelRename();
    notifySuccess(t('notabs.renamed'));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('notabs.renameFailed'));
  } finally {
    const next = new Set(savingNotabIds.value);
    next.delete(notab.id);
    savingNotabIds.value = next;
  }
}

async function updateNotabVisibility(notab: Folder, visibility: FolderVisibility) {
  if (savingNotabIds.value.has(notab.id) || notab.isInbox) return;
  savingNotabIds.value = new Set([...savingNotabIds.value, notab.id]);
  try {
    const saved = await apiRequest<Folder>(`/api/admin/folders/${notab.id}`, {
      method: 'PUT',
      body: jsonBody({ visibility }),
    });
    folders.value = folders.value.map((folder) => (folder.id === notab.id ? { ...folder, ...saved } : folder));
    notifySuccess(t('notabs.visibilityUpdated'));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('notabs.visibilityUpdateFailed'));
  } finally {
    const next = new Set(savingNotabIds.value);
    next.delete(notab.id);
    savingNotabIds.value = next;
  }
}

async function removeNotab(notab: Folder) {
  const affectedIds = folderTreeIds(notab.id);
  const childCount = Math.max(0, affectedIds.size - 1);
  const affectedBookmarks = links.value.filter((link) => affectedIds.has(link.folderId)).length;
  const confirmed = await confirmApi.confirm({
    title: t('notabs.deleteTitle'),
    message: t('notabs.deleteConfirm', { name: notab.name, folders: childCount, bookmarks: affectedBookmarks }),
    confirmText: t('common.delete'),
    tone: 'danger',
  });
  if (!confirmed) return;

  deletingNotabIds.value = new Set([...deletingNotabIds.value, notab.id]);
  try {
    await apiRequest(`/api/admin/folders/${notab.id}`, { method: 'DELETE' });
    folders.value = folders.value.filter((folder) => !affectedIds.has(folder.id));
    links.value = links.value.filter((link) => !affectedIds.has(link.folderId));
    if (editingNotabId.value && affectedIds.has(editingNotabId.value)) cancelRename();
    notifySuccess(t('notabs.deleted'));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('notabs.deleteFailed'));
  } finally {
    const next = new Set(deletingNotabIds.value);
    next.delete(notab.id);
    deletingNotabIds.value = next;
  }
}

function startSorting() {
  cancelRename();
  draftNotabIds.value = notabs.value.map((notab) => notab.id);
  sortMode.value = true;
}

function stopSorting() {
  sortMode.value = false;
  draftNotabIds.value = [];
}

function reorderDraft(ids: number[]) {
  draftNotabIds.value = ids;
}

function moveDraft(notab: Folder, direction: -1 | 1) {
  const ids = [...draftNotabIds.value];
  const index = ids.indexOf(notab.id);
  const nextIndex = index + direction;
  if (index < 0 || nextIndex < 0 || nextIndex >= ids.length) return;
  [ids[index], ids[nextIndex]] = [ids[nextIndex], ids[index]];
  reorderDraft(ids);
}

async function saveSorting() {
  if (isSavingSort.value) return;
  const ids = [...draftNotabIds.value];
  isSavingSort.value = true;
  try {
    await apiRequest('/api/admin/folders/reorder', {
      method: 'PUT',
      body: jsonBody({ ids }),
    });
    const orderMap = new Map(ids.map((id, index) => [id, (ids.length - index) * 10]));
    folders.value = folders.value.map((folder) => ({ ...folder, sortOrder: orderMap.get(folder.id) || folder.sortOrder }));
    notifySuccess(t('notabs.sortSaved'));
    stopSorting();
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('notabs.sortSaveFailed'));
  } finally {
    isSavingSort.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="admin-page-stack">
    <ContentManagementTabs active="notabs" />

    <section class="admin-card admin-section compact-admin-section" data-testid="entry-management">
      <div class="admin-section-head">
        <h2>{{ t('notabs.entryManagement') }}</h2>
        <button class="button" data-testid="save-navigation-entries" type="button" :disabled="isSavingEntries || !site" @click="saveNavigationEntries">
          <Save :size="17" /> {{ isSavingEntries ? t('common.saving') : t('common.save') }}
        </button>
      </div>
      <div class="entry-list">
        <div class="entry-editor-row">
          <span class="entry-icon"><Link2 :size="17" /></span>
          <input v-model="portal.label" :aria-label="t('notabs.nodeskName')" maxlength="60" />
          <input v-model="portal.url" :aria-label="t('notabs.nodeskUrl')" maxlength="2048" />
          <label class="compact-toggle"><input v-model="portal.enabled" type="checkbox" /> {{ t('notabs.enabled') }}</label>
          <span class="entry-kind">NoDesk</span>
        </div>
        <div v-for="(entry, index) in navigationEntries" :key="entry.id" class="entry-editor-row">
          <span class="entry-icon"><Link2 :size="17" /></span>
          <input v-model="entry.label" :data-testid="index === navigationEntries.length - 1 && entry.id.startsWith('entry-') ? 'new-entry-label' : undefined" :aria-label="t('notabs.entryName')" maxlength="60" :placeholder="t('notabs.namePlaceholder')" />
          <input v-model="entry.url" :data-testid="index === navigationEntries.length - 1 && entry.id.startsWith('entry-') ? 'new-entry-url' : undefined" :aria-label="t('notabs.entryUrl')" maxlength="2048" :placeholder="t('notabs.urlPlaceholder')" />
          <label class="compact-toggle"><input v-model="entry.enabled" type="checkbox" /> {{ t('notabs.enabled') }}</label>
          <button class="icon-button danger" type="button" :title="t('notabs.deleteEntry')" @click="removeNavigationEntry(index)"><Trash2 :size="16" /></button>
        </div>
        <button class="add-list-row" data-testid="add-navigation-entry" type="button" :title="t('notabs.addEntry')" @click="addNavigationEntry">
          <Plus :size="18" />
        </button>
      </div>
    </section>

    <section class="admin-card admin-section compact-admin-section" data-testid="notab-management">
      <div class="admin-section-head">
        <h2>{{ t('notabs.list') }}</h2>
        <div class="toolbar">
          <span v-if="sortMode" class="sort-save-state">{{ t('notabs.unsaved') }}</span>
          <button
            v-if="!sortMode"
            class="button secondary"
            data-testid="start-notab-sort"
            type="button"
            :disabled="notabs.length < 2"
            @click="startSorting"
          >
            <GripVertical :size="17" /> {{ t('notabs.reorder') }}
          </button>
          <button v-else class="button secondary" type="button" @click="stopSorting"><X :size="17" /> {{ t('common.cancel') }}</button>
        </div>
      </div>

      <LoadingOverlay v-if="isInitialLoading" :label="t('notabs.loading')" />
      <div v-else class="admin-table notab-table mobile-card-table" :class="{ 'is-sorting': sortMode }">
        <div class="admin-table-head">
          <span>{{ sortMode ? t('notabs.sort') : t('notabs.icon') }}</span>
          <span>{{ t('notabs.name') }}</span>
          <span>{{ t('notabs.visibility') }}</span>
          <span>{{ t('notabs.folders') }}</span>
          <span>{{ t('notabs.bookmarks') }}</span>
          <span class="col-right">{{ t('notabs.actions') }}</span>
        </div>
        <SortableList :disabled="!sortMode" :aria-label="t('notabs.sortAria')" @reorder="reorderDraft">
          <article
            v-for="(notab, index) in displayedNotabs"
            :key="notab.id"
            class="admin-table-row sortable-admin-row"
            :data-testid="`notab-row-${notab.id}`"
            :data-id="notab.id"
          >
            <span class="folder-sort-cell" :data-label="sortMode ? t('notabs.sort') : t('notabs.icon')">
              <button v-if="sortMode" class="drag-handle" type="button" :title="t('notabs.dragHandle')" :aria-label="t('notabs.dragHandleAria')"><GripVertical :size="18" /></button>
              <FolderGlyph v-else :icon="notab.icon" :size="19" />
            </span>
            <span class="notab-name-cell" :data-label="t('notabs.name')">
              <input
                v-if="editingNotabId === notab.id"
                v-model="editingName"
                :data-testid="`notab-name-${notab.id}`"
                maxlength="16"
                :aria-label="t('notabs.nameAria')"
                @keydown.enter.prevent="saveRename(notab)"
                @keydown.esc.prevent="cancelRename"
              />
              <button v-else class="text-button" type="button" :disabled="sortMode" @click="startRename(notab)">{{ notab.name }}</button>
            </span>
            <span :data-label="t('notabs.visibility')">
              <select
                class="notab-visibility-select"
                :data-testid="`notab-visibility-${notab.id}`"
                :aria-label="t('notabs.visibility')"
                :value="notab.visibility || 'inherited'"
                :disabled="sortMode || savingNotabIds.has(notab.id) || Boolean(notab.isInbox)"
                @change="updateNotabVisibility(notab, ($event.target as HTMLSelectElement).value as FolderVisibility)"
              >
                <option value="inherited">{{ t('folders.visibilityInherited') }}</option>
                <option value="public">{{ t('folders.visibilityPublic') }}</option>
                <option value="private">{{ t('folders.visibilityPrivate') }}</option>
              </select>
            </span>
            <span :data-label="t('notabs.folders')">{{ t('notabs.folderCount', { count: descendantFolderCount(notab.id) }) }}</span>
            <span :data-label="t('notabs.bookmarks')">{{ t('notabs.bookmarkCount', { count: bookmarkCount(notab.id) }) }}</span>
            <span class="row-actions" :data-label="t('notabs.actions')">
              <template v-if="sortMode">
                <button class="icon-button secondary" :title="t('notabs.moveUp')" :disabled="index === 0" @click="moveDraft(notab, -1)"><MoveUp :size="16" /></button>
                <button class="icon-button secondary" :title="t('notabs.moveDown')" :disabled="index === displayedNotabs.length - 1" @click="moveDraft(notab, 1)"><MoveDown :size="16" /></button>
              </template>
              <template v-else-if="editingNotabId === notab.id">
                <button class="icon-button success" :data-testid="`save-notab-${notab.id}`" :title="t('notabs.saveName')" :disabled="savingNotabIds.has(notab.id)" @click="saveRename(notab)"><Save :size="16" /></button>
                <button class="icon-button secondary" :title="t('notabs.cancelRename')" :disabled="savingNotabIds.has(notab.id)" @click="cancelRename"><X :size="16" /></button>
              </template>
              <template v-else>
                <button class="icon-button secondary" :data-testid="`edit-notab-${notab.id}`" :title="t('notabs.rename')" @click="startRename(notab)"><Pencil :size="16" /></button>
                <button class="icon-button danger" :data-testid="`delete-notab-${notab.id}`" :title="t('notabs.deleteTitle')" :disabled="deletingNotabIds.has(notab.id)" @click="removeNotab(notab)"><Trash2 :size="16" /></button>
              </template>
            </span>
          </article>
        </SortableList>
        <article v-if="isCreatingNotab" class="admin-table-row inline-create-row">
          <span class="folder-sort-cell"><Plus :size="18" /></span>
          <span class="notab-name-cell"><input v-model="newNotab.name" data-testid="new-notab-name" maxlength="16" :aria-label="t('notabs.newNameAria')" @keydown.enter.prevent="saveNewNotab" /></span>
          <span :data-label="t('notabs.visibility')">
            <select
              v-model="newNotab.visibility"
              class="notab-visibility-select"
              data-testid="new-notab-visibility"
              :aria-label="t('notabs.visibility')"
            >
              <option value="inherited">{{ t('folders.visibilityInherited') }}</option>
              <option value="public">{{ t('folders.visibilityPublic') }}</option>
              <option value="private">{{ t('folders.visibilityPrivate') }}</option>
            </select>
          </span>
          <span></span>
          <span></span>
          <span class="row-actions">
            <button class="icon-button success" data-testid="save-new-notab" type="button" :title="t('notabs.saveNotab')" :disabled="isSavingNotab" @click="saveNewNotab"><Save :size="16" /></button>
            <button class="icon-button secondary" type="button" :title="t('common.cancel')" @click="cancelCreateNotab"><X :size="16" /></button>
          </span>
        </article>
        <button v-else-if="!sortMode" class="add-list-row" data-testid="add-notab-row" type="button" :title="t('notabs.addNotab')" @click="startCreateNotab"><Plus :size="18" /></button>
      </div>

      <div v-if="sortMode" class="sort-footer sticky-sort-footer">
        <strong>{{ t('notabs.total', { count: displayedNotabs.length }) }}</strong>
        <div class="toolbar">
          <button class="button secondary" type="button" @click="stopSorting"><X :size="17" /> {{ t('common.cancel') }}</button>
          <button class="button" data-testid="save-notab-sort" type="button" :disabled="isSavingSort" @click="saveSorting"><Save :size="17" /> {{ isSavingSort ? t('common.saving') : t('notabs.saveChanges') }}</button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.notab-table .admin-table-head,
.notab-table .admin-table-row {
  grid-template-columns: 72px minmax(180px, 1.3fr) 136px minmax(100px, 0.65fr) minmax(100px, 0.65fr) 160px;
  min-width: 780px;
}

.notab-table .admin-table-row > :nth-child(4),
.notab-table .admin-table-row > :nth-child(5) {
  color: var(--ui-text-muted);
  font-variant-numeric: tabular-nums;
}

.col-right {
  text-align: right;
}

.notab-visibility-select {
  background-color: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  height: var(--ui-control-h-sm);
  min-height: var(--ui-control-h-sm);
  padding: 0 28px 0 10px;
  width: 100%;
}

.notab-name-cell {
  align-items: center;
  display: flex;
  min-width: 0;
}

.notab-name-cell input {
  max-width: 360px;
  width: 100%;
}

.sort-footer strong {
  align-items: center;
  display: inline-flex;
  font-variant-numeric: tabular-nums;
  gap: 8px;
}

.entry-list {
  display: grid;
  gap: 8px;
}

.entry-editor-row {
  align-items: center;
  display: grid;
  gap: 10px;
  grid-template-columns: 36px minmax(120px, 0.7fr) minmax(220px, 1.5fr) auto 52px;
}

/* The last column also holds the "NoDesk" label, so it is wider than the delete button. */
.entry-editor-row > .icon-button {
  height: var(--ui-control-h);
  justify-self: end;
  width: var(--ui-control-h);
}

.entry-icon {
  align-items: center;
  color: var(--ui-text-muted);
  display: inline-flex;
  justify-content: center;
}

.entry-kind {
  align-items: center;
  color: var(--ui-text-muted);
  display: inline-flex;
  font-size: 12px;
  justify-content: flex-end;
}

.compact-toggle {
  align-items: center;
  color: var(--ui-text-muted);
  cursor: pointer;
  display: inline-flex;
  font-size: 13px;
  gap: 6px;
  white-space: nowrap;
}

.compact-toggle input {
  accent-color: var(--ui-accent);
}

.add-list-row {
  align-items: center;
  background: var(--ui-surface-sunken);
  border: 1px dashed var(--ui-border-strong);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text-muted);
  cursor: pointer;
  display: flex;
  justify-content: center;
  min-height: 42px;
  transition: background-color var(--ui-dur-fast) var(--ui-ease), border-color var(--ui-dur-fast) var(--ui-ease), color var(--ui-dur-fast) var(--ui-ease);
  width: 100%;
}

.add-list-row:hover {
  background: color-mix(in srgb, var(--ui-accent-soft) 45%, var(--ui-surface));
  border-color: color-mix(in srgb, var(--ui-accent) 42%, transparent);
  color: var(--ui-accent);
}

@media (max-width: 720px) {
  .entry-editor-row {
    grid-template-columns: 32px minmax(0, 1fr) 38px;
  }

  .entry-editor-row > input:nth-of-type(2),
  .compact-toggle {
    grid-column: 2 / -1;
  }
  .notab-table .admin-table-row {
    grid-template-columns: 1fr !important;
    min-width: 0;
  }

  .notab-name-cell input {
    max-width: none;
  }
}
</style>
