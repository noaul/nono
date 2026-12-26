<script setup lang="ts">
import '@/styles/admin.css';
import SpaceSwitcher from './SpaceSwitcher.vue';
import { spacePath } from '@/utils/spaceAddress';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  ArrowUpDown,
  Bell,
  Boxes,
  Compass,
  Globe,
  Home,
  KeyRound,
  Layers,
  Link2,
  LogOut,
  Menu,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Puzzle,
  Search,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  User,
  X,
} from '@lucide/vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { useSpacesStore } from '@/stores/spaces';
import AdminAppearanceControl from '@/components/admin/AdminAppearanceControl.vue';
import AdminStateBanner from '@/components/admin/AdminStateBanner.vue';
import ConfirmDialog from '@/components/admin/ConfirmDialog.vue';
import ToastHost from '@/components/admin/ToastHost.vue';
import NotificationBell from '@/components/admin/NotificationBell.vue';
import ColorModeControl from '@/components/ColorModeControl.vue';
import LanguageControl from '@/components/LanguageControl.vue';
import { useModalBehavior } from '@/composables/useModalBehavior';
import type { Component } from 'vue';
import { useI18n } from '@/composables/useI18n';
import { useConfirm } from '@/composables/useConfirm';
import { notifyError } from '@/composables/useToasts';
import {
  ADMIN_SIDER_DEFAULT_WIDTH,
  ADMIN_SIDER_MAX_WIDTH,
  ADMIN_SIDER_MIN_WIDTH,
  clampSiderWidth,
  useAdminAppearance,
} from '@/utils/adminAppearance';
import type { MessageKey } from '@/locales';

const props = withDefaults(defineProps<{ title?: string }>(), {
  title: '',
});

const auth = useAuthStore();
const spaces = useSpacesStore();
const router = useRouter();
const route = useRoute();
const userMenuOpen = ref(false);
const { t } = useI18n();
const { prefs, update } = useAdminAppearance();

const mobileNavOpen = ref(false);
const resizingSider = ref(false);
const userMenuRef = ref<HTMLElement | null>(null);
const mobileNavRef = ref<HTMLElement | null>(null);
const mobileNavCloseRef = ref<HTMLButtonElement | null>(null);

type NavItem = {
  to: string;
  labelKey: MessageKey;
  railLabelKey?: MessageKey;
  titleKey: MessageKey;
  icon: Component;
  matches?: string[];
  isDefaultHash?: boolean;
  hashAliases?: string[];
  children?: NavItem[];
  sectionLabelKey?: MessageKey;
};
type NavSection = { labelKey: MessageKey; items: NavItem[] };

