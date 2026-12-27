<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { Activity, Bookmark, Eye, FolderOpen, FolderTree, Globe, GripVertical, Link2, MoveDown, MoveUp, Pencil, Plus, RotateCcw, Save, Search, SearchX, Share2, Tag, Trash2, X } from '@lucide/vue';
import FolderGlyph from '@/components/FolderGlyph.vue';
import ContentManagementTabs from '@/components/admin/ContentManagementTabs.vue';
import AdminStateBanner from '@/components/admin/AdminStateBanner.vue';
import LinkDuplicatePanel from '@/components/admin/LinkDuplicatePanel.vue';
import FolderIconPicker from '@/components/admin/FolderIconPicker.vue';
import FolderSharePanel from '@/components/admin/FolderSharePanel.vue';
import LoadingOverlay from '@/components/admin/LoadingOverlay.vue';
import SortableFolderPills from '@/components/admin/SortableFolderPills.vue';
import SortableList from '@/components/admin/SortableList.vue';
import { apiRequest, jsonBody } from '@/api/client';
import type { BulkLinkResult, DuplicateLinkGroup, Folder, FolderVisibility, Link, LinkHealthResult, LinkHealthSummary } from '@/api/types';
import { useConfirm } from '@/composables/useConfirm';
import { notifyError, notifyInfo, notifySuccess } from '@/composables/useToasts';
import { useI18n } from '@/composables/useI18n';
import { useSpacesStore } from '@/stores/spaces';
import { formatShanghaiDateTime } from '@/utils/dateTime';
import { isCloudflare } from '@/utils/deployment';
import { sharedBookmarkDraft } from '@/utils/sharedBookmark';
import { useRoute, useRouter } from 'vue-router';

const { t } = useI18n();

const confirmApi = useConfirm();
const route = useRoute();
const router = useRouter();
const spacesStore = computed(() => {
  try { return useSpacesStore(); } catch { return null; }
});
const spaceHealthSettingKnown = computed(() => (
  Boolean(spacesStore.value?.activeSpace && typeof spacesStore.value.activeSpace.linkHealthCheckEnabled === 'boolean')
));
const spaceHealthCheckEnabled = computed(() => (
  !isCloudflare && (!spaceHealthSettingKnown.value || spacesStore.value?.activeSpace?.linkHealthCheckEnabled === true)
));
const isTogglingSpaceHealth = ref(false);
const folders = ref<Folder[]>([]);
const links = ref<Link[]>([]);
const selectedCategoryId = ref<number>(0);
const selectedFolderId = ref<number>(0);
const sortMode = ref(false);
const draftLinkIds = shallowRef<number[]>([]);
const form = reactive({ id: 0, folderId: 0, name: '', url: '', icon: '', description: '' });
const formCategoryId = ref(0);
const error = ref('');
const message = ref('');
const isInitialLoading = ref(true);
const loadFailed = ref(false);
let disposed = false;
const isSaving = ref(false);
const isCreatingLink = ref(false);
const isSavingSort = ref(false);
const deletingIds = ref(new Set<number>());
const updatingHealthIds = ref(new Set<number>());
type LinkStatus = 'unchecked' | 'ignored' | NonNullable<Link['healthStatus']>;
type LinkHealthFilter = '' | 'issues' | LinkStatus;

const HEALTH_FILTER_OPTIONS: ReadonlyArray<Exclude<LinkHealthFilter, ''>> = [
  'issues',
  'unchecked',
  'ok',
  'redirected',
  'restricted',
  'broken',
  'timeout',
  'invalid',
  'ignored',
];

const HEALTH_SUMMARY_ORDER: readonly LinkStatus[] = [
  'broken',
  'timeout',
  'invalid',
  'restricted',
  'redirected',
  'unchecked',
  'ok',
  'ignored',
];

const searchTerm = ref('');
function healthFromQuery(value: unknown): LinkHealthFilter {
  if (isCloudflare) return '';
  return HEALTH_FILTER_OPTIONS.find(option => option === value) ?? '';
}
const selectedHealth = ref<LinkHealthFilter>(healthFromQuery(route?.query.health));
watch(() => route?.query.health, (value) => {
  selectedHealth.value = healthFromQuery(value);
});
watch(() => route?.query.edit, (value) => {
  if (value && !isInitialLoading.value) openRequestedLinkEdit();
});
// Keep a shared link accurate when the recipient changes or clears its filter.
watch(selectedHealth, (value) => {
  if (!route?.query.health || route.query.health === value || route.query.edit || route.query.share_url) return;
  void router.replace({ query: { ...route.query, health: value || undefined }, hash: route.hash });
});
const selectedLinkIds = ref(new Set<number>());
const duplicateGroups = ref<DuplicateLinkGroup[]>([]);
const isBulkWorking = ref(false);
const isLoadingDuplicates = ref(false);
const isCheckingHealth = ref(false);
const editingLinkId = ref<number | null>(null);
const inlineForm = reactive({ name: '', url: '', categoryId: 0, folderId: 0, tags: '' });
const selectedTag = ref('');
const sharePanelOpen = ref(false);
const renamingTag = ref(false);
const tagRenameDraft = ref('');
const isSavingTag = ref(false);
const folderEditorOpen = ref(false);
const isCreatingFolder = ref(false);
const isSavingFolder = ref(false);
const isDeletingFolder = ref(false);
const isSavingFolderSort = ref(false);
const folderEditor = reactive({
  parentId: 0,
  visibility: 'inherited' as FolderVisibility,
  name: '',
  icon: '',
  description: '',
  password: '',
  passwordHint: '',
});

function folderVisibilityLabel(visibility?: FolderVisibility) {
  if (visibility === 'public') return t('folders.visibilityPublic');
  if (visibility === 'private') return t('folders.visibilityPrivate');
  return t('folders.visibilityInherited');
}

function healthStatus(link: Link): LinkStatus {
  if (link.healthCheckEnabled === false) return 'ignored';
  return link.healthStatus || 'unchecked';
}

function healthFilterLabel(status: Exclude<LinkHealthFilter, ''>) {
  if (status === 'issues') return t('links.needsAttention');
  if (status === 'ignored') return t('links.ignored');
  if (status === 'ok') return t('health.ok');
  if (status === 'redirected') return t('health.redirected');
  if (status === 'restricted') return t('health.restricted');
  if (status === 'broken') return t('health.broken');
  if (status === 'timeout') return t('health.timeout');
  if (status === 'invalid') return t('health.invalid');
  return t('links.unchecked');
}

function matchesHealthFilter(link: Link, filter: LinkHealthFilter) {
  if (!filter) return true;
  if (filter === 'issues') {
    return link.healthCheckEnabled !== false && ['broken', 'timeout', 'invalid'].includes(link.healthStatus ?? '');
  }
  return healthStatus(link) === filter;
}

function showHealthCode(link: Link) {
  return Boolean(link.healthCheckEnabled !== false && link.healthStatus && link.healthStatus !== 'ok' && link.healthStatusCode && link.healthStatusCode >= 300);
}

function healthStatusTitle(link: Link) {
  if (link.healthCheckEnabled === false) return t('links.ignored');
  if (!link.healthStatus) return t('links.noHealthCheck');
  return [
    healthFilterLabel(link.healthStatus),
    link.healthStatusCode,
    link.healthReason,
    link.healthCheckedAt ? t('links.checkedAt', { date: formatShanghaiDateTime(link.healthCheckedAt) }) : '',
  ].filter(Boolean).join(' · ');
}

