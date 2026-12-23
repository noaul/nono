<script setup lang="ts">
import '@/styles/public.css';
import { dashboardPath } from '@/utils/spaceAddress';
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { Activity, ArrowUpRight, Check, ChevronDown, Copy, FolderIcon, Layers3, Link2, LockKeyhole, LogIn, ServerCog, Settings, Star, Trash2, WalletCards } from '@lucide/vue';
import FolderCard from '@/components/FolderCard.vue';
import SearchBar from '@/components/SearchBar.vue';
import { apiRequest, buildSearchUrl, jsonBody } from '@/api/client';
import type { Folder, Link, Site } from '@/api/types';
import { useHomeAppearance } from '@/composables/useHomeAppearance';
import { useHomeFolders } from '@/composables/useHomeFolders';
import { useHomeOrganize } from '@/composables/useHomeOrganize';
import { useBodyScrollLock } from '@/composables/useModalBehavior';
import { useAuthStore } from '@/stores/auth';
import { useNavigationStore } from '@/stores/navigation';
import { getPortalSettings } from '@/utils/portal';
import { getNavigationEntries } from '@/utils/navigationEntries';
import { getEngine, getSearchEngineSettings, getSelectedEngineId, resolveSearchTemplate } from '@/utils/searchEngines';
import { getSiteDefaultLocale } from '@/utils/locale';
import { useI18n } from '@/composables/useI18n';

// Only the owner opens the drawer, the dialogs wait for an interaction, and the scene is decoration:
// none of them belongs in the bundle every visitor downloads before the bookmarks appear.
const AppearanceSettingsDrawer = defineAsyncComponent(() => import('@/components/AppearanceSettingsDrawer.vue'));
const BookmarkDeleteDialog = defineAsyncComponent(() => import('@/components/BookmarkDeleteDialog.vue'));
const FolderExpandModal = defineAsyncComponent(() => import('@/components/FolderExpandModal.vue'));
const FolderUnlockModal = defineAsyncComponent(() => import('@/components/FolderUnlockModal.vue'));
const ThemeScene = defineAsyncComponent(() => import('@/components/ThemeScene.vue'));

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const navigation = useNavigationStore();
const { t, setSiteDefaultLocale } = useI18n();
const query = ref('');
const verifying = ref<Folder | null>(null);
const expandedFolder = ref<Folder | null>(null);
const selectedCategoryId = ref<string>('all');
const searchBarRef = ref<InstanceType<typeof SearchBar> | null>(null);
const tabsRef = ref<HTMLElement | null>(null);
const tabIndicatorStyle = ref<Record<string, string>>({ opacity: '0' });
const tabsScrollable = ref(false);
const appearanceOpen = ref(false);
const appearanceDirty = ref(false);
const appearancePreview = ref<Site | null>(null);
const unlocking = ref(false);
const accessError = ref('');
const guestPassword = ref('');
const entered = ref(false);
const spaceMenuOpen = ref(false);
const spaceMenuRef = ref<HTMLElement | null>(null);
const spaceMenuNotice = ref('');
const cardsSettled = ref(false);

/**
 * Brings the active notab back into view after a switch. On phones the strip scrolls horizontally
 * and the selected tab is often off-screen, which left the indicator invisible. `inline: 'nearest'`
 * is a no-op when the tab is already fully visible, so desktop is untouched.
 */
function keepActiveTabVisible(nav: HTMLElement, active: HTMLElement) {
  if (nav.scrollWidth <= nav.clientWidth + 1) return;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  active.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', inline: 'nearest', block: 'nearest' });
}

function updateTabIndicator() {
  const nav = tabsRef.value;
  tabsScrollable.value = Boolean(nav && nav.scrollWidth > nav.clientWidth + 1);
  const active = nav?.querySelector<HTMLElement>('.notab-select.active');
  if (!nav || !active) {
    tabIndicatorStyle.value = { opacity: '0' };
    return;
  }
  const shell = active.parentElement?.classList.contains('notab-shell') ? active.parentElement : null;
  // Tracks the row as well as the column, so a wrapped strip highlights the right line.
  tabIndicatorStyle.value = {
    opacity: '1',
    transform: `translate(${(shell?.offsetLeft || 0) + active.offsetLeft}px, ${(shell?.offsetTop || 0) + active.offsetTop}px)`,
    width: `${active.offsetWidth}px`,
    height: `${active.offsetHeight}px`,
  };
  keepActiveTabVisible(nav, active);
}