const railPrimaryItems: NavItem[] = [
  { to: '/dashboard', labelKey: 'admin.navDashboard', titleKey: 'admin.titleDashboard', icon: Home },
  {
    to: '/dashboard/links',
    labelKey: 'admin.navContentManagement',
    railLabelKey: 'admin.railContent',
    titleKey: 'admin.titleLinks',
    icon: Layers,
    matches: ['/dashboard/notabs', '/dashboard/folders', '/dashboard/links', '/dashboard/import', '/dashboard/trash'],
    children: [
      { to: '/dashboard/notabs', labelKey: 'admin.navNotabs', titleKey: 'admin.titleNotabs', icon: Layers },
      { to: '/dashboard/links', labelKey: 'admin.navLinks', titleKey: 'admin.titleLinks', icon: Link2, matches: ['/dashboard/links', '/dashboard/folders'] },
      { to: '/dashboard/import', labelKey: 'admin.navImport', titleKey: 'admin.titleImport', icon: ArrowUpDown },
      { to: '/dashboard/trash', labelKey: 'admin.navTrash', titleKey: 'admin.titleTrash', icon: Trash2 },
    ],
  },
  {
    to: '/dashboard/site',
    labelKey: 'admin.sectionSiteSpaces',
    railLabelKey: 'admin.navSite',
    titleKey: 'admin.titleSite',
    icon: Globe,
    matches: ['/dashboard/site', '/dashboard/spaces'],
    children: [
      { to: '/dashboard/spaces', labelKey: 'admin.navSpaces', titleKey: 'admin.titleSpaces', icon: Boxes },
      { to: '/dashboard/site#basics', labelKey: 'site.basics', titleKey: 'site.basics', icon: SlidersHorizontal, isDefaultHash: true },
      { to: '/dashboard/site#appearance', labelKey: 'appearance.entry', titleKey: 'appearance.entry', icon: Palette },
      { to: '/dashboard/site#search', labelKey: 'site.searchEngines', titleKey: 'site.searchEngines', icon: Search },
      { to: '/dashboard/site#portal', labelKey: 'site.portal', titleKey: 'site.portal', icon: Link2 },
    ],
  },
  { to: '/dashboard/notifications', labelKey: 'admin.navNotifications', railLabelKey: 'admin.railNotifications', titleKey: 'admin.titleNotifications', icon: Bell },
  {
    to: '/dashboard/account',
    labelKey: 'admin.navAccount',
    titleKey: 'admin.titleAccount',
    icon: User,
    matches: ['/dashboard/account'],
    children: [
      { to: '/dashboard/account#security', labelKey: 'account.groupSecurity', titleKey: 'account.groupSecurity', icon: ShieldCheck, isDefaultHash: true },
      { to: '/dashboard/account#splash', labelKey: 'account.splash', titleKey: 'account.splash', icon: KeyRound },
      { to: '/dashboard/account#mcp', labelKey: 'account.mcp', titleKey: 'account.mcp', icon: Plug, hashAliases: ['access'] },
      { to: '/dashboard/account#extension', labelKey: 'account.extension', titleKey: 'account.extension', icon: Puzzle, hashAliases: ['api-tokens', 'llm'] },
    ],
  },
];