const sortedFolders = computed(() => [...folders.value].sort((a, b) => b.sortOrder - a.sortOrder || a.id - b.id));
const folderById = computed(() => new Map(folders.value.map((folder) => [folder.id, folder])));
const categoryFolders = computed(() => sortedFolders.value.filter((folder) => !folder.parentId || !folderById.value.has(folder.parentId)));
const categoryFolderGroups = computed(() => categoryFolders.value.map((category) => ({
  category,
  folders: folderTree(category.id),
})));
const formCategoryFolders = computed(() => foldersForCategory(formCategoryId.value));
const selectedCategoryFolders = computed(() => {
  return categoryFolderGroups.value.find((item) => item.category.id === selectedCategoryId.value)?.folders || [];
});
const selectedCategoryFolder = computed(() => folderById.value.get(selectedCategoryId.value));
const sortableCategoryFolders = computed(() => selectedCategoryFolders.value.filter((folder) => folder.parentId === selectedCategoryId.value));
const nestedCategoryFolders = computed(() => selectedCategoryFolders.value.filter((folder) => (
  folder.id !== selectedCategoryId.value && folder.parentId !== selectedCategoryId.value
)));
const activeFolder = computed(() => selectedCategoryFolders.value.find((folder) => folder.id === selectedFolderId.value));
const activeFolderLinks = computed(() => links.value.filter((link) => link.folderId === activeFolder.value?.id).sort((a, b) => b.sortOrder - a.sortOrder || a.id - b.id));
const activeFolderLinkCount = computed(() => activeFolderLinks.value.length);
const linkById = computed(() => new Map(links.value.map((link) => [link.id, link])));
const hasActiveFilters = computed(() => Boolean(searchTerm.value.trim() || selectedTag.value || selectedHealth.value));
const healthSummaryItems = computed(() => {
  const counts = new Map<LinkStatus, number>();
  for (const link of links.value) {
    const status = healthStatus(link);
    counts.set(status, (counts.get(status) || 0) + 1);
  }
  return HEALTH_SUMMARY_ORDER
    .map((status) => ({ status, count: counts.get(status) || 0 }))
    .filter((item) => item.count > 0);
});
// A search spans every folder. The server filters by tag/health before ranking; until its answer
// arrives (or if it fails) the already-loaded links are filtered locally so typing never shows an
// empty table unnecessarily.
const searchHitIds = ref<number[] | null>(null);
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let searchSequence = 0;
watch([searchTerm, selectedTag, selectedHealth], ([value, tag, health]) => {
  clearTimeout(searchTimer);
  searchSequence += 1;
  searchHitIds.value = null;
  const query = value.trim();
  if (!query) return;
  const sequence = searchSequence;
  searchTimer = setTimeout(async () => {
    try {
      const params = new URLSearchParams({ q: query, limit: '100' });
      if (tag) params.set('tag', tag);
      if (health) params.set('health', health);
      const result = await apiRequest<{ items: Link[] }>(`/api/admin/links/search?${params.toString()}`);
      if (sequence === searchSequence) searchHitIds.value = result.items.map((item) => item.id);
    } catch {
      // Keep the local combined filter fallback.
      if (sequence === searchSequence) searchHitIds.value = null;
    }
  }, 200);
});
const tagCounts = computed(() => {
  const counts = new Map<string, number>();
  for (const link of links.value) for (const tag of link.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
});
const searchedLinks = computed(() => {
  const query = searchTerm.value.trim().toLowerCase();
  if (!query) return null;
  if (searchHitIds.value) return searchHitIds.value.map((id) => linkById.value.get(id)).filter((link): link is Link => Boolean(link));
  const terms = [...new Set(query.split(/\s+/))].slice(0, 8);
  return links.value.filter((link) => {
    const haystack = [link.name, link.url, link.description || ''].join(' ').toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
});
// Any active search, tag, or health filter spans every folder; multiple filters intersect.
const filteredLinks = computed(() => {
  if (sortMode.value) return draftLinkIds.value.map((id) => linkById.value.get(id)).filter((link): link is Link => Boolean(link));
  if (!hasActiveFilters.value) return activeFolderLinks.value;
  const base = searchedLinks.value || [...links.value].sort((a, b) => b.sortOrder - a.sortOrder || a.id - b.id);
  const tag = selectedTag.value;
  const health = selectedHealth.value;
  return base.filter((link) => (!tag || link.tags?.includes(tag)) && matchesHealthFilter(link, health));
});
const visibleSelectedIds = computed(() => selectedLinkIds.value.size
  ? filteredLinks.value.filter((link) => selectedLinkIds.value.has(link.id)).map((link) => link.id)
  : []);
const selectedCount = computed(() => visibleSelectedIds.value.length);
const allFilteredSelected = computed(() => selectedCount.value > 0 && selectedCount.value === filteredLinks.value.length);
watch(filteredLinks, () => {
  if (selectedLinkIds.value.size !== selectedCount.value) {
    selectedLinkIds.value = new Set(visibleSelectedIds.value);
  }
});

function parseTags(value: string) {
  return value.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean);
}

function selectTag(name: string) {
  selectedTag.value = selectedTag.value === name ? '' : name;
  renamingTag.value = false;
}

function selectHealthFilter(status: Exclude<LinkHealthFilter, ''>) {
  selectedHealth.value = selectedHealth.value === status ? '' : status;
}

function clearFilters() {
  clearTimeout(searchTimer);
  searchSequence += 1;
  searchHitIds.value = null;
  searchTerm.value = '';
  selectedTag.value = '';
  selectedHealth.value = '';
  renamingTag.value = false;
}

function startTagRename() {
  tagRenameDraft.value = selectedTag.value;
  renamingTag.value = true;
}

async function saveTagRename() {
  const from = selectedTag.value;
  const to = tagRenameDraft.value.trim();
  if (!from || !to || isSavingTag.value) return;
  if (to === from) {
    renamingTag.value = false;
    return;
  }
  isSavingTag.value = true;
  try {
    const result = await apiRequest<{ renamed: number; name: string }>('/api/admin/tags/rename', { method: 'PUT', body: jsonBody({ from, to }) });
    links.value = links.value.map((link) => {
      if (!link.tags?.includes(from)) return link;
      const tags: string[] = [];
      for (const tag of link.tags.map((item) => (item === from ? result.name : item))) if (!tags.some((item) => item.toLowerCase() === tag.toLowerCase())) tags.push(tag);
      return { ...link, tags };
    });
    selectedTag.value = result.name;
    renamingTag.value = false;
    notifySuccess(t('tags.renamed', { count: result.renamed }));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('tags.failed'));
  } finally {
    isSavingTag.value = false;
  }
}

async function deleteSelectedTag() {
  const name = selectedTag.value;
  if (!name || isSavingTag.value) return;
  const confirmed = await confirmApi.confirm({ title: t('tags.delete'), message: t('tags.deleteConfirm', { name }), confirmText: t('common.delete'), tone: 'danger' });
  if (!confirmed) return;
  isSavingTag.value = true;
  try {
    await apiRequest(`/api/admin/tags/${encodeURIComponent(name)}`, { method: 'DELETE' });
    links.value = links.value.map((link) => (link.tags?.includes(name) ? { ...link, tags: link.tags.filter((tag) => tag !== name) } : link));
    selectedTag.value = '';
    notifySuccess(t('tags.deleted'));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('tags.failed'));
  } finally {
    isSavingTag.value = false;
  }
}

function folderTree(rootId: number) {
  const result: Folder[] = [];
  const visit = (folder: Folder) => {
    result.push(folder);
    for (const child of sortedFolders.value.filter((item) => item.parentId === folder.id)) visit(child);
  };
  const root = folderById.value.get(rootId);
  if (root) visit(root);
  return result;
}

function preferredFolderId(categoryId: number) {
  return sortedFolders.value.find((folder) => folder.parentId === categoryId)?.id || categoryId;
}

function foldersForCategory(categoryId: number) {
  return categoryFolderGroups.value.find((item) => item.category.id === categoryId)?.folders || [];
}

function categoryIdForFolder(folderId: number) {
  let folder = folderById.value.get(folderId);
  const visited = new Set<number>();
  while (folder?.parentId && !visited.has(folder.id)) {
    visited.add(folder.id);
    folder = folderById.value.get(folder.parentId);
  }
  return folder?.id || 0;
}

function ensureCreationSelection() {
  const firstCategoryId = categoryFolders.value[0]?.id || 0;
  if (!categoryFolders.value.some((folder) => folder.id === formCategoryId.value)) {
    formCategoryId.value = categoryIdForFolder(form.folderId) || firstCategoryId;
  }
  if (!formCategoryFolders.value.some((folder) => folder.id === form.folderId)) {
    form.folderId = preferredFolderId(formCategoryId.value);
  }
}

function ensureCategorySelection() {
  if (!categoryFolders.value.some((folder) => folder.id === selectedCategoryId.value)) {
    selectedCategoryId.value = categoryFolders.value[0]?.id || 0;
  }
  if (!selectedCategoryFolders.value.some((folder) => folder.id === selectedFolderId.value)) {
    selectedFolderId.value = preferredFolderId(selectedCategoryId.value);
  }
}

async function load() {
  isInitialLoading.value = true;
  loadFailed.value = false;
  try {
    [folders.value, links.value] = await Promise.all([apiRequest<Folder[]>('/api/admin/folders'), apiRequest<Link[]>('/api/admin/links')]);
    ensureCategorySelection();
    ensureCreationSelection();
    selectedLinkIds.value = new Set();
    if (route?.query.share_url || route?.query.edit) selectedHealth.value = '';
    openSharedBookmark();
    if (folders.value.length && route?.hash === '#new-bookmark' && !isCreatingLink.value && !route.query.edit) startCreateLink();
    openRequestedLinkEdit();
    if (route?.hash === '#bookmark-tools' && !route.query.edit && !route.query.share_url) {
      void nextTick(() => document.getElementById('bookmark-tools')?.scrollIntoView?.({ block: 'center' }));
    }
  } catch (event) {
    loadFailed.value = true;
    notifyError(event instanceof Error ? event.message : t('links.loadFailed'));
  } finally {
    isInitialLoading.value = false;
  }
}

// "Share to NoNo" on Android opens /admin/links?share_url=…; prefill the new-bookmark row once.
function openSharedBookmark() {
  const draft = route ? sharedBookmarkDraft(route.query) : null;
  if (!draft) return;
  startCreateLink();
  form.url = draft.url;
  form.name = draft.name;
  const { share_url: _url, share_title: _title, health: _health, ...rest } = route.query;
  void router?.replace({ query: rest, hash: '#new-bookmark' });
  setTimeout(() => document.querySelector('[data-testid="new-link-name"]')?.scrollIntoView({ block: 'center' }), 0);
}

// Notifications link to /admin/links?edit=<id>; open that bookmark's inline editor once.
function openRequestedLinkEdit() {
  const raw = route?.query.edit;
  const id = Number(Array.isArray(raw) ? raw[0] : raw);
  if (!raw) return;
  const { edit: _edit, health: _health, ...rest } = route.query;
  void router?.replace({ query: rest, hash: route.hash });
  const link = Number.isInteger(id) ? linkById.value.get(id) : undefined;
  if (!link) {
    notifyError(t('links.editTargetMissing'));
    return;
  }
  clearFilters();
  selectedCategoryId.value = categoryIdForFolder(link.folderId) || selectedCategoryId.value;
  selectedFolderId.value = link.folderId;
  startInlineEdit(link);
  setTimeout(() => document.querySelector(`[data-testid="link-row-${link.id}"]`)?.scrollIntoView({ block: 'center' }), 0);
}

function selectCategory(category: Folder) {
  selectedCategoryId.value = category.id;
  selectedFolderId.value = preferredFolderId(category.id);
  closeFolderEditor();
  clearManagementState();
}

function selectFolder(folder: Folder) {
  selectedFolderId.value = folder.id;
  closeFolderEditor();
  clearManagementState();
}

function startFolderEdit() {
  const folder = activeFolder.value;
  if (!folder?.parentId || isSavingFolderSort.value) return;
  Object.assign(folderEditor, {
    parentId: folder.parentId,
    visibility: folder.visibility || 'inherited',
    name: folder.name,
    icon: folder.icon || '',
    description: folder.description || '',
    password: '',
    passwordHint: folder.passwordHint || '',
  });
  isCreatingFolder.value = false;
  folderEditorOpen.value = true;
  cancelInlineEdit();
  stopSorting();
}

function startFolderCreate() {
  if (isSavingFolderSort.value) return;
  Object.assign(folderEditor, {
    parentId: selectedCategoryId.value,
    visibility: 'inherited',
    name: '',
    icon: '',
    description: '',
    password: '',
    passwordHint: '',
  });
  isCreatingFolder.value = true;
  folderEditorOpen.value = true;
  cancelInlineEdit();
  stopSorting();
}

function closeFolderEditor() {
  folderEditorOpen.value = false;
  isCreatingFolder.value = false;
}