const username = computed(() => String(route.params.username || 'admin'));
const spaceSlug = computed(() => String(route.params.spaceSlug || ''));
const payload = computed(() => navigation.payload);
const currentSpace = computed(() => payload.value?.space || null);
const availableSpaces = computed(() => payload.value?.spaces || []);
const showSpaceSwitcher = computed(() => Boolean(currentSpace.value && (canEditAppearance.value || availableSpaces.value.length > 1)));
const fixedSpacePath = computed(() => {
  if (!currentSpace.value) return route.path || '/';
  if (currentSpace.value.path) return currentSpace.value.path;
  const match = availableSpaces.value.find((item) => item.id === currentSpace.value?.id);
  if (match?.path) return match.path;
  const owner = auth.user && auth.user.id === payload.value?.site.userId
    ? auth.user.username
    : payload.value?.site.slug || username.value;
  return currentSpace.value.isDefault ? `/${encodeURIComponent(owner)}` : `/${encodeURIComponent(owner)}/${encodeURIComponent(currentSpace.value.slug)}`;
});
const {
  debouncedQuery,
  normalizedQuery,
  searchIndex,
  localMatchCount,
  categoryFolders,
  foldersWithLinks,
  renderedFolders,
  hasMoreFolders,
  categoryTabs,
  folderLoadSentinel,
  folderDepth,
  resetFolderBatch,
  renderAllFolders,
  loadMoreFolders,
} = useHomeFolders({ payload, query, selectedCategoryId, allTabLabel: () => t('nav.allTab') });
const visualSite = computed(() => appearancePreview.value || payload.value?.site || null);
const accessLocked = computed(() => Boolean(payload.value?.access?.required && !payload.value.access.unlocked));
const canEditAppearance = computed(() => auth.authenticated && auth.user?.id === payload.value?.site.userId);
const showWelcome = computed(() => payload.value?.site.splashEnabled && !canEditAppearance.value &&
  !payload.value.access?.required && !entered.value);
const {
  resolvedMode,
  activeTheme,
  sceneIntensity,
  appearance,
  sceneTuning,
  activeBackgroundImage,
  loadedBackgroundImage,
  backgroundStyle,
} = useHomeAppearance({ visualSite, savedSite: computed(() => payload.value?.site), username, spaceSlug });
const appearanceEntryHref = computed(() => {
  if (auth.authenticated && auth.user) return '/dashboard';
  return `/login?next=${encodeURIComponent(route.fullPath || '/')}`;
});
const appearanceEntryLabel = computed(() => (auth.authenticated ? t('nav.mySettings') : t('nav.adminLogin')));
const canOrganize = computed(() => canEditAppearance.value && !accessLocked.value && !normalizedQuery.value);
const {
  organizing,
  organizeArming,
  bookmarkDrag,
  folderDrag,
  notabDrag,
  dragPreview,
  anyModalOpen,
  movingBookmark,
  movingFolder,
  movingNotab,
  bookmarkMessage,
  pendingDelete,
  deletingItem,
  onNotabPointerDown,
  onNotabPointerMove,
  onNotabPointerEnd,
  onNotabClick,
  requestBookmarkDelete,
  requestFolderDelete,
  requestNotabDelete,
  confirmItemDelete,
  onBookmarkDragStart,
  onFolderDragStart,
  exitOrganizeMode,
} = useHomeOrganize({
  payload,
  canOrganize,
  selectedCategoryId,
  categoryFolders,
  otherModalOpen: () => Boolean(expandedFolder.value || verifying.value || appearanceOpen.value),
  selectCategory,
  resetFolderBatch,
  renderAllFolders,
  updateTabIndicator,
  reload: () => navigation.load(username.value, '', false, spaceSlug.value),
  t,
});
// The public page owns the site payload, so it publishes the admin-chosen default language to
// the shared locale state. A visitor's own override still wins over it.
watch(() => payload.value?.site.settings, (settings) => {
  setSiteDefaultLocale(getSiteDefaultLocale(settings));
}, { immediate: true });
const portal = computed(() => getPortalSettings(payload.value?.site.settings, import.meta.env.VITE_NODESK_URL));
const portalHref = computed(() => (portal.value.enabled ? portal.value.url : ''));
const portalTarget = computed(() => (portal.value.openInNewTab ? '_blank' : undefined));
const portalRel = computed(() => (portal.value.openInNewTab ? 'noreferrer' : undefined));
const navigationEntries = computed(() => getNavigationEntries(payload.value?.site.settings).filter((entry) => entry.enabled));
const navigationEntryIcons = {
  activity: Activity,
  link: Link2,
  star: Star,
  'wallet-cards': WalletCards,
  'server-cog': ServerCog,
};