function isNavItemActive(item: NavItem) {
  const currentPath = route?.path || '';
  const currentHash = (route?.hash || '').replace(/^#/, '');
  const hashIndex = item.to.indexOf('#');
  if (hashIndex !== -1) {
    const itemPath = item.to.slice(0, hashIndex);
    const itemHash = item.to.slice(hashIndex + 1);
    if (currentPath !== itemPath) return false;
    if (currentHash === itemHash) return true;
    if (item.hashAliases?.includes(currentHash)) return true;
    return Boolean(item.isDefaultHash && !currentHash);
  }
  return currentPath === item.to || Boolean(item.matches?.includes(currentPath));
}

const activeRailItem = computed(() => {
  const path = route?.path;
  return (path && railPrimaryItems.find((item) => item.to === path || item.matches?.includes(path)))
    || railPrimaryItems[0];
});
const activeSubnavItems = computed(() => activeRailItem.value?.children || []);
const hasSubnav = computed(() => activeSubnavItems.value.length > 1);
const visibleNavSections = computed<NavSection[]>(() => (
  hasSubnav.value && activeRailItem.value
    ? [{ labelKey: activeRailItem.value.labelKey, items: activeSubnavItems.value }]
    : []
));
const mobileNavSections = computed<NavSection[]>(() => {
  const directItems: NavItem[] = [];
  const groupedSections: NavSection[] = [];
  for (const item of railPrimaryItems) {
    if (item.children && item.children.length > 1) {
      groupedSections.push({ labelKey: item.labelKey, items: item.children });
    } else {
      directItems.push(item);
    }
  }
  const sections: NavSection[] = [];
  if (directItems.length) sections.push({ labelKey: 'admin.switchToPersonal', items: directItems });
  sections.push(...groupedSections);
  return sections;
});
const flatNavItems = computed(() => visibleNavSections.value.flatMap((section) => section.items.map((item) => ({ ...item, sectionLabelKey: section.labelKey }))));
const routeTitleKey = computed(() => (route?.meta?.titleKey as MessageKey | undefined) || 'admin.titleDashboard');
const activeNavItem = computed(() => flatNavItems.value.find((item) => isNavItemActive(item)) || activeRailItem.value);
const pageTitle = computed(() => {
  if (props.title) return props.title;
  const matchedSub = flatNavItems.value.find((item) => isNavItemActive(item));
  if (matchedSub) return t(matchedSub.titleKey);
  return t(routeTitleKey.value);
});
const operatorName = computed(() => auth.user?.displayName || auth.user?.username || 'NoNo');
const operatorRole = computed(() => {
  if (auth.isOwner) return t('admin.roleOwner');
  if (auth.isAdmin) return t('admin.roleAdmin');
  if (auth.user?.membership === 'vip') return t('admin.roleVip');
  return t('admin.roleMember');
});
const operatorInitial = computed(() => operatorName.value.trim().charAt(0).toUpperCase() || 'N');
const homeLink = computed(() => {
  if (!auth.user?.username) return '/';
  return spacePath(auth.user.username, spaces.activeSpace);
});
const stageKey = computed(() => (
  route?.meta?.spaceScoped ? `space-${auth.user?.id ?? 0}-${spaces.switchEpoch}` : `account-${auth.user?.id ?? 0}`
));

function toggleSider() {
  update({ siderCollapsed: !prefs.siderCollapsed });
}

function resetSiderWidth() {
  update({ siderWidth: ADMIN_SIDER_DEFAULT_WIDTH });
}

let dragStartX = 0;
let dragStartWidth = ADMIN_SIDER_DEFAULT_WIDTH;

function onResizePointerMove(event: PointerEvent) {
  if (!resizingSider.value) return;
  const nextWidth = clampSiderWidth(dragStartWidth + (event.clientX - dragStartX));
  if (nextWidth !== prefs.siderWidth) update({ siderWidth: nextWidth });
}

function stopResizeSider() {
  if (!resizingSider.value) return;
  resizingSider.value = false;
  window.removeEventListener('pointermove', onResizePointerMove);
  window.removeEventListener('pointerup', stopResizeSider);
  window.removeEventListener('pointercancel', stopResizeSider);
}

function startResizeSider(event: PointerEvent) {
  if (event.button !== 0 || prefs.siderCollapsed) return;
  event.preventDefault();
  dragStartX = event.clientX;
  dragStartWidth = prefs.siderWidth;
  resizingSider.value = true;
  window.addEventListener('pointermove', onResizePointerMove);
  window.addEventListener('pointerup', stopResizeSider);
  window.addEventListener('pointercancel', stopResizeSider);
}

function onResizeHandleKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowLeft') {
    event.preventDefault();
    update({ siderWidth: clampSiderWidth(prefs.siderWidth - 16) });
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    update({ siderWidth: clampSiderWidth(prefs.siderWidth + 16) });
  } else if (event.key === 'Home') {
    event.preventDefault();
    update({ siderWidth: ADMIN_SIDER_MIN_WIDTH });
  } else if (event.key === 'End') {
    event.preventDefault();
    update({ siderWidth: ADMIN_SIDER_MAX_WIDTH });
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    resetSiderWidth();
  }
}

useModalBehavior({
  open: mobileNavOpen,
  container: mobileNavRef,
  close: () => { mobileNavOpen.value = false; },
  initialFocus: () => mobileNavCloseRef.value,
});

const requestedSpace = computed(() => route?.query?.spaceId);
async function reloadSpaces(force = true) {
  if (!auth.user) return;
  const raw = requestedSpace.value;
  const target = raw === undefined ? undefined
    : typeof raw === 'string' && /^[1-9]\d*$/.test(raw) ? Number(raw) : -1;
  try {
    await spaces.load(auth.user.id, force || raw !== undefined, target);
  } catch {
    // Keep the explicit destination on failure so Retry cannot switch to the default.
    return;
  }
  if (raw !== undefined && requestedSpace.value === raw && spaces.loaded) {
    const { spaceId: _spaceId, ...query } = route.query;
    await router.replace({ query, hash: route.hash });
  }
}