async function saveFolderEditor() {
  if (!folderEditor.name.trim() || !folderEditor.parentId || isSavingFolder.value || isSavingFolderSort.value) return;
  const current = activeFolder.value;
  if (!isCreatingFolder.value && !current?.parentId) return;
  const creating = isCreatingFolder.value;

  isSavingFolder.value = true;
  try {
    const payload = {
      parentId: folderEditor.parentId,
      visibility: folderEditor.visibility,
      name: folderEditor.name.trim(),
      icon: folderEditor.icon,
      description: folderEditor.description,
      passwordHint: folderEditor.passwordHint.trim(),
      ...(creating && folderEditor.password ? { password: folderEditor.password } : {}),
    };
    const saved = creating
      ? await apiRequest<Folder>('/api/admin/folders', { method: 'POST', body: jsonBody(payload) })
      : await apiRequest<Folder>(`/api/admin/folders/${current!.id}`, { method: 'PUT', body: jsonBody(payload) });
    folders.value = creating
      ? [...folders.value, saved]
      : folders.value.map((folder) => (folder.id === saved.id ? { ...folder, ...saved } : folder));
    selectedCategoryId.value = saved.parentId || saved.id;
    selectedFolderId.value = saved.id;
    closeFolderEditor();
    notifySuccess(t(creating ? 'folders.created' : 'folders.updated'));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t(creating ? 'common.saveFailed' : 'folders.updateFailed'));
  } finally {
    isSavingFolder.value = false;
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

async function removeActiveFolder() {
  const folder = activeFolder.value;
  if (!folder?.parentId || isDeletingFolder.value || isSavingFolderSort.value) return;
  const affectedIds = folderTreeIds(folder.id);
  const linkCount = links.value.filter((link) => affectedIds.has(link.folderId)).length;
  const confirmed = await confirmApi.confirm({
    title: t('folders.deleteTitle'),
    message: t('folders.deleteConfirm', { name: folder.name, links: linkCount }),
    confirmText: t('common.delete'),
    tone: 'danger',
  });
  if (!confirmed) return;

  isDeletingFolder.value = true;
  try {
    await apiRequest(`/api/admin/folders/${folder.id}`, { method: 'DELETE' });
    folders.value = folders.value.filter((item) => !affectedIds.has(item.id));
    links.value = links.value.filter((link) => !affectedIds.has(link.folderId));
    selectedFolderId.value = preferredFolderId(selectedCategoryId.value);
    closeFolderEditor();
    notifySuccess(t('folders.deleted'));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('folders.deleteFailed'));
  } finally {
    isDeletingFolder.value = false;
  }
}

async function saveFolderPillOrder(ids: number[]) {
  if (ids.length < 2 || isSavingFolderSort.value || folderEditorOpen.value || isSavingFolder.value || isDeletingFolder.value) return;
  const previousSortOrders = new Map(
    ids.map((id) => [id, folderById.value.get(id)?.sortOrder]).filter((entry): entry is [number, number] => entry[1] !== undefined),
  );
  const orderMap = new Map(ids.map((id, index) => [id, (ids.length - index) * 10]));
  folders.value = folders.value.map((folder) => (orderMap.has(folder.id) ? { ...folder, sortOrder: orderMap.get(folder.id)! } : folder));
  isSavingFolderSort.value = true;
  try {
    await apiRequest('/api/admin/folders/reorder', { method: 'PUT', body: jsonBody({ ids }) });
    notifySuccess(t('folders.sortSaved'));
  } catch (event) {
    folders.value = folders.value.map((folder) => (
      previousSortOrders.has(folder.id) ? { ...folder, sortOrder: previousSortOrders.get(folder.id)! } : folder
    ));
    notifyError(event instanceof Error ? event.message : t('folders.sortSaveFailed'));
  } finally {
    isSavingFolderSort.value = false;
  }
}

function clearManagementState() {
  clearFilters();
  selectedLinkIds.value = new Set();
  cancelInlineEdit();
  stopSorting();
}

function startInlineEdit(link: Link) {
  Object.assign(inlineForm, {
    name: link.name,
    url: link.url,
    categoryId: categoryIdForFolder(link.folderId),
    folderId: link.folderId,
    tags: (link.tags || []).join(', '),
  });
  editingLinkId.value = link.id;
  stopSorting();
}

function cancelInlineEdit() {
  editingLinkId.value = null;
}

function selectInlineCategory() {
  inlineForm.folderId = preferredFolderId(inlineForm.categoryId);
}

async function saveInlineEdit(link: Link) {
  if (!inlineForm.name.trim() || !inlineForm.url.trim() || !inlineForm.folderId) return;
  try {
    const payload = {
      name: inlineForm.name.trim(),
      url: inlineForm.url.trim(),
      folderId: inlineForm.folderId,
      tags: parseTags(inlineForm.tags),
    };
    const saved = await apiRequest<Link>(`/api/admin/links/${link.id}`, { method: 'PUT', body: jsonBody(payload) });
    links.value = links.value.map((item) => (item.id === link.id ? { ...item, ...saved } : item));
    editingLinkId.value = null;
    notifySuccess(t('links.updated'));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('links.updateFailed'));
  }
}

function reset() {
  Object.assign(form, {
    id: 0,
    folderId: preferredFolderId(formCategoryId.value) || sortedFolders.value[0]?.id || 0,
    name: '',
    url: '',
    icon: '',
    description: '',
  });
  isCreatingLink.value = false;
}

function startCreateLink() {
  reset();
  formCategoryId.value = selectedCategoryId.value || categoryFolders.value[0]?.id || 0;
  form.folderId = preferredFolderId(formCategoryId.value);
  isCreatingLink.value = true;
  void nextTick(() => document.querySelector<HTMLInputElement>('[data-testid="new-link-name"]')?.focus());
  cancelInlineEdit();
  stopSorting();
}

async function save() {
  const useInbox = !form.id && !folders.value.length;
  if (!form.name.trim() || !form.url.trim() || (!useInbox && !form.folderId) || isSaving.value || loadFailed.value) return;
  error.value = '';
  message.value = '';
  isSaving.value = true;
  try {
    const payload = {
      // The server creates a private inbox atomically with the first bookmark.
      ...(useInbox ? {} : { folderId: form.folderId }),
      name: form.name.trim(),
      url: form.url.trim(),
      icon: form.icon,
      description: form.description,
    };
    const saved = form.id
      ? await apiRequest<Link>(`/api/admin/links/${form.id}`, { method: 'PUT', body: jsonBody(payload) })
      : await apiRequest<Link>('/api/admin/links', { method: 'POST', body: jsonBody(payload) });
    if (disposed) return;
    const { existing, ...link } = saved;
    if (useInbox) {
      reset();
      await load();
      if (disposed || loadFailed.value) return;
    }
    if (form.id) links.value = links.value.map((item) => (item.id === link.id ? link : item));
    else if (!links.value.some((item) => item.id === link.id)) links.value = [...links.value, link];
    selectedCategoryId.value = categoryIdForFolder(link.folderId);
    selectedFolderId.value = link.folderId;
    message.value = existing ? t('links.alreadySaved', { name: link.name }) : form.id ? t('links.updated') : t('links.created');
    if (existing) notifyInfo(message.value);
    else notifySuccess(message.value);
    reset();
  } catch (event) {
    const text = event instanceof Error ? event.message : t('common.saveFailed');
    error.value = text;
    notifyError(text);
  } finally {
    isSaving.value = false;
  }
}

async function remove(link: Link) {
  const confirmed = await confirmApi.confirm({
    title: t('links.deleteTitle'),
    message: t('links.deleteConfirm', { name: link.name }),
    confirmText: t('common.delete'),
    tone: 'danger',
  });
  if (!confirmed) return;

  deletingIds.value = new Set([...deletingIds.value, link.id]);
  try {
    await apiRequest(`/api/admin/links/${link.id}`, { method: 'DELETE' });
    links.value = links.value.filter((item) => item.id !== link.id);
    notifySuccess(t('links.deleted'));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('links.deleteFailed'));
  } finally {
    const next = new Set(deletingIds.value);
    next.delete(link.id);
    deletingIds.value = next;
  }
}

function toggleLinkSelection(id: number, event: Event) {
  const checked = (event.target as HTMLInputElement).checked;
  const next = new Set(selectedLinkIds.value);
  if (checked) next.add(id);
  else next.delete(id);
  selectedLinkIds.value = next;
}

function toggleAllFilteredLinks() {
  if (!filteredLinks.value.length) return;
  if (allFilteredSelected.value) {
    selectedLinkIds.value = new Set();
  } else {
    selectedLinkIds.value = new Set(filteredLinks.value.map((link) => link.id));
  }
}

async function bulkDeleteSelected() {
  const ids = visibleSelectedIds.value;
  if (!ids.length) return;

  const confirmed = await confirmApi.confirm({
    title: t('links.bulkDeleteTitle'),
    message: t('links.bulkDeleteConfirm', { count: ids.length }),
    confirmText: t('common.delete'),
    tone: 'danger',
  });
  // Search or health results can change while the confirmation dialog is open.
  if (!confirmed || ids.length !== selectedCount.value || ids.some((id) => !selectedLinkIds.value.has(id))) return;

  isBulkWorking.value = true;
  try {
    const result = await apiRequest<BulkLinkResult>('/api/admin/links/bulk-delete', { method: 'POST', body: jsonBody({ ids }) });
    const deletedIds = new Set(ids);
    links.value = links.value.filter((link) => !deletedIds.has(link.id));
    selectedLinkIds.value = new Set();
    notifySuccess(t('links.bulkDeleted', { count: result.deleted ?? ids.length }));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('links.bulkDeleteFailed'));
  } finally {
    isBulkWorking.value = false;
  }
}

async function loadDuplicates() {
  isLoadingDuplicates.value = true;
  try {
    const result = await apiRequest<{ groups: DuplicateLinkGroup[] }>('/api/admin/links/duplicates');
    duplicateGroups.value = result.groups;
    notifySuccess(result.groups.length ? t('links.duplicatesFound', { count: result.groups.length }) : t('links.noDuplicates'));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('links.duplicatesFailed'));
  } finally {
    isLoadingDuplicates.value = false;
  }
}

async function toggleHealthCheck(link: Link) {
  if (isCloudflare || updatingHealthIds.value.has(link.id)) return;
  const enabled = link.healthCheckEnabled === false;
  updatingHealthIds.value.add(link.id);
  try {
    const saved = await apiRequest<Link>(`/api/admin/links/${link.id}`, {
      method: 'PUT',
      body: jsonBody({ healthCheckEnabled: enabled }),
    });
    links.value = links.value.map((item) => item.id === link.id ? saved : item);
    window.dispatchEvent(new CustomEvent('nono:notifications-changed'));
    notifySuccess(enabled ? t('links.healthResumed') : t('notifications.stopped'));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('links.updateFailed'));
  } finally {
    updatingHealthIds.value.delete(link.id);
  }
}

const checkableIds = computed(() => filteredLinks.value
  .filter(link => link.healthCheckEnabled !== false && (!selectedCount.value || selectedLinkIds.value.has(link.id)))
  .map(link => link.id));

async function toggleSpaceHealthCheck() {
  if (isCloudflare || !spacesStore.value?.activeSpace || isTogglingSpaceHealth.value) return;
  const next = !spaceHealthCheckEnabled.value;
  isTogglingSpaceHealth.value = true;
  try {
    await apiRequest('/api/admin/site', {
      method: 'PUT',
      body: jsonBody({ settings: { linkHealthCheck: { enabled: next } } }),
    });
    spacesStore.value.activeSpace.linkHealthCheckEnabled = next;
    if (!next) selectedHealth.value = '';
    window.dispatchEvent(new CustomEvent('nono:notifications-changed'));
    notifySuccess(t(next ? 'links.healthCheckEnabledToast' : 'links.healthCheckDisabledToast'));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('common.saveFailed'));
  } finally {
    isTogglingSpaceHealth.value = false;
  }
}