function navigationEntryIcon(icon: string) {
  return navigationEntryIcons[icon as keyof typeof navigationEntryIcons] || Link2;
}
const searchEngineSettings = computed(() => getSearchEngineSettings(
  payload.value?.site.settings,
  payload.value?.site.searchUrlTemplate,
));
function selectCategory(id: string) {
  cardsSettled.value = true;
  selectedCategoryId.value = id;
  resetFolderBatch();
}

async function load() {
  const requested = route.fullPath;
  const result = await navigation.load(username.value, '', false, spaceSlug.value).catch(() => undefined);
  // Only replace a bookmarked address after resolving the requested space.
  if (route.fullPath !== requested || !spaceSlug.value || result?.space?.slug !== spaceSlug.value) return;
  const path = result.space.path ?? (result.space.isDefault ? '/' + encodeURIComponent(username.value) : undefined);
  if (path && path !== route.path && path.startsWith('/') && !path.startsWith('//')) {
    await router.replace({ path, query: route.query, hash: route.hash });
  }
}

async function copyCurrentSpaceLink() {
  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  try {
    await navigator.clipboard.writeText(`${origin}${fixedSpacePath.value}`);
    spaceMenuNotice.value = t('spaces.copiedLink');
    window.setTimeout(() => { spaceMenuNotice.value = ''; }, 2400);
  } catch {
    spaceMenuNotice.value = '';
  }
}

async function setCurrentSpaceDefault() {
  if (!currentSpace.value || !canEditAppearance.value) return;
  try {
    await apiRequest(`/api/admin/spaces/${currentSpace.value.id}`, {
      method: 'PATCH',
      body: jsonBody({ makeDefault: true }),
    });
    await load();
    spaceMenuNotice.value = t('spaces.updated');
    window.setTimeout(() => { spaceMenuNotice.value = ''; }, 2400);
  } catch {
    spaceMenuNotice.value = '';
  }
}

function onSpaceMenuDocumentClick(event: MouseEvent) {
  if (!spaceMenuOpen.value) return;
  if (spaceMenuRef.value && event.target instanceof Node && !spaceMenuRef.value.contains(event.target)) {
    spaceMenuOpen.value = false;
  }
}

async function submitGuestPassword() {
  if (!guestPassword.value || unlocking.value) return;
  const password = guestPassword.value;
  guestPassword.value = '';
  accessError.value = '';
  unlocking.value = true;
  try {
    const opened = await navigation.unlock(username.value, password, spaceSlug.value);
    if (!opened && accessLocked.value) accessError.value = t('account.wrongPassword');
  } catch {
    accessError.value = t('account.unlockFailed');
  } finally {
    unlocking.value = false;
  }
}

async function lockNavigation() {
  accessError.value = '';
  try {
    await navigation.lock(username.value, spaceSlug.value);
  } catch {
    accessError.value = t('account.lockFailed');
  }
}