watch(requestedSpace, (id) => {
  if (id !== undefined) void reloadSpaces();
});

function onDocumentClick(event: MouseEvent) {
  if (!userMenuOpen.value) return;
  if (userMenuRef.value && event.target instanceof Node && !userMenuRef.value.contains(event.target)) {
    userMenuOpen.value = false;
  }
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') userMenuOpen.value = false;
}

function closeMobileNavigationAtDesktop() {
  if (window.innerWidth >= 768) mobileNavOpen.value = false;
}

function prefetchDashboardPages() {
  for (const record of router?.getRoutes?.() ?? []) {
    const load = record.components?.default;
    if (record.path.startsWith('/dashboard/') && typeof load === 'function') {
      void (load as () => Promise<unknown>)().catch(() => undefined);
    }
  }
}

onMounted(() => {
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('keydown', onDocumentKeydown);
  window.addEventListener('resize', closeMobileNavigationAtDesktop);
  if (auth.authenticated) void reloadSpaces(false);
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(prefetchDashboardPages, { timeout: 3000 });
  else window.setTimeout(prefetchDashboardPages, 2000);
});

watch(() => auth.user?.id, (nextId, prevId) => {
  if (nextId === prevId) return;
  spaces.reset();
  if (nextId) void reloadSpaces();
});

onBeforeUnmount(() => {
  stopResizeSider();
  document.removeEventListener('click', onDocumentClick);
  document.removeEventListener('keydown', onDocumentKeydown);
  window.removeEventListener('resize', closeMobileNavigationAtDesktop);
});

watch(() => route?.path, () => {
  mobileNavOpen.value = false;
  userMenuOpen.value = false;
});

async function logout() {
  userMenuOpen.value = false;
  try {
    const signedOut = await auth.logout(() => useConfirm().confirm({
      title: t('admin.localSignOut'),
      message: t('admin.localSignOutHint'),
      confirmText: t('admin.localSignOut'),
    }));
    if (signedOut !== false) await router.push('/login');
  } catch (error) {
    notifyError(error instanceof Error ? error.message : t('admin.signOutFailed'));
  }
}
</script>