async function checkLinkHealth() {
  const ids = checkableIds.value;
  if (!spaceHealthCheckEnabled.value || !ids.length || isCheckingHealth.value) return;

  isCheckingHealth.value = true;
  try {
    const result = await apiRequest<{ summary: LinkHealthSummary; results: LinkHealthResult[] }>('/api/admin/links/health-check', { method: 'POST', body: jsonBody({ ids }) });
    mergeHealthResults(result.results);
    notifySuccess(t('links.healthDone', { count: result.summary.total }));
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('links.healthFailed'));
  } finally {
    isCheckingHealth.value = false;
  }
}

function mergeHealthResults(results: LinkHealthResult[]) {
  const byId = new Map(results.map((result) => [result.id, result]));
  links.value = links.value.map((link) => {
    const result = byId.get(link.id);
    if (!result || link.healthCheckEnabled === false) return link;
    return {
      ...link,
      healthStatus: result.status,
      healthStatusCode: result.statusCode ?? null,
      healthReason: result.reason ?? null,
      healthFinalUrl: result.finalUrl ?? null,
      healthCheckedAt: result.checkedAt,
    };
  });
}

function folderName(folderId: number) {
  return folders.value.find((folder) => folder.id === folderId)?.name || '-';
}

function categoryName(folderId: number) {
  return folderById.value.get(categoryIdForFolder(folderId))?.name || '-';
}

function startSorting() {
  if (hasActiveFilters.value || !activeFolderLinks.value.length) return;
  selectedLinkIds.value = new Set();
  draftLinkIds.value = activeFolderLinks.value.map((link) => link.id);
  sortMode.value = true;
}

function stopSorting() {
  sortMode.value = false;
  draftLinkIds.value = [];
}

function moveDraft(link: Link, direction: -1 | 1) {
  const ids = [...draftLinkIds.value];
  const index = ids.indexOf(link.id);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= ids.length) return;
  [ids[index], ids[next]] = [ids[next], ids[index]];
  draftLinkIds.value = ids;
}

function reorderDraft(ids: number[]) {
  draftLinkIds.value = ids;
}

async function saveSorting() {
  if (isSavingSort.value) return;
  isSavingSort.value = true;
  try {
    const ids = [...draftLinkIds.value];
    await apiRequest('/api/admin/links/reorder', { method: 'PUT', body: jsonBody({ ids }) });
    const orderMap = new Map(ids.map((id, index) => [id, (ids.length - index) * 10]));
    links.value = links.value.map((link) => (orderMap.has(link.id) ? { ...link, sortOrder: orderMap.get(link.id)! } : link));
    message.value = t('links.sortSaved');
    notifySuccess(message.value);
    stopSorting();
  } catch (event) {
    notifyError(event instanceof Error ? event.message : t('links.sortSaveFailed'));
  } finally {
    isSavingSort.value = false;
  }
}

watch(formCategoryId, (categoryId) => {
  if (!formCategoryFolders.value.some((folder) => folder.id === form.folderId)) {
    form.folderId = preferredFolderId(categoryId);
  }
});

onMounted(load);
onBeforeUnmount(() => {
  disposed = true;
  clearTimeout(searchTimer);
});
</script>