async function submitSearch() {
  const q = query.value.trim();
  if (!q) return;
  const liveQuery = q.toLocaleLowerCase();
  const hasLocalMatch = searchIndex.value.some((entry) => entry.text.includes(liveQuery));
  if (!hasLocalMatch || payload.value?.site.localSearchFirst === false) {
    window.location.href = buildSearchUrl(q, resolveSearchTemplate(payload.value?.site.searchUrlTemplate, searchEngineSettings.value));
  }
}

const searchEngineTick = ref(0);
const externalSearchUrl = computed(() => {
  searchEngineTick.value; // re-evaluate when the picked engine changes
  const q = query.value.trim();
  if (!q) return '';
  return buildSearchUrl(q, resolveSearchTemplate(payload.value?.site.searchUrlTemplate, searchEngineSettings.value));
});
const externalSearchLabel = computed(() => {
  searchEngineTick.value;
  const engine = getEngine(getSelectedEngineId(searchEngineSettings.value), searchEngineSettings.value);
  if (!engine.template) return t('nav.externalSearch');
  return engine.labelKey ? t(engine.labelKey) : engine.label;
});

// One password opens the locking folder and every sub-folder behind it.
function onFolderVerified(links: Link[], subtree: Record<number, Link[]>) {
  for (const folder of payload.value?.folders || []) {
    const folderLinks = subtree[folder.id];
    if (!folderLinks) continue;
    folder.links = folderLinks;
    folder.locked = false;
  }
  if (verifying.value) {
    verifying.value.links = links;
    verifying.value.locked = false;
  }
  verifying.value = null;
}

function onAppearanceSaved(site: Site, hasPendingEdits = false) {
  if (!navigation.payload) return;
  navigation.updateSite(username.value, { ...navigation.payload.site, ...site });
  if (!hasPendingEdits) appearancePreview.value = null;
}

function onAppearancePreview(site: Site) {
  appearancePreview.value = site;
}

function closeAppearance() {
  appearanceOpen.value = false;
  appearanceDirty.value = false;
  appearancePreview.value = null;
}

function confirmAppearanceNavigation() {
  if (!appearanceOpen.value || !appearanceDirty.value) return true;
  if (!window.confirm(t('appearance.editor.closeConfirm'))) return false;
  closeAppearance();
  return true;
}

function guardAppearanceLink(event: MouseEvent) {
  const link = (event.target as Element).closest('a[href]');
  if (!link || link.getAttribute('target') === '_blank' || link.hasAttribute('download')
    || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  if (!confirmAppearanceNavigation()) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function guardAppearanceUnload(event: BeforeUnloadEvent) {
  if (!appearanceOpen.value || !appearanceDirty.value) return;
  event.preventDefault();
  event.returnValue = '';
}

onBeforeRouteLeave(confirmAppearanceNavigation);

async function focusAppearanceArea(area: 'title' | 'search' | 'folders') {
  await nextTick();
  const selector = { title: '.nav-header', search: '.search-bar', folders: '.large-folder' }[area];
  const target = document.querySelector(selector);
  if (!target) return;
  const inset = area === 'folders' ? (document.querySelector('.folder-tabs')?.getBoundingClientRect().height || 0) + 24 : 16;
  window.scrollTo({ top: window.scrollY + target.getBoundingClientRect().top - inset, behavior: 'instant' });
}

watch(appearanceOpen, async (open) => {
  if (open) await focusAppearanceArea('folders');
});

// Appearance editing keeps the homepage scrollable; blocking modals still lock it. FolderExpandModal
// takes the same counted lock itself through useModalBehavior.
useBodyScrollLock(() => Boolean(verifying.value || pendingDelete.value));

function onGlobalKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && organizing.value && !anyModalOpen.value) {
    exitOrganizeMode();
    return;
  }
  if (event.key === '/' && !anyModalOpen.value && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const el = event.target;
    if (el instanceof HTMLElement && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable)) return;
    event.preventDefault();
    searchBarRef.value?.focus();
  }
}