<template>
  <div
    class="admin-shell"
    data-testid="dashboard-shell"
    :data-has-subnav="String(hasSubnav)"
    :data-sider-collapsed="String(prefs.siderCollapsed)"
    :data-resizing="resizingSider ? 'true' : undefined"
  >
    <aside
      class="workbench-rail"
      data-testid="dashboard-rail"
      :aria-hidden="mobileNavOpen ? 'true' : undefined"
    >
      <RouterLink
        class="rail-brand"
        to="/"
        :title="t('admin.viewHome')"
        :aria-label="t('admin.viewHome')"
      >
        <span class="rail-logo">
          <img class="rail-logo-img" src="/nono-home-icon.svg" alt="NoNo" />
        </span>
      </RouterLink>

      <nav class="rail-scroll" :aria-label="t('admin.nav')">
        <RouterLink
          v-for="item in railPrimaryItems"
          :key="item.to"
          class="rail-item"
          :class="{ 'is-active': route?.path === item.to || item.matches?.includes(route?.path || '') }"
          :to="item.to"
          :title="t(item.labelKey)"
        >
          <component :is="item.icon" :size="18" />
          <span class="rail-item-label">{{ t(item.railLabelKey || item.labelKey) }}</span>
        </RouterLink>
      </nav>

      <div class="rail-footer">
        <button
          v-if="hasSubnav"
          class="rail-collapse-btn"
          type="button"
          data-testid="toggle-sidebar"
          :title="prefs.siderCollapsed ? t('admin.expandSidebar') : t('admin.collapseSidebar')"
          :aria-label="prefs.siderCollapsed ? t('admin.expandSidebar') : t('admin.collapseSidebar')"
          :aria-expanded="!prefs.siderCollapsed"
          @click="toggleSider"
        >
          <PanelLeftOpen v-if="prefs.siderCollapsed" :size="17" />
          <PanelLeftClose v-else :size="17" />
        </button>

        <RouterLink
          class="rail-item rail-item-utility"
          :to="homeLink"
          :title="t('admin.viewHome')"
        >
          <Compass :size="17" />
          <span class="rail-item-label">{{ t('admin.railHome') }}</span>
        </RouterLink>

        <RouterLink
          v-if="auth.canAccessPlatform"
          class="rail-item rail-item-switch"
          data-testid="switch-to-platform"
          to="/admin"
          :title="t('admin.switchToPlatform')"
        >
          <Shield :size="17" />
          <span class="rail-item-label">{{ t('admin.railPlatform') }}</span>
        </RouterLink>
      </div>
    </aside>

    <aside
      ref="mobileNavRef"
      class="workbench-sidebar"
      data-testid="dashboard-sidebar"
      :class="{ 'is-mobile-open': mobileNavOpen }"
      :role="mobileNavOpen ? 'dialog' : undefined"
      :aria-modal="mobileNavOpen ? 'true' : undefined"
      :aria-label="mobileNavOpen ? t('admin.nav') : undefined"
      :tabindex="mobileNavOpen ? -1 : undefined"
    >
      <div class="sidebar-inner">
        <div class="sidebar-header">
          <RouterLink class="sidebar-brand" to="/">
            <div class="brand-logo">
              <img class="brand-logo-img" src="/nono-home-icon.svg" alt="NoNo" />
            </div>
            <span class="brand-name">NoNo</span>
            <span class="brand-badge">{{ t('admin.switchToPersonal') }}</span>
          </RouterLink>
          <div v-if="hasSubnav && activeRailItem" class="sidebar-module-head">
            <span class="sidebar-module-title">{{ t(activeRailItem.labelKey) }}</span>
          </div>
          <button ref="mobileNavCloseRef" class="sidebar-mobile-close" type="button" :aria-label="t('admin.closeNav')" @click="mobileNavOpen = false">
            <X :size="18" />
          </button>
        </div>

        <nav class="admin-nav workbench-nav" :aria-label="t('admin.nav')">
          <section
            v-for="section in (mobileNavOpen ? mobileNavSections : visibleNavSections)"
            :key="section.labelKey"
            class="nav-section"
          >
            <p v-if="mobileNavOpen">{{ t(section.labelKey) }}</p>
            <RouterLink
              v-for="item in section.items"
              :key="item.to"
              class="nav-button nav-button-plain"
              :class="{ 'router-link-active': isNavItemActive(item) }"
              :to="item.to"
              active-class="nav-route-match"
              exact-active-class="nav-route-match"
              @click="mobileNavOpen = false"
            >
              <span class="nav-icon"><component :is="item.icon" :size="17" /></span>
              <span class="nav-label">{{ t(item.labelKey) }}</span>
            </RouterLink>
          </section>
        </nav>

        <RouterLink
          v-if="mobileNavOpen && auth.canAccessPlatform"
          class="console-switch-link"
          to="/admin"
        >
          <Shield :size="15" />
          <span>{{ t('admin.switchToPlatform') }}</span>
        </RouterLink>

        <section class="operator-card operator-row">
          <span class="operator-avatar" aria-hidden="true">{{ operatorInitial }}</span>
          <strong>{{ operatorName }}</strong>
          <small class="operator-role-badge">{{ operatorRole }}</small>
        </section>
      </div>

      <div
        v-if="hasSubnav && !prefs.siderCollapsed && !mobileNavOpen"
        class="sider-resize-handle"
        role="separator"
        aria-orientation="vertical"
        :aria-label="t('admin.resizeSidebar')"
        :aria-valuemin="ADMIN_SIDER_MIN_WIDTH"
        :aria-valuemax="ADMIN_SIDER_MAX_WIDTH"
        :aria-valuenow="prefs.siderWidth"
        tabindex="0"
        data-testid="sider-resize-handle"
        @pointerdown="startResizeSider"
        @dblclick="resetSiderWidth"
        @keydown="onResizeHandleKeydown"
      />
    </aside>

    <div class="workbench-main" :inert="mobileNavOpen ? true : undefined" :aria-hidden="mobileNavOpen ? 'true' : undefined">
      <header class="workbench-topbar">
        <div class="topbar-title-group">
          <button
            class="mobile-nav-toggle"
            type="button"
            :title="t('admin.openNav')"
            :aria-label="t('admin.openNav')"
            :aria-expanded="mobileNavOpen"
            @click="mobileNavOpen = !mobileNavOpen"
          >
            <X v-if="mobileNavOpen" :size="18" />
            <Menu v-else :size="18" />
          </button>
          <button
            v-if="hasSubnav && prefs.siderCollapsed"
            class="desktop-sider-expand"
            type="button"
            :title="t('admin.expandSidebar')"
            :aria-label="t('admin.expandSidebar')"
            @click="update({ siderCollapsed: false })"
          >
            <PanelLeftOpen :size="17" />
          </button>
          <div class="page-title">
            <h1>{{ pageTitle }}</h1>
          </div>
          <SpaceSwitcher v-if="route?.meta?.spaceScoped" inline />
        </div>
        <div class="topbar-actions">
          <AdminAppearanceControl />
          <LanguageControl class="admin-language" />
          <ColorModeControl class="admin-color-mode" />
          <NotificationBell />
          <div ref="userMenuRef" class="topbar-user">
            <button
              class="topbar-avatar"
              type="button"
              :title="operatorName"
              :aria-label="t('admin.userMenu', { name: operatorName })"
              aria-haspopup="menu"
              :aria-expanded="userMenuOpen"
              @click="userMenuOpen = !userMenuOpen"
            >
              {{ operatorInitial }}
            </button>
            <div v-if="userMenuOpen" class="user-menu" role="menu">
              <div class="user-menu-head">
                <strong>{{ operatorName }}</strong>
                <small>{{ operatorRole }} · {{ auth.user?.username || 'member' }}</small>
              </div>
              <RouterLink class="user-menu-item" role="menuitem" :to="homeLink" @click="userMenuOpen = false">
                <Compass :size="16" /> {{ t('admin.viewHome') }}
              </RouterLink>
              <RouterLink
                v-if="auth.canAccessPlatform"
                class="user-menu-item"
                role="menuitem"
                to="/admin"
                @click="userMenuOpen = false"
              >
                <Shield :size="16" /> {{ t('admin.switchToPlatform') }}
              </RouterLink>
              <button class="user-menu-item" role="menuitem" type="button" @click="logout">
                <LogOut :size="16" /> {{ t('admin.signOut') }}
              </button>
            </div>
          </div>
        </div>
      </header>

      <main class="workbench-stage">
        <AdminStateBanner v-if="spaces.staleNotice" data-testid="space-stale-banner" :message="t('spaces.staleBanner')" tone="error" />
        <AdminStateBanner v-if="spaces.error" :message="spaces.error" tone="error">
          <button type="button" class="nav-button nav-button-plain" data-testid="retry-spaces" @click="reloadSpaces()">{{ t('dashboard.retry') }}</button>
        </AdminStateBanner>
        <slot v-if="requestedSpace === undefined && (!route?.meta?.spaceScoped || (spaces.loaded && spaces.activeSpaceId))"><RouterView :key="stageKey" /></slot>
      </main>
    </div>

    <button
      v-if="mobileNavOpen"
      class="mobile-nav-backdrop"
      type="button"
      :aria-label="t('admin.closeNav')"
      @click="mobileNavOpen = false"
    ></button>

    <ToastHost />
    <ConfirmDialog />
  </div>
</template>