<template>
  <div class="admin-page-stack">
    <ContentManagementTabs active="links" />

    <AdminStateBanner v-if="message" :message="message" tone="success" />
    <AdminStateBanner v-if="error" :message="error" tone="error" />

    <LoadingOverlay v-if="isInitialLoading" :label="t('links.loading')" />
    <button v-else-if="loadFailed" type="button" class="button secondary" @click="load">{{ t('dashboard.retry') }}</button>
    <section v-else-if="!folders.length" class="admin-card admin-section compact-admin-section" data-testid="empty-space-bookmarks">
      <div class="admin-section-head">
        <h2><Bookmark :size="18" /> {{ t('spaces.emptySpaceTitle') }}</h2>
        <RouterLink class="button secondary compact" to="/dashboard/notabs#new-notab"><Plus :size="15" /> {{ t('notabs.addNotab') }}</RouterLink>
      </div>
      <form class="first-bookmark" @submit.prevent="save">
        <label class="field">
          <span>{{ t('links.name') }}</span>
          <input v-model="form.name" data-testid="new-link-name" maxlength="24" required :placeholder="t('links.newName')" />
        </label>
        <label class="field">
          <span>{{ t('links.url') }}</span>
          <input v-model="form.url" data-testid="new-link-url" inputmode="url" maxlength="4096" required placeholder="https://…" />
        </label>
        <button class="button" type="submit" data-testid="save-new-link" :disabled="isSaving || !form.name.trim() || !form.url.trim()">
          <Save :size="16" /> {{ isSaving ? t('common.saving') : t('links.saveLink') }}
        </button>
      </form>
    </section>
    <template v-else>
      <section class="admin-card admin-section compact-admin-section" data-testid="folder-card">
        <div class="admin-section-head">
          <h2><FolderTree :size="18" /> {{ t('folders.management') }}</h2>
        </div>
        <div class="management-filter-group">
          <div class="management-filter-label">NoTab</div>
          <nav class="folder-pills" :aria-label="t('links.notabNav')">
            <button
              v-for="category in categoryFolders"
              :key="category.id"
              class="folder-pill"
              :class="{ active: category.id === selectedCategoryId }"
              :aria-pressed="category.id === selectedCategoryId"
              :data-testid="`link-category-${category.id}`"
              type="button"
              @click="selectCategory(category)"
            >
              <FolderGlyph :icon="category.icon" :size="15" />{{ category.name }}
            </button>
          </nav>
        </div>
        <div class="management-filter-group">
          <div class="management-filter-label">{{ t('links.folder') }}</div>
          <div class="folder-pills folder-pill-sort-area">
            <button
              v-if="selectedCategoryFolder"
              class="folder-pill"
              :class="{ active: selectedCategoryId === activeFolder?.id }"
              :aria-pressed="selectedCategoryId === activeFolder?.id"
              data-testid="root-folder-pill"
              type="button"
              @click="selectFolder(selectedCategoryFolder)"
            >
              <FolderGlyph :icon="selectedCategoryFolder.icon" :size="15" />{{ selectedCategoryFolder.name }}
            </button>
            <SortableFolderPills
              :disabled="isSavingFolderSort || folderEditorOpen || isSavingFolder || isDeletingFolder || sortableCategoryFolders.length < 2"
              :aria-label="t('folders.sortAria')"
              @reorder="saveFolderPillOrder"
            >
              <button
                v-for="folder in sortableCategoryFolders"
                :key="folder.id"
                class="folder-pill sortable-folder-pill"
                :class="{ active: folder.id === activeFolder?.id }"
                :aria-pressed="folder.id === activeFolder?.id"
                aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
                :data-id="folder.id"
                :data-testid="`sortable-folder-pill-${folder.id}`"
                type="button"
                @click="selectFolder(folder)"
              >
                <GripVertical class="folder-pill-grip" :size="13" aria-hidden="true" />
                <FolderGlyph :icon="folder.icon" :size="15" />{{ folder.name }}
              </button>
            </SortableFolderPills>
            <button
              v-for="folder in nestedCategoryFolders"
              :key="folder.id"
              class="folder-pill nested-folder-pill"
              :class="{ active: folder.id === activeFolder?.id }"
              :aria-pressed="folder.id === activeFolder?.id"
              :data-testid="`nested-folder-pill-${folder.id}`"
              type="button"
              @click="selectFolder(folder)"
            >
              <FolderGlyph :icon="folder.icon" :size="15" />{{ folder.name }}
            </button>
            <button class="button secondary create-folder-button" data-testid="create-folder" type="button" :disabled="!selectedCategoryId || folderEditorOpen || isSavingFolderSort" @click="startFolderCreate">
              <Plus :size="16" /> {{ t('folders.createFolder') }}
            </button>
          </div>
        </div>

        <section id="folder-management" class="folder-management-panel" data-testid="folder-management" :aria-label="t('folders.management')">
          <form v-if="folderEditorOpen" class="folder-editor-form" data-testid="folder-editor" @submit.prevent="saveFolderEditor">
            <div class="folder-editor-field folder-editor-icon">
              <span>{{ t('folders.icon') }}</span>
              <FolderIconPicker v-model="folderEditor.icon" test-id="folder-editor-icon-picker" />
            </div>
            <label class="folder-editor-field folder-editor-name">
              <span>{{ t('folders.name') }}</span>
              <input v-model="folderEditor.name" data-testid="folder-editor-name" maxlength="16" required />
            </label>
            <label class="folder-editor-field">
              <span>{{ t('folders.parentNotab') }}</span>
              <select v-model.number="folderEditor.parentId" data-testid="folder-editor-category" required>
                <option v-for="category in categoryFolders" :key="category.id" :value="category.id">{{ category.name }}</option>
              </select>
            </label>
            <label class="folder-editor-field">
              <span>{{ t('folders.visibility') }}</span>
              <select
                v-model="folderEditor.visibility"
                data-testid="folder-editor-visibility"
                :disabled="!isCreatingFolder && Boolean(activeFolder?.isInbox)"
              >
                <option value="inherited">{{ t('folders.visibilityInherited') }}</option>
                <option value="public">{{ t('folders.visibilityPublic') }}</option>
                <option value="private">{{ t('folders.visibilityPrivate') }}</option>
              </select>
            </label>
            <label v-if="isCreatingFolder" class="folder-editor-field">
              <span>{{ t('folders.password') }}</span>
              <input v-model="folderEditor.password" data-testid="folder-editor-password" type="password" />
            </label>
            <label class="folder-editor-field">
              <span>{{ t('folders.tagline') }}</span>
              <input v-model="folderEditor.passwordHint" data-testid="folder-editor-hint" maxlength="30" />
            </label>
            <label class="folder-editor-field folder-editor-description">
              <span>{{ t('folders.aiPrompt') }}</span>
              <textarea v-model="folderEditor.description" data-testid="folder-editor-description" maxlength="400" :placeholder="t('folders.aiPromptPlaceholder')" />
            </label>
            <div class="folder-editor-actions">
              <button class="button secondary" type="button" :disabled="isSavingFolder" @click="closeFolderEditor"><X :size="16" /> {{ t('common.cancel') }}</button>
              <button class="button" data-testid="save-folder-editor" type="button" :disabled="isSavingFolder || !folderEditor.name.trim()" @click="saveFolderEditor"><Save :size="16" /> {{ isSavingFolder ? t('common.saving') : t('folders.saveEdit') }}</button>
            </div>
          </form>

          <div v-else-if="activeFolder" class="folder-summary-table" role="table" :aria-label="t('folders.management')">
            <div class="folder-summary-head" role="row">
              <span role="columnheader">{{ t('folders.icon') }}</span>
              <span class="folder-summary-name" role="columnheader">{{ t('folders.name') }}</span>
              <span role="columnheader">NoTab</span>
              <span role="columnheader">{{ t('folders.linkCountHeader') }}</span>
              <span role="columnheader">{{ t('folders.visibility') }}</span>
              <span role="columnheader">{{ t('folders.aiHint') }}</span>
              <span class="col-right" role="columnheader">{{ t('folders.actions') }}</span>
            </div>
            <div class="folder-summary-row" role="row">
              <span role="cell"><FolderGlyph :icon="activeFolder.icon" :size="18" /></span>
              <strong class="folder-summary-name" data-testid="active-folder-name" role="cell">{{ activeFolder.name }}</strong>
              <span role="cell">{{ activeFolder.parentId ? categoryName(activeFolder.id) : 'NoTab' }}</span>
              <span role="cell">{{ t('folders.linkCount', { count: activeFolderLinkCount }) }}</span>
              <span data-testid="active-folder-visibility" role="cell">{{ folderVisibilityLabel(activeFolder.visibility) }}</span>
              <span class="folder-summary-description" role="cell">{{ activeFolder.description || '-' }}</span>
              <span class="row-actions" role="cell">
                <button
                  class="icon-button"
                  :class="sharePanelOpen ? 'success' : 'secondary'"
                  data-testid="share-active-folder"
                  type="button"
                  :title="t('shares.title')"
                  :aria-label="t('shares.title')"
                  :aria-pressed="sharePanelOpen"
                  @click="sharePanelOpen = !sharePanelOpen"
                ><Share2 :size="16" /></button>
                <template v-if="activeFolder.parentId">
                  <button class="icon-button secondary" data-testid="edit-active-folder" type="button" :title="t('folders.renameAndIcon')" :disabled="isSavingFolderSort" @click="startFolderEdit"><Pencil :size="16" /></button>
                  <button class="icon-button danger" data-testid="delete-active-folder" type="button" :title="t('common.delete')" :disabled="isDeletingFolder || isSavingFolderSort" @click="removeActiveFolder"><Trash2 :size="16" /></button>
                </template>
                <a v-else class="button secondary folder-notab-link" href="/dashboard/notabs">{{ t('admin.navNotabs') }}</a>
              </span>
            </div>
          </div>
          <FolderSharePanel v-if="sharePanelOpen && activeFolder && !folderEditorOpen" :folder="activeFolder" />
        </section>

      </section>

      <section class="admin-card admin-section compact-admin-section" data-testid="bookmark-card">
        <div class="admin-section-head bookmark-section-head">
          <h2><Bookmark :size="18" /> {{ t('links.list') }}</h2>
          <div
            class="link-scope-summary"
            data-testid="link-scope-summary"
            aria-live="polite"
          >
            <span class="scope-pill" :class="hasActiveFilters && !sortMode ? 'scope-pill-global' : 'scope-pill-folder'">
              <Globe v-if="hasActiveFilters && !sortMode" :size="12" aria-hidden="true" />
              <FolderOpen v-else :size="12" aria-hidden="true" />
              <span>{{ hasActiveFilters && !sortMode ? t('links.scopeCrossFolder') : t('links.scopeCurrentFolder', { name: activeFolder?.name || t('links.noFolderSelected') }) }}</span>
            </span>
            <span class="scope-count">
              {{ hasActiveFilters && !sortMode
                ? t('links.filteredCount', { count: filteredLinks.length, total: links.length })
                : t('links.countSuffix', { count: filteredLinks.length }) }}
            </span>
            <template v-if="hasActiveFilters && !sortMode">
              <span v-if="selectedHealth" class="scope-chip" :class="`tone-${selectedHealth}`">
                {{ healthFilterLabel(selectedHealth) }}
              </span>
              <span v-if="selectedTag" class="scope-chip">#{{ selectedTag }}</span>
              <span v-if="searchTerm.trim()" class="scope-chip">“{{ searchTerm.trim() }}”</span>
            </template>
          </div>
        </div>
        <div
          v-if="!isCloudflare && healthSummaryItems.length && !sortMode"
          class="health-summary-bar"
          data-testid="health-summary-bar"
          role="group"
          :aria-label="t('links.healthSummaryLabel')"
        >
          <span class="management-filter-label">{{ t('links.healthAcrossFolders') }}</span>
          <button
            v-for="item in healthSummaryItems"
            :key="item.status"
            class="health-quick-chip"
            :class="[`status-${item.status}`, { active: selectedHealth === item.status }]"
            :aria-pressed="selectedHealth === item.status"
            :data-testid="`health-quick-${item.status}`"
            type="button"
            @click="selectHealthFilter(item.status)"
          >
            <i aria-hidden="true"></i>
            <span>{{ healthFilterLabel(item.status) }}</span>
            <small>{{ item.count }}</small>
          </button>
        </div>
        <div v-if="tagCounts.length && !sortMode" class="tag-filter-bar" data-testid="tag-filter-bar">
          <span class="management-filter-label"><Tag :size="14" /> {{ t('links.tags') }}</span>
          <div class="tag-filter-chips">
            <button
              v-for="tag in tagCounts"
              :key="tag.name"
              class="link-tag"
              :class="{ active: tag.name === selectedTag }"
              :aria-pressed="tag.name === selectedTag"
              :data-testid="`tag-filter-${tag.name}`"
              type="button"
              @click="selectTag(tag.name)"
            >#{{ tag.name }} <small>{{ tag.count }}</small></button>
          </div>
          <div v-if="selectedTag" class="tag-filter-actions">
            <template v-if="renamingTag">
              <input v-model="tagRenameDraft" class="tag-rename-input" data-testid="tag-rename-input" maxlength="32" :aria-label="t('tags.rename')" @keydown.enter.prevent="saveTagRename" />
              <button class="icon-button success" type="button" data-testid="save-tag-rename" :title="t('common.save')" :disabled="isSavingTag" @click="saveTagRename"><Save :size="15" /></button>
              <button class="icon-button secondary" type="button" :title="t('common.cancel')" @click="renamingTag = false"><X :size="15" /></button>
            </template>
            <template v-else>
              <button class="icon-button secondary" type="button" data-testid="rename-tag" :title="t('tags.rename')" :aria-label="t('tags.rename')" @click="startTagRename"><Pencil :size="15" /></button>
              <button class="icon-button danger" type="button" data-testid="delete-tag" :title="t('tags.delete')" :aria-label="t('tags.delete')" :disabled="isSavingTag" @click="deleteSelectedTag"><Trash2 :size="15" /></button>
              <button class="icon-button secondary" type="button" :title="t('tags.clear')" :aria-label="t('tags.clear')" @click="selectTag(selectedTag)"><X :size="15" /></button>
            </template>
          </div>
        </div>
        <div id="bookmark-tools" class="bulk-action-bar">
          <div class="bulk-list-tools">
            <div class="search-input-wrap">
              <Search :size="15" class="search-input-icon" aria-hidden="true" />
              <input
                data-testid="link-search"
                v-model="searchTerm"
                maxlength="200"
                class="admin-search-input"
                :disabled="sortMode"
                :aria-label="t('links.searchAria')"
                :placeholder="sortMode ? t('links.searchPaused') : t('links.searchPlaceholder')"
                @keydown.esc="searchTerm && (searchTerm = '')"
              />
            </div>
            <div v-if="!isCloudflare" class="health-filter-controls">
              <label
                v-if="!isCloudflare && spaceHealthSettingKnown && !sortMode"
                class="health-switch-pill"
                :class="{ 'is-enabled': spaceHealthCheckEnabled }"
                :title="t('site.linkHealthCheckHint')"
              >
                <input
                  type="checkbox"
                  data-testid="toggle-space-health-check"
                  :checked="spaceHealthCheckEnabled"
                  :disabled="isTogglingSpaceHealth"
                  @change="toggleSpaceHealthCheck"
                />
                <span>{{ t('links.healthCheckToggle') }}</span>
              </label>
              <select
                v-if="spaceHealthCheckEnabled"
                v-model="selectedHealth"
                class="health-filter-select"
                :class="{ 'is-active': Boolean(selectedHealth) && !sortMode }"
                data-testid="link-health-filter"
                :disabled="sortMode"
                :aria-label="t('links.healthFilterLabel')"
              >
                <option value="">{{ t('links.allStatuses') }}</option>
                <option v-for="status in HEALTH_FILTER_OPTIONS" :key="status" :value="status">{{ healthFilterLabel(status) }}</option>
              </select>
              <button
                v-if="hasActiveFilters && !sortMode"
                class="button secondary compact clear-filters-button"
                data-testid="clear-link-filters"
                type="button"
                @click="clearFilters"
              >
                <RotateCcw :size="14" aria-hidden="true" /> {{ t('links.clearFilters') }}
              </button>
            </div>
            <div class="bulk-utility-actions">
              <button
                v-if="!sortMode"
                class="button secondary compact"
                data-testid="start-link-sort"
                type="button"
                :disabled="!activeFolderLinks.length || hasActiveFilters"
                :title="hasActiveFilters ? t('links.sortRequiresFullFolder') : undefined"
                @click="startSorting"
              >
                <GripVertical :size="15" aria-hidden="true" /> {{ t('links.reorder') }}
              </button>
              <button v-else class="button secondary compact" type="button" @click="stopSorting"><X :size="15" aria-hidden="true" /> {{ t('links.exitSort') }}</button>
              <button class="button secondary compact" data-testid="load-duplicates" type="button" :disabled="isLoadingDuplicates || sortMode" @click="loadDuplicates">
                <Link2 :size="15" aria-hidden="true" /> {{ isLoadingDuplicates ? t('links.checking') : t('links.findDuplicates') }}
              </button>
            </div>
          </div>
          <div class="bulk-batch-row">
            <strong class="bulk-selection-status" :class="{ 'has-selection': selectedCount > 0 && !sortMode }">
              {{ sortMode ? t('links.sortingTitle') : selectedCount ? t('links.selectedCount', { count: selectedCount }) : t('links.bulkActions') }}
            </strong>
            <div v-if="!sortMode" class="bulk-controls">
              <button class="button secondary compact" data-testid="select-all-links" type="button" :disabled="!filteredLinks.length || isBulkWorking" @click="toggleAllFilteredLinks">
                {{ allFilteredSelected ? t('links.deselectAll') : t('links.selectAllCurrent') }}
              </button>
              <button v-if="spaceHealthCheckEnabled" class="button secondary compact" data-testid="check-link-health" type="button" :disabled="isCheckingHealth || !checkableIds.length" @click="checkLinkHealth">
                <Activity :size="15" aria-hidden="true" /> {{ isCheckingHealth ? t('links.checking') : t('links.healthCheck') }}
                <span v-if="selectedCount && !isCheckingHealth" class="button-count">{{ checkableIds.length }}</span>
              </button>
              <button class="button danger compact" data-testid="bulk-delete" type="button" :disabled="!selectedCount || isBulkWorking" @click="bulkDeleteSelected">
                <Trash2 :size="15" aria-hidden="true" /> {{ t('common.delete') }}
                <span v-if="selectedCount" class="button-count">{{ selectedCount }}</span>
              </button>
            </div>
          </div>
        </div>
        <LinkDuplicatePanel :groups="duplicateGroups" :folder-name="folderName" />
        <div class="admin-table bookmark-table mobile-card-table" :class="{ 'is-sorting': sortMode, 'health-disabled': !spaceHealthCheckEnabled }">
          <div class="admin-table-head">
            <span>{{ t('links.select') }}</span>
            <span></span>
            <span>{{ t('links.name') }}</span>
            <span>{{ t('links.url') }}</span>
            <span>{{ t('links.folder') }}</span>
            <span>NoTab</span>
            <span v-if="spaceHealthCheckEnabled">{{ t('links.status') }}</span>
            <span class="col-right">{{ t('links.actions') }}</span>
          </div>
          <SortableList :disabled="!sortMode" :aria-label="t('links.sortAria')" @reorder="reorderDraft">
            <article v-for="(link, index) in filteredLinks" :key="link.id" class="admin-table-row sortable-admin-row" :data-testid="`link-row-${link.id}`" :data-id="link.id">
              <span class="selection-cell" :data-label="t('links.select')">
                <input :data-testid="`select-link-${link.id}`" type="checkbox" :disabled="sortMode" :checked="selectedLinkIds.has(link.id)" @change="toggleLinkSelection(link.id, $event)" />
              </span>
              <span class="sort-cell" :data-label="t('links.sort')">
                <button v-if="sortMode" class="drag-handle" type="button" :title="t('links.dragHandle')" :aria-label="t('links.dragHandleAria')"><GripVertical :size="18" /></button>
                <Link2 v-else :size="16" />
              </span>
              <span :data-label="t('links.name')">
                <template v-if="editingLinkId === link.id">
                  <input
                    v-model="inlineForm.name"
                    class="inline-link-input"
                    :data-testid="`inline-link-name-${link.id}`"
                    maxlength="24"
                  />
                  <input
                    v-model="inlineForm.tags"
                    class="inline-link-input inline-link-tags"
                    :data-testid="`inline-link-tags-${link.id}`"
                    :aria-label="t('links.tags')"
                    :placeholder="t('links.tagsPlaceholder')"
                  />
                </template>
                <template v-else>
                  <span :data-testid="`link-name-${link.id}`">{{ link.name }}</span>
                  <span v-if="link.tags?.length" class="link-tag-list">
                    <button
                      v-for="tag in link.tags"
                      :key="tag"
                      class="link-tag"
                      :class="{ active: tag === selectedTag }"
                      type="button"
                      @click="selectTag(tag)"
                    >#{{ tag }}</button>
                  </span>
                </template>
              </span>
              <span class="url-cell" :data-label="t('links.url')">
                <input
                  v-if="editingLinkId === link.id"
                  v-model="inlineForm.url"
                  class="inline-link-input"
                  :data-testid="`inline-link-url-${link.id}`"
                  type="url"
                />
                <template v-else>{{ link.url }}</template>
              </span>
              <span :data-label="t('links.folder')">
                <select
                  v-if="editingLinkId === link.id"
                  v-model.number="inlineForm.folderId"
                  class="inline-link-select"
                  :data-testid="`inline-link-folder-${link.id}`"
                  :aria-label="t('links.linkFolder')"
                >
                  <option v-for="folder in foldersForCategory(inlineForm.categoryId)" :key="folder.id" :value="folder.id">{{ folder.name }}</option>
                </select>
                <template v-else>{{ folderName(link.folderId) }}</template>
              </span>
              <span data-label="NoTab">
                <select
                  v-if="editingLinkId === link.id"
                  v-model.number="inlineForm.categoryId"
                  class="inline-link-select"
                  :data-testid="`inline-link-category-${link.id}`"
                  :aria-label="t('links.notabNav')"
                  @change="selectInlineCategory"
                >
                  <option v-for="category in categoryFolders" :key="category.id" :value="category.id">{{ category.name }}</option>
                </select>
                <template v-else>{{ categoryName(link.folderId) }}</template>
              </span>
              <span
                v-if="spaceHealthCheckEnabled"
                class="link-health-cell"
                :class="`status-${healthStatus(link)}`"
                :data-label="t('links.status')"
                :data-testid="`link-health-${link.id}`"
                :title="healthStatusTitle(link)"
              >
                <span class="link-health-value">
                  <i aria-hidden="true"></i>
                  <span>{{ healthFilterLabel(healthStatus(link)) }}</span>
                  <code v-if="showHealthCode(link)" class="link-health-code">{{ link.healthStatusCode }}</code>
                </span>
              </span>
              <span class="row-actions" :data-label="t('links.actions')">
                <template v-if="sortMode">
                  <button class="icon-button secondary" :title="t('links.moveUp')" :disabled="index === 0" @click="moveDraft(link, -1)"><MoveUp :size="16" /></button>
                  <button class="icon-button secondary" :title="t('links.moveDown')" :disabled="index === filteredLinks.length - 1" @click="moveDraft(link, 1)"><MoveDown :size="16" /></button>
                </template>
                <template v-else>
                  <template v-if="editingLinkId === link.id">
                    <button class="icon-button success" :data-testid="`save-inline-link-${link.id}`" :title="t('links.saveInline')" @click="saveInlineEdit(link)"><Save :size="16" /></button>
                    <button class="icon-button secondary" :title="t('links.cancelInline')" @click="cancelInlineEdit"><X :size="16" /></button>
                  </template>
                  <template v-else>
                    <button class="icon-button secondary" :data-testid="`edit-link-${link.id}`" :title="t('links.editInline')" @click="startInlineEdit(link)"><Pencil :size="16" /></button>
                    <a class="icon-button success" :href="link.url" :title="t('links.open')" target="_blank" rel="noreferrer"><Eye :size="16" /></a>
                    <button
                      v-if="spaceHealthCheckEnabled && !link.healthCheckUnavailable && (link.healthCheckEnabled === false || matchesHealthFilter(link, 'issues'))"
                      class="text-button health-toggle"
                      type="button"
                      :data-testid="`toggle-health-${link.id}`"
                      :title="link.healthCheckEnabled === false ? t('links.resumeHealth') : t('notifications.stopChecking')"
                      :disabled="updatingHealthIds.has(link.id) || deletingIds.has(link.id)"
                      @click="toggleHealthCheck(link)"
                    >{{ link.healthCheckEnabled === false ? t('links.resume') : t('links.ignore') }}</button>
                    <button class="icon-button danger" :data-testid="`delete-link-${link.id}`" :title="t('common.delete')" :disabled="deletingIds.has(link.id)" @click="remove(link)"><Trash2 :size="16" /></button>
                  </template>
                </template>
              </span>
            </article>
          </SortableList>
          <div v-if="!filteredLinks.length && !sortMode && !isCreatingLink" class="links-empty-state" data-testid="links-empty-state">
            <span class="links-empty-icon" aria-hidden="true">
              <SearchX v-if="hasActiveFilters" :size="18" />
              <Bookmark v-else :size="18" />
            </span>
            <div class="links-empty-copy">
              <strong>{{ hasActiveFilters ? t('links.emptyFilteredTitle') : t('links.emptyFolderTitle') }}</strong>
              <p v-if="isCloudflare">{{ hasActiveFilters ? t('links.emptySearchHint') : t('links.emptyFolderSearchHint') }}</p>
              <p v-else>{{ hasActiveFilters ? t('links.emptyFilteredHint') : t('links.emptyFolderHint') }}</p>
            </div>
            <button
              v-if="hasActiveFilters"
              class="button secondary compact"
              data-testid="empty-clear-link-filters"
              type="button"
              @click="clearFilters"
            >
              <RotateCcw :size="14" aria-hidden="true" /> {{ t('links.clearFilters') }}
            </button>
          </div>
          <article v-if="isCreatingLink && !sortMode" class="admin-table-row inline-create-link-row">
            <span></span>
            <span class="sort-cell"><Plus :size="17" /></span>
            <span :data-label="t('links.name')"><input v-model="form.name" class="inline-link-input" data-testid="new-link-name" maxlength="24" :aria-label="t('links.newName')" /></span>
            <span class="url-cell" :data-label="t('links.url')"><input v-model="form.url" class="inline-link-input" data-testid="new-link-url" type="url" :aria-label="t('links.newUrl')" /></span>
            <span :data-label="t('links.folder')">
              <select v-model.number="form.folderId" class="inline-link-select" data-testid="new-link-folder" :aria-label="t('links.newFolder')">
                <option v-for="folder in formCategoryFolders" :key="folder.id" :value="folder.id">{{ folder.name }}</option>
              </select>
            </span>
            <span data-label="NoTab">
              <select v-model.number="formCategoryId" class="inline-link-select" data-testid="new-link-category" :aria-label="t('links.newNotab')">
                <option v-for="category in categoryFolders" :key="category.id" :value="category.id">{{ category.name }}</option>
              </select>
            </span>
            <span v-if="spaceHealthCheckEnabled" class="link-health-cell status-unchecked" :data-label="t('links.status')"><span class="link-health-value"><i aria-hidden="true"></i>{{ t('links.unchecked') }}</span></span>
            <span class="row-actions" :data-label="t('links.actions')">
              <button class="icon-button success" data-testid="save-new-link" type="button" :title="t('links.saveLink')" :disabled="isSaving || !form.name.trim() || !form.url.trim() || !form.folderId" @click="save"><Save :size="16" /></button>
              <button class="icon-button secondary" type="button" :title="t('common.cancel')" @click="reset"><X :size="16" /></button>
            </span>
          </article>
          <button v-else-if="!sortMode" id="new-bookmark" class="add-list-row" data-testid="add-link-row" type="button" :title="t('links.addLink')" @click="startCreateLink"><Plus :size="18" /></button>
        </div>
        <div v-if="sortMode" class="sort-footer sticky-sort-footer">
          <strong>{{ activeFolder?.name || t('links.noFolderSelected') }} · {{ t('links.countSuffix', { count: filteredLinks.length }) }}<span v-if="sortMode">{{ t('links.unsavedSuffix') }}</span></strong>
          <div class="toolbar">
            <button class="button secondary" type="button" @click="stopSorting"><X :size="17" /> {{ t('links.exitSort') }}</button>
            <button class="button" data-testid="save-link-sort" type="button" :disabled="isSavingSort" @click="saveSorting"><Save :size="17" /> {{ isSavingSort ? t('common.saving') : t('links.saveChanges') }}</button>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.first-bookmark {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) auto;
  align-items: end;
  gap: 12px;
}
.first-bookmark .field { margin: 0; min-width: 0; }
@media (max-width: 767px) {
  .first-bookmark { grid-template-columns: minmax(0, 1fr); }
}