onMounted(() => {
  window.addEventListener('beforeunload', guardAppearanceUnload);
  document.addEventListener('click', onSpaceMenuDocumentClick);
  load();
  window.addEventListener('keydown', onGlobalKeydown);
  window.addEventListener('resize', updateTabIndicator);
});
watch([username, spaceSlug], () => {
  entered.value = false;
  guestPassword.value = '';
  accessError.value = '';
  query.value = '';
  debouncedQuery.value = '';
  selectedCategoryId.value = 'all';
  expandedFolder.value = null;
  verifying.value = null;
  appearanceOpen.value = false;
  appearanceDirty.value = false;
  appearancePreview.value = null;
  spaceMenuOpen.value = false;
  exitOrganizeMode();
  void load();
});
watch(() => auth.user?.id, (nextId, prevId) => {
  if (nextId !== prevId) void load();
});
watch(accessLocked, async (locked) => {
  guestPassword.value = '';
  if (!locked) return;
  query.value = '';
  debouncedQuery.value = '';
  expandedFolder.value = null;
  verifying.value = null;
  selectedCategoryId.value = 'all';
  await nextTick();
  searchBarRef.value?.focus();
}, { immediate: true });
watch(canEditAppearance, (allowed) => {
  if (!allowed) {
    appearanceOpen.value = false;
    pendingDelete.value = null;
    exitOrganizeMode();
  }
});
watch(normalizedQuery, () => {
  cardsSettled.value = true;
  if (normalizedQuery.value) exitOrganizeMode();
});
watch(
  () => [selectedCategoryId.value, categoryTabs.value.map((tab) => tab.id).join(',')],
  async () => {
    await nextTick();
    updateTabIndicator();
  },
  { immediate: false },
);
onUnmounted(() => {
  window.removeEventListener('beforeunload', guardAppearanceUnload);
  document.removeEventListener('click', onSpaceMenuDocumentClick);
  window.removeEventListener('keydown', onGlobalKeydown);
  window.removeEventListener('resize', updateTabIndicator);
});
</script>