.tag-filter-bar {
  align-items: center;
  display: grid;
  gap: 10px;
  grid-template-columns: auto minmax(0, 1fr) auto;
}

.tag-filter-bar .management-filter-label {
  align-items: center;
  display: inline-flex;
  gap: 5px;
}

.tag-filter-chips,
.link-tag-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.link-tag-list {
  margin-top: 4px;
}

.link-tag {
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text-muted);
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
  max-width: 100%;
  overflow-wrap: anywhere;
  padding: 4px 9px;
  transition: background-color var(--ui-dur-fast) var(--ui-ease), border-color var(--ui-dur-fast) var(--ui-ease), color var(--ui-dur-fast) var(--ui-ease);
}

.link-tag small {
  font-variant-numeric: tabular-nums;
  margin-left: 3px;
  opacity: 0.78;
}

.link-tag:hover,
.link-tag.active {
  background: var(--ui-accent-soft);
  border-color: color-mix(in srgb, var(--ui-accent) 28%, transparent);
  color: var(--ui-accent);
}

.tag-filter-actions {
  align-items: center;
  display: flex;
  gap: 6px;
}

.tag-rename-input {
  min-height: 32px;
  width: 140px;
}

.inline-link-tags {
  margin-top: 6px;
}

@media (max-width: 720px) {
  .tag-filter-bar {
    grid-template-columns: 1fr;
  }
}

.folder-pill-sort-area {
  align-items: center;
  flex-wrap: nowrap;
  overflow-x: auto;
  padding-bottom: 2px;
}

.create-folder-button {
  flex: 0 0 auto;
  margin-left: 6px;
  min-height: var(--ui-control-h-sm);
  white-space: nowrap;
}

.sortable-folder-pills {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  gap: var(--ui-space-1);
}

.sortable-folder-pill {
  align-items: center;
  display: inline-flex;
  gap: 5px;
  user-select: none;
}

.nested-folder-pill {
  opacity: 0.84;
}

.folder-pill-grip {
  margin-left: -5px;
  opacity: 0.42;
}

.sortable-folder-pill:hover .folder-pill-grip,
.sortable-folder-pill:focus-visible .folder-pill-grip,
.sortable-folder-pill.active .folder-pill-grip {
  opacity: 0.8;
}

.sortable-folder-pill-ghost {
  opacity: 0.35;
}

.folder-management-panel {
  display: grid;
  gap: 12px;
}

.folder-summary-table {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-md);
  min-width: 0;
  overflow-x: auto;
}

.folder-summary-head,
.folder-summary-row {
  align-items: center;
  display: grid;
  grid-template-columns: 58px minmax(160px, 1fr) minmax(96px, 0.55fr) 104px 104px minmax(180px, 1.2fr) 104px;
  min-width: 860px;
}

.folder-summary-head {
  background: var(--ui-surface-sunken);
  border-bottom: 1px solid var(--ui-border);
  color: var(--ui-text-muted);
  font-size: 11.5px;
  font-weight: 600;
}

.folder-summary-head > *,
.folder-summary-row > * {
  min-width: 0;
  padding: 10px 12px;
}

.folder-summary-name {
  padding-left: 18px;
  text-align: left;
}

.col-right {
  text-align: right;
}

.folder-summary-row {
  min-height: 52px;
}

.folder-summary-row > span,
.folder-summary-row > strong {
  font-size: 13px;
}

.folder-summary-row > :nth-child(4) {
  font-variant-numeric: tabular-nums;
}