<template>
  <main
    v-if="payload"
    class="nav-page public-glass-page"
    @click.capture="guardAppearanceLink"
    :class="{ 'appearance-editing': appearanceOpen, 'nav-bg-visible': activeBackgroundImage, 'nav-bg-loaded': loadedBackgroundImage && activeBackgroundImage, 'navigation-locked': accessLocked || showWelcome }"
    :style="backgroundStyle"
    :data-color-mode="resolvedMode"
    :data-theme-tone="activeTheme?.tone"
  >
    <ThemeScene
      v-if="sceneIntensity > 0 && appearance.sceneEnabled"
      :theme="activeTheme"
      :intensity="sceneIntensity"
      :mode="resolvedMode"
      :tuning="sceneTuning"
    />
    <div class="public-top-bar">
      <div v-if="showSpaceSwitcher && currentSpace" ref="spaceMenuRef" class="public-space-corner" data-testid="public-space-switcher">
        <button
          class="portal-corner-link public-space-trigger"
          data-testid="public-space-trigger"
          type="button"
          aria-haspopup="menu"
          :aria-expanded="spaceMenuOpen"
          @click="spaceMenuOpen = !spaceMenuOpen"
        >
          <Layers3 :size="16" />
          <span>{{ currentSpace.name }}</span>
          <ChevronDown :size="14" />
        </button>
        <div v-if="spaceMenuOpen" class="public-space-menu" data-testid="public-space-menu" role="menu">
          <RouterLink
            v-for="item in availableSpaces"
            :key="item.id"
            class="public-space-option"
            :class="{ 'is-active': item.id === currentSpace.id }"
            :data-testid="`public-space-option-${item.slug}`"
            :to="item.path"
            role="menuitem"
            @click="spaceMenuOpen = false"
          >
            <span>{{ item.name }}</span>
            <small>{{ item.path }}</small>
            <Check v-if="item.id === currentSpace.id" :size="14" />
          </RouterLink>
          <div class="public-space-menu-actions">
            <button class="public-space-action" data-testid="public-space-copy-link" type="button" @click="void copyCurrentSpaceLink()">
              <Copy :size="14" /> {{ t('spaces.copyLink') }}
            </button>
            <button
              v-if="canEditAppearance"
              class="public-space-action"
              data-testid="public-space-make-default"
              type="button"
              @click="void setCurrentSpaceDefault()"
            >
              <Star :size="14" /> {{ t('spaces.makeDefault') }}
            </button>
            <a v-if="canEditAppearance" class="public-space-action" data-testid="public-space-content" :href="dashboardPath('/dashboard/links', currentSpace.id)">
              <FolderIcon :size="14" /> {{ t('admin.navContentManagement') }}
            </a>
            <a v-if="canEditAppearance" class="public-space-action" data-testid="public-space-manage" :href="dashboardPath('/dashboard/spaces', currentSpace?.id)">
              <Settings :size="14" /> {{ t('spaces.manageSpaces') }}
            </a>
          </div>
          <p v-if="spaceMenuNotice" class="public-space-notice" role="status">{{ spaceMenuNotice }}</p>
        </div>
      </div>

      <div class="public-corner-actions">
        <button v-if="payload.access?.required && !accessLocked && !canEditAppearance" class="portal-corner-link"
          type="button" data-testid="lock-navigation" :aria-label="t('account.lock')" @click="lockNavigation">
          <LockKeyhole :size="17" /><span>{{ t('account.lock') }}</span>
        </button>
        <button
          v-if="canEditAppearance"
          class="portal-corner-link"
          data-testid="portal-corner-link"
          type="button"
          :aria-label="t('appearance.openLabel')"
          :aria-expanded="appearanceOpen"
          @click="appearanceOpen = true"
        >
          <Settings :size="17" />
          <span>{{ t('appearance.entry') }}</span>
        </button>
        <a
          v-else
          class="portal-corner-link"
          data-testid="portal-corner-link"
          :href="appearanceEntryHref"
          :aria-label="appearanceEntryLabel"
        >
          <LogIn :size="17" />
          <span>{{ appearanceEntryLabel }}</span>
        </a>
      </div>
    </div>

    <div class="nav-content">
      <header class="nav-header">
        <component
          :is="portalHref ? 'a' : 'div'"
          class="header-vibe"
          :class="{ 'header-vibe-link': portalHref }"
          :href="portalHref || undefined"
          :target="portalTarget"
          :rel="portalRel"
          data-testid="portal-center-link"
        >
          <span v-if="portal.imageUrl" class="portal-center-image">
            <img :src="portal.imageUrl" :alt="portal.label" />
            <ArrowUpRight class="portal-center-arrow" :size="17" />
          </span>
          <h1>{{ payload?.site.name || 'NoNo' }}</h1>
          <p>{{ payload?.site.description || t('nav.tagline') }}</p>
        </component>
      </header>

      <button v-if="showWelcome" class="portal-corner-link enter-space" type="button" data-testid="enter-space" @click="entered = true">
        {{ t('account.enter') }} <ArrowUpRight :size="16" />
      </button>
      <SearchBar v-else-if="accessLocked" ref="searchBarRef" v-model="guestPassword" mode="password" :search-engines="searchEngineSettings"
        :busy="unlocking" @submit="submitGuestPassword" />
      <SearchBar
        v-else
        ref="searchBarRef"
        v-model="query"
        :search-engines="searchEngineSettings"
        :busy="unlocking"
        @submit="submitSearch"
        @engine-change="searchEngineTick++"
      />

      <p v-if="accessError" role="alert" class="access-error">{{ accessError }}</p>
      <Transition name="navigation-reveal">
        <section v-if="payload && !showWelcome && payload.access?.unlocked !== false" class="navigation-reveal-content" :class="{ 'is-organizing': organizing }">
          <p v-if="query.trim()" class="search-result-summary">
            {{ t('nav.localHits', { count: localMatchCount }) }}
          </p>

          <div v-if="organizing" class="organize-toolbar" role="status">
            <span>{{ t('nav.organizing') }}</span>
            <div>
              <a class="organize-icon-button" :href="dashboardPath('/dashboard/trash', currentSpace?.id)" :title="t('nav.openTrash')" :aria-label="t('nav.openTrash')"><Trash2 :size="16" /></a>
              <button class="organize-done-button" type="button" data-testid="finish-organizing" @click="exitOrganizeMode"><Check :size="16" />{{ t('nav.done') }}</button>
            </div>
          </div>

          <nav ref="tabsRef" data-scene-collider-id="folder-tabs" class="folder-tabs" :class="{ 'tabs-scrollable': tabsScrollable, 'is-organizing': organizing }" aria-label="NoTab">
            <span class="tab-indicator" aria-hidden="true" :style="tabIndicatorStyle"></span>
            <span
              v-for="tab in categoryTabs"
              :key="tab.id"
              class="notab-shell"
              :class="{
                'is-organizing': organizing && tab.id !== 'all',
                'is-dragging-source': notabDrag?.folder.id === Number(tab.id),
                'drop-before': notabDrag?.targetNotabId === Number(tab.id) && notabDrag.targetSide === 'before',
                'drop-after': notabDrag?.targetNotabId === Number(tab.id) && notabDrag.targetSide === 'after',
              }"
              :data-notab-id="tab.id === 'all' ? undefined : tab.id"
            >
              <button
                type="button"
                class="notab-select"
                :class="{ active: tab.id === selectedCategoryId, 'is-organize-arming': tab.id === 'all' && organizeArming }"
                :aria-pressed="tab.id === selectedCategoryId"
                :data-testid="`category-tab-${tab.id}`"
                @pointerdown="onNotabPointerDown(tab.id, $event)"
                @pointermove="onNotabPointerMove"
                @pointerup="onNotabPointerEnd"
                @pointercancel="onNotabPointerEnd"
                @click="onNotabClick(tab.id, $event)"
                @contextmenu="(organizing || (tab.id === 'all' && canOrganize)) && $event.preventDefault()"
              >{{ tab.name }}</button>
              <button
                v-if="organizing && tab.id !== 'all'"
                class="notab-delete-button"
                type="button"
                :title="t('nav.deleteNotab')"
                :data-testid="`delete-notab-${tab.id}`"
                @pointerdown.stop
                @click.stop="requestNotabDelete(Number(tab.id))"
              ><Trash2 :size="11" /></button>
            </span>
            <span v-if="navigationEntries.length" class="tab-service-separator" aria-hidden="true"></span>
            <a
              v-for="entry in navigationEntries"
              :key="entry.id"
              class="tab-service-link"
              :href="entry.url"
              :target="entry.openInNewTab ? '_blank' : undefined"
              :rel="entry.openInNewTab ? 'noreferrer' : undefined"
              :data-testid="`navigation-entry-${entry.id}`"
            >
              <component :is="navigationEntryIcon(entry.icon)" :size="15" />
              <span>{{ entry.label }}</span>
            </a>
          </nav>

          <div class="adaptive-folder-grid" :class="{ 'cards-settled': cardsSettled }">
            <FolderCard
              :username="username"
              :space-slug="spaceSlug"
              v-for="(folder, index) in renderedFolders"
              :key="folder.id"
              :data-testid="`public-folder-card-${folder.id}`"
              :style="{ '--enter-delay': `${(index % 24) * 28}ms` }"
              :folder="folder"
              :depth="folderDepth(folder)"
              :highlight="normalizedQuery"
              :editable="canEditAppearance && !normalizedQuery && !accessLocked && !anyModalOpen && !movingBookmark && !movingFolder && !movingNotab"
              :organizing="organizing"
              :folder-draggable="Boolean(folder.parentId)"
              :dragging-link-id="bookmarkDrag?.link.id"
              :dragging-folder-id="folderDrag?.folder.id"
              :drop-active="bookmarkDrag?.targetFolderId === folder.id"
              :drop-link-id="bookmarkDrag?.targetFolderId === folder.id ? bookmarkDrag.targetLinkId : null"
              :drop-side="bookmarkDrag?.targetFolderId === folder.id ? bookmarkDrag.targetSide : ''"
              :folder-drop-side="folderDrag?.targetFolderId === folder.id ? folderDrag.targetSide : ''"
              @verify="verifying = $event"
              @expand="expandedFolder = $event"
              @bookmark-delete-request="requestBookmarkDelete"
              @bookmark-drag-start="onBookmarkDragStart"
              @folder-delete-request="requestFolderDelete"
              @folder-drag-start="onFolderDragStart"
            />
          </div>
          <button v-if="hasMoreFolders" ref="folderLoadSentinel" class="folder-load-more" type="button" @click="loadMoreFolders">
            {{ t('nav.loadMoreFolders') }}
          </button>
          <div v-if="!query.trim() && !foldersWithLinks.length && canEditAppearance" class="public-empty-state" data-testid="public-space-empty">
            <p><strong>{{ t('spaces.emptySpaceTitle') }}</strong></p>
            <p>{{ t('spaces.emptySpaceHint') }}</p>
            <div class="public-empty-actions">
              <a class="button" :href="dashboardPath('/dashboard/links', currentSpace?.id)">{{ t('spaces.openLinks') }}</a>
              <a class="button secondary" :href="dashboardPath('/dashboard/import', currentSpace?.id)">{{ t('spaces.openImport') }}</a>
            </div>
          </div>
          <div v-if="!query.trim() && !foldersWithLinks.length && !canEditAppearance" class="public-empty-state">
            {{ t('account.noVisibleBookmarks') }}
          </div>
          <div v-if="query.trim() && !foldersWithLinks.length" class="public-empty-state">
            <p>{{ t('nav.noLocalHits') }}</p>
            <a v-if="externalSearchUrl" class="button external-search-cta" :href="externalSearchUrl">
              {{ t('nav.searchWith', { engine: externalSearchLabel, query: query.trim() }) }}
            </a>
          </div>
        </section>
      </Transition>
    </div>

    <FolderExpandModal v-if="expandedFolder" :folder="expandedFolder" :highlight="debouncedQuery" @close="expandedFolder = null" />

    <FolderUnlockModal v-if="verifying" :folder="verifying" :username="username" :space-slug="spaceSlug" @close="verifying = null" @verified="onFolderVerified" />

    <BookmarkDeleteDialog
      v-if="pendingDelete"
      :link="pendingDelete.link"
      :label="pendingDelete.label"
      :kind="pendingDelete.kind"
      :busy="deletingItem"
      @cancel="pendingDelete = null"
      @confirm="confirmItemDelete"
    />

    <div
      v-if="dragPreview"
      class="bookmark-drag-preview"
      :style="{ transform: `translate3d(${dragPreview.x + 16}px, ${dragPreview.y + 16}px, 0)` }"
      aria-hidden="true"
    >
      <Link2 v-if="dragPreview.kind === 'bookmark'" :size="16" />
      <FolderIcon v-else-if="dragPreview.kind === 'folder'" :size="16" />
      <Layers3 v-else :size="16" />
      <span>{{ dragPreview.label }}</span>
    </div>

    <Transition name="bookmark-message">
      <p v-if="bookmarkMessage" class="bookmark-message" :class="bookmarkMessage.kind" role="status" aria-live="polite">
        {{ bookmarkMessage.text }}
      </p>
    </Transition>

    <AppearanceSettingsDrawer
      v-if="payload?.site && canEditAppearance"
      :open="appearanceOpen"
      :site="payload.site"
      :space-id="currentSpace?.id"
      @close="closeAppearance"
      @preview="onAppearancePreview"
      @focus="focusAppearanceArea"
      @dirty="appearanceDirty = $event"
      @saved="onAppearanceSaved"
    />
  </main>

  <main
    v-else-if="navigation.error"
    class="nav-page public-glass-page navigation-load-error-page"
    :data-color-mode="resolvedMode"
  >
    <div class="public-load-error" role="alert">
      <p>{{ navigation.error }}</p>
      <button class="button" type="button" @click="load">{{ t('nav.reload') }}</button>
    </div>
  </main>
</template>

<style scoped src="./NavigationPage.css"></style>