.folder-summary-description {
  color: var(--ui-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.folder-notab-link {
  min-height: var(--ui-control-h-sm);
  padding-inline: 9px;
}

.folder-editor-form {
  align-items: end;
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(110px, 0.7fr) minmax(180px, 1.2fr) minmax(150px, 0.9fr) minmax(160px, 1fr);
  min-width: 0;
}

.folder-editor-field {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.folder-editor-field > span {
  color: var(--ui-text-muted);
  font-size: 11px;
  font-weight: 600;
}

.folder-editor-field input,
.folder-editor-field select,
.folder-editor-field textarea {
  background-color: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text);
  font-family: inherit;
  font-size: 13px;
  min-height: var(--ui-control-h);
  min-width: 0;
  padding: 8px 12px;
  width: 100%;
}

.folder-editor-field select {
  font-weight: 500;
  padding: 0 32px 0 11px;
}

.folder-editor-field input:focus,
.folder-editor-field select:focus,
.folder-editor-field textarea:focus {
  border-color: var(--ui-accent);
  box-shadow: var(--ui-focus-ring);
  outline: none;
}

.folder-editor-description {
  grid-column: 1 / -1;
}


.folder-editor-description textarea {
  min-height: 68px;
  resize: vertical;
}

.folder-editor-actions {
  display: flex;
  gap: 8px;
  grid-column: 1 / -1;
  justify-content: flex-end;
}

.bookmark-section-head {
  align-items: center;
  gap: 8px 12px;
}

.link-scope-summary {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.scope-pill {
  align-items: center;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text-muted);
  display: inline-flex;
  font-size: 12px;
  font-weight: 600;
  gap: 5px;
  line-height: 1.2;
  max-width: 100%;
  padding: 4px 8px;
}

.scope-pill > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scope-pill-global {
  background: var(--ui-accent-soft);
  border-color: color-mix(in srgb, var(--ui-accent) 28%, transparent);
  color: color-mix(in srgb, var(--ui-accent) 66%, var(--ui-text));
}

.scope-count {
  color: var(--ui-text-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.scope-chip {
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  color: var(--ui-text);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1.2;
  max-width: 180px;
  overflow: hidden;
  padding: 3px 8px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scope-chip.tone-ok {
  background: var(--ui-success-soft);
  border-color: color-mix(in srgb, var(--ui-success) 24%, transparent);
  color: color-mix(in srgb, var(--ui-success) 66%, var(--ui-text));
}

.scope-chip.tone-redirected,
.scope-chip.tone-restricted {
  background: var(--ui-warning-soft);
  border-color: color-mix(in srgb, var(--ui-warning) 26%, transparent);
  color: color-mix(in srgb, var(--ui-warning) 66%, var(--ui-text));
}

.scope-chip.tone-issues,
.scope-chip.tone-broken,
.scope-chip.tone-invalid {
  background: var(--ui-danger-soft);
  border-color: color-mix(in srgb, var(--ui-danger) 26%, transparent);
  color: color-mix(in srgb, var(--ui-danger) 82%, var(--ui-text));
}

.scope-chip.tone-timeout {
  background: var(--ui-info-soft);
  border-color: color-mix(in srgb, var(--ui-info) 26%, transparent);
  color: color-mix(in srgb, var(--ui-info) 66%, var(--ui-text));
}

.health-summary-bar {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.health-quick-chip {
  align-items: center;
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text-muted);
  cursor: pointer;
  display: inline-flex;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  gap: 6px;
  line-height: 1;
  min-height: 28px;
  padding: 0 9px;
  transition:
    background-color var(--ui-dur-fast) var(--ui-ease),
    border-color var(--ui-dur-fast) var(--ui-ease),
    color var(--ui-dur-fast) var(--ui-ease);
}

.health-quick-chip:hover {
  background: var(--ui-surface-sunken);
  border-color: var(--ui-border-strong);
  color: var(--ui-text);
}

.health-quick-chip i {
  background: var(--ui-text-subtle);
  border-radius: 50%;
  flex: 0 0 6px;
  height: 6px;
  width: 6px;
}

.health-quick-chip small {
  color: var(--ui-text-subtle);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.health-quick-chip.status-unchecked i {
  background: transparent;
  border: 1.5px solid var(--ui-text-subtle);
}

.health-quick-chip.status-ok i { background: var(--ui-success); }
.health-quick-chip.status-redirected i,
.health-quick-chip.status-restricted i { background: var(--ui-warning); }
.health-quick-chip.status-broken i,
.health-quick-chip.status-invalid i { background: var(--ui-danger); }
.health-quick-chip.status-timeout i { background: var(--ui-info); }

.health-quick-chip.active {
  background: var(--ui-accent-soft);
  border-color: color-mix(in srgb, var(--ui-accent) 42%, transparent);
  color: color-mix(in srgb, var(--ui-accent) 66%, var(--ui-text));
  font-weight: 600;
}

.health-quick-chip.active small {
  color: inherit;
}

.health-quick-chip.status-broken.active,
.health-quick-chip.status-invalid.active {
  background: var(--ui-danger-soft);
  border-color: color-mix(in srgb, var(--ui-danger) 40%, transparent);
  color: color-mix(in srgb, var(--ui-danger) 82%, var(--ui-text));
}

.health-quick-chip.status-redirected.active,
.health-quick-chip.status-restricted.active {
  background: var(--ui-warning-soft);
  border-color: color-mix(in srgb, var(--ui-warning) 40%, transparent);
  color: color-mix(in srgb, var(--ui-warning) 66%, var(--ui-text));
}

.health-quick-chip.status-timeout.active {
  background: var(--ui-info-soft);
  border-color: color-mix(in srgb, var(--ui-info) 40%, transparent);
  color: color-mix(in srgb, var(--ui-info) 66%, var(--ui-text));
}

.health-quick-chip.status-ok.active {
  background: var(--ui-success-soft);
  border-color: color-mix(in srgb, var(--ui-success) 40%, transparent);
  color: color-mix(in srgb, var(--ui-success) 66%, var(--ui-text));
}

.bulk-list-tools {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
  width: 100%;
}

.search-input-wrap {
  flex: 1 1 240px;
  min-width: 180px;
  position: relative;
}

.search-input-icon {
  color: var(--ui-text-subtle);
  left: 10px;
  pointer-events: none;
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
}

#bookmark-tools .admin-search-input {
  height: 34px;
  min-height: 34px;
  padding-left: 32px;
  width: 100%;
}

.health-filter-controls {
  align-items: center;
  display: flex;
  flex: 0 1 auto;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.health-switch-pill {
  align-items: center;
  background: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text-muted);
  cursor: pointer;
  display: inline-flex;
  font-size: 12.5px;
  font-weight: 500;
  gap: 7px;
  height: 34px;
  padding: 0 10px;
  transition: background-color var(--ui-dur-fast) var(--ui-ease), border-color var(--ui-dur-fast) var(--ui-ease), color var(--ui-dur-fast) var(--ui-ease);
  user-select: none;
  white-space: nowrap;
}

.health-switch-pill:hover {
  background: var(--ui-nav-hover);
  border-color: var(--ui-border-strong);
  color: var(--ui-text);
}

.health-switch-pill.is-enabled {
  background: var(--ui-accent-soft);
  border-color: color-mix(in srgb, var(--ui-accent) 32%, transparent);
  color: var(--ui-accent);
  font-weight: 600;
}

.health-switch-pill input {
  accent-color: var(--ui-accent);
  cursor: pointer;
  height: 15px;
  margin: 0;
  width: 15px;
}

.bookmark-table.health-disabled .admin-table-head,
.bookmark-table.health-disabled .admin-table-row {
  grid-template-columns: 44px 40px minmax(140px, 0.9fr) minmax(220px, 1.5fr) 136px 120px 180px;
  min-width: 880px;
}

.health-filter-select {
  height: 34px;
  min-height: 34px;
  min-width: 132px;
  padding: 0 30px 0 11px;
  width: auto;
}

.health-filter-select.is-active {
  border-color: var(--ui-accent);
  color: var(--ui-text);
  font-weight: 600;
}

.clear-filters-button {
  flex: 0 0 auto;
  height: 34px;
}

.bulk-utility-actions {
  align-items: center;
  display: flex;
  flex: 0 0 auto;
  gap: 6px;
  margin-left: auto;
}

.bulk-utility-actions .button.compact {
  height: 34px;
}

.bulk-batch-row {
  align-items: center;
  border-top: 1px solid var(--ui-border);
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  justify-content: space-between;
  min-width: 0;
  padding-top: 8px;
  width: 100%;
}

.bulk-selection-status {
  color: var(--ui-text-muted);
  font-size: 12.5px;
  font-weight: 600;
}

.bulk-selection-status.has-selection {
  color: color-mix(in srgb, var(--ui-accent) 66%, var(--ui-text));
}

.button-count {
  background: color-mix(in srgb, currentColor 12%, transparent);
  border-radius: 999px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  padding: 2px 6px;
}

.health-toggle {
  padding: 0 var(--ui-space-2);
}

.link-health-cell {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.link-health-value {
  align-items: center;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  color: var(--ui-text-muted);
  display: inline-flex;
  gap: 6px;
  line-height: 1.2;
  padding: 3px 9px;
}

.link-health-cell i {
  background: var(--ui-text-subtle);
  border-radius: 50%;
  flex: 0 0 6px;
  height: 6px;
  width: 6px;
}

.link-health-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

.link-health-cell.status-unchecked .link-health-value {
  background: var(--ui-surface-sunken);
  border-style: dashed;
  border-color: var(--ui-border-strong);
  color: var(--ui-text-muted);
}

.link-health-cell.status-unchecked i {
  background: transparent;
  border: 1.5px solid var(--ui-text-subtle);
}

.link-health-cell.status-ok .link-health-value {
  background: var(--ui-success-soft);
  border-color: color-mix(in srgb, var(--ui-success) 24%, transparent);
  color: color-mix(in srgb, var(--ui-success) 66%, var(--ui-text));
}

.link-health-cell.status-ok i { background: var(--ui-success); }

.link-health-cell.status-redirected .link-health-value,
.link-health-cell.status-restricted .link-health-value {
  background: var(--ui-warning-soft);
  border-color: color-mix(in srgb, var(--ui-warning) 26%, transparent);
  color: color-mix(in srgb, var(--ui-warning) 66%, var(--ui-text));
}

.link-health-cell.status-redirected i,
.link-health-cell.status-restricted i { background: var(--ui-warning); }

.link-health-cell.status-broken .link-health-value,
.link-health-cell.status-invalid .link-health-value {
  background: var(--ui-danger-soft);
  border-color: color-mix(in srgb, var(--ui-danger) 26%, transparent);
  color: color-mix(in srgb, var(--ui-danger) 82%, var(--ui-text));
}

.link-health-cell.status-broken i,
.link-health-cell.status-invalid i { background: var(--ui-danger); }

.link-health-cell.status-timeout .link-health-value {
  background: var(--ui-info-soft);
  border-color: color-mix(in srgb, var(--ui-info) 26%, transparent);
  color: color-mix(in srgb, var(--ui-info) 66%, var(--ui-text));
}

.link-health-cell.status-timeout i { background: var(--ui-info); }

.links-empty-state {
  align-items: center;
  display: flex;
  flex-direction: column;
  gap: 8px;
  justify-content: center;
  padding: 28px 16px;
  text-align: center;
}

.links-empty-icon {
  align-items: center;
  background: var(--ui-surface-sunken);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text-muted);
  display: inline-flex;
  height: 36px;
  justify-content: center;
  width: 36px;
}

.links-empty-copy {
  display: grid;
  gap: 4px;
  max-width: 380px;
}

.links-empty-copy strong {
  color: var(--ui-text);
  font-size: 13.5px;
  font-weight: 600;
}

.links-empty-copy p {
  color: var(--ui-text-muted);
  font-size: 12.5px;
  line-height: 1.45;
  margin: 0;
}

.add-list-row {
  align-items: center;
  background: var(--ui-surface-sunken);
  border: 0;
  border-top: 1px dashed var(--ui-border-strong);
  border-radius: 0 0 var(--ui-radius-md) var(--ui-radius-md);
  color: var(--ui-text-muted);
  cursor: pointer;
  display: flex;
  justify-content: center;
  min-height: 42px;
  transition:
    background-color var(--ui-dur-fast) var(--ui-ease),
    border-color var(--ui-dur-fast) var(--ui-ease),
    color var(--ui-dur-fast) var(--ui-ease);
  width: 100%;
}

.add-list-row:hover {
  background: color-mix(in srgb, var(--ui-accent-soft) 45%, var(--ui-surface));
  color: var(--ui-accent);
}

.inline-create-link-row {
  border-top: 1px solid var(--ui-border);
}

@media (max-width: 1280px) {
  .bulk-utility-actions {
    margin-left: 0;
  }

  .folder-editor-form {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 767px) {
  .links-empty-state {
    background: var(--ui-surface);
    border: 1px dashed var(--ui-border-strong);
    border-radius: var(--ui-radius-md);
    margin-bottom: 8px;
    padding: 22px 14px;
  }

  .add-list-row {
    border: 1px dashed var(--ui-border-strong);
    border-radius: var(--ui-radius-sm);
    margin-top: 8px;
  }

  .link-health-value {
    font-size: 11px;
    gap: 5px;
    padding: 2px 7px;
  }
}

@media (max-width: 720px) {
  .bulk-action-bar {
    gap: 8px;
    padding: 10px;
  }

  .bulk-list-tools {
    display: grid;
    gap: 8px;
    grid-template-columns: minmax(0, 1fr);
    width: 100%;
  }

  .search-input-wrap {
    min-width: 0;
    width: 100%;
  }

  .health-filter-controls {
    display: flex;
    flex-wrap: wrap;
    width: 100%;
  }

  .health-filter-select {
    flex: 1 1 140px;
    min-height: 36px;
    min-width: 0;
    width: 100%;
  }

  .clear-filters-button {
    flex: 0 1 auto;
    min-height: 36px;
  }

  .bulk-utility-actions {
    display: grid;
    gap: 8px;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    width: 100%;
  }

  .bulk-utility-actions .button {
    min-height: 36px;
    width: 100%;
  }

  .bulk-batch-row {
    align-items: stretch;
    flex-direction: column;
    gap: 8px;
  }

  .bulk-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    width: 100%;
  }

  .bulk-controls .button {
    flex: 1 1 auto;
    min-height: 36px;
  }

  .folder-summary-table {
    border: 0;
    overflow: visible;
  }

  .folder-summary-head {
    display: none;
  }

  .folder-summary-row {
    background: var(--ui-surface);
    border: 1px solid var(--ui-border);
    border-radius: var(--ui-radius-md);
    display: grid;
    align-items: center;
    grid-template-columns: 32px minmax(0, 1fr) auto;
    min-width: 0;
    padding: 8px 10px;
  }

  /* One line: icon, name with the link count beneath, actions. The NoTab is already selected in
     the pills above and the AI hint is an editing detail, so both stay in the editor. */
  .folder-summary-row > * {
    padding: 0 4px;
  }

  .folder-summary-row > :nth-child(1) {
    grid-row: 1 / span 2;
  }

  .folder-summary-row > :nth-child(3),
  .folder-summary-row > :nth-child(5),
  .folder-summary-row > :nth-child(6) {
    display: none;
  }

  .folder-summary-row > :nth-child(4) {
    color: var(--ui-text-muted);
    font-size: 12px;
    grid-column: 2;
    grid-row: 2;
  }

  .folder-summary-row > .row-actions {
    grid-column: 3;
    grid-row: 1 / span 2;
  }

  .folder-summary-name {
    padding-left: 8px;
  }

  .folder-editor-form {
    grid-template-columns: minmax(0, 1fr);
  }

  .folder-editor-description,
  .folder-editor-actions {
    grid-column: auto;
  }

  .folder-editor-actions .button {
    flex: 1 1 0;
  }
}

.management-filter-group {
  align-items: flex-start;
  border-bottom: 1px solid var(--ui-border);
  display: grid;
  gap: 12px;
  grid-template-columns: 54px minmax(0, 1fr);
  padding: 11px 0;
}

.management-filter-group + .management-filter-group {
  margin-bottom: 10px;
}

.management-filter-label {
  color: var(--ui-text-muted);
  font-size: 12px;
  font-weight: 600;
  line-height: 34px;
}

.management-filter-group .folder-pills {
  margin: 0;
  min-width: 0;
  overflow-x: auto;
  padding-bottom: 2px;
}

.management-filter-group .folder-pill {
  align-items: center;
  display: inline-flex;
  flex: 0 0 auto;
  gap: 5px;
  justify-content: center;
  line-height: 1;
}

.management-filter-group .folder-pill :deep(svg),
.create-folder-button :deep(svg) {
  flex: 0 0 auto;
}

.inline-link-input,
.inline-link-select {
  background-color: var(--ui-surface);
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-sm);
  color: var(--ui-text);
  font-family: inherit;
  font-size: 13px;
  min-height: var(--ui-icon-btn);
  min-width: 0;
  padding: 6px 9px;
  width: 100%;
}

.inline-link-select {
  font-weight: 500;
  padding: 0 28px 0 9px;
}

.inline-link-input:focus,
.inline-link-select:focus {
  border-color: var(--ui-accent);
  box-shadow: var(--ui-focus-ring);
  outline: none;
}

@media (max-width: 720px) {
  .management-filter-group {
    gap: 4px;
    grid-template-columns: 1fr;
  }

  .management-filter-label {
    line-height: 1.4;
  }

  .inline-link-input,
  .inline-link-select {
    width: 100%;
  }
}
</style>
