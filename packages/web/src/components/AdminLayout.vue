<script setup lang="ts">
import '@/styles/admin.css';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  ArrowLeftRight,
  Compass,
  Crown,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  UserPlus,
  Users,
  UsersRound,
  X,
} from '@lucide/vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import AdminAppearanceControl from '@/components/admin/AdminAppearanceControl.vue';
import ConfirmDialog from '@/components/admin/ConfirmDialog.vue';
import ToastHost from '@/components/admin/ToastHost.vue';
import ColorModeControl from '@/components/ColorModeControl.vue';
import LanguageControl from '@/components/LanguageControl.vue';
import { useModalBehavior } from '@/composables/useModalBehavior';
import type { Component } from 'vue';
import type { PlatformPermission } from '@/api/types';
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
  permission?: PlatformPermission;
  ownerOnly?: boolean;
  matches?: string[];
  children?: NavItem[];
  sectionLabelKey?: MessageKey;
};
type NavSection = { labelKey: MessageKey; items: NavItem[] };

const railPrimaryItems: NavItem[] = [
  {
    to: '/admin',
    labelKey: 'platform.navOverview',
    railLabelKey: 'platform.railOverview',
    titleKey: 'platform.titleOverview',
    icon: LayoutDashboard,
  },
  {
    to: '/admin/users',
    labelKey: 'platform.sectionDirectory',
    railLabelKey: 'platform.railDirectory',
    titleKey: 'platform.titleUsers',
    icon: Users,
    permission: 'users:read',
    matches: ['/admin/users', '/admin/groups', '/admin/plans', '/admin/attributes'],
    children: [
      { to: '/admin/users', labelKey: 'platform.navUsers', titleKey: 'platform.titleUsers', icon: Users, permission: 'users:read' },
      { to: '/admin/groups', labelKey: 'platform.navGroups', titleKey: 'platform.titleGroups', icon: UsersRound, permission: 'users:read' },
      { to: '/admin/plans', labelKey: 'platform.navPlans', titleKey: 'platform.titlePlans', icon: Crown, permission: 'users:read' },
      { to: '/admin/attributes', labelKey: 'platform.navAttributes', titleKey: 'platform.titleAttributes', icon: SlidersHorizontal, permission: 'users:read' },
    ],
  },
  {
    to: '/admin/permissions',
    labelKey: 'platform.sectionGovernance',
    railLabelKey: 'platform.railGovernance',
    titleKey: 'platform.titlePermissions',
    icon: ShieldCheck,
    permission: 'users:read',
    matches: ['/admin/permissions', '/admin/registration', '/admin/login'],
    children: [
      { to: '/admin/permissions', labelKey: 'platform.navPermissions', titleKey: 'platform.titlePermissions', icon: ShieldCheck, permission: 'users:read' },
      { to: '/admin/registration', labelKey: 'platform.navRegistration', titleKey: 'platform.titleRegistration', icon: UserPlus, ownerOnly: true },
      { to: '/admin/login', labelKey: 'platform.navLoginPolicy', titleKey: 'platform.titleLoginPolicy', icon: KeyRound, ownerOnly: true },
    ],
  },
  {
    to: '/admin/audit',
    labelKey: 'admin.navAudit',
    railLabelKey: 'platform.railAudit',
    titleKey: 'admin.titleAudit',
    icon: ScrollText,
    permission: 'audit:read',
  },
];

function isVisibleItem(entry: NavItem) {
  if (entry.ownerOnly) return auth.isPlatformOwner;
  if (entry.permission) return auth.hasPlatformPermission(entry.permission);
  return true;
}

const visibleRailItems = computed(() => railPrimaryItems.filter(isVisibleItem));
const activeRailItem = computed(() => {
  const path = route?.path;
  return (path && visibleRailItems.value.find((item) => item.to === path || item.matches?.includes(path)))
    || visibleRailItems.value[0];
});
const activeSubnavItems = computed(() => activeRailItem.value?.children?.filter(isVisibleItem) || []);
const hasSubnav = computed(() => activeSubnavItems.value.length > 1);
const visibleNavSections = computed<NavSection[]>(() => (
  hasSubnav.value && activeRailItem.value
    ? [{ labelKey: activeRailItem.value.labelKey, items: activeSubnavItems.value }]
    : []
));
const mobileNavSections = computed<NavSection[]>(() => {
  const directItems: NavItem[] = [];
  const groupedSections: NavSection[] = [];
  for (const item of visibleRailItems.value) {
    const children = item.children?.filter(isVisibleItem) || [];
    if (children.length > 1) {
      groupedSections.push({ labelKey: item.labelKey, items: children });
    } else {
      directItems.push(children[0] || item);
    }
  }
  const sections: NavSection[] = [];
  if (directItems.length) sections.push({ labelKey: 'platform.brandSubtitle', items: directItems });
  sections.push(...groupedSections);
  return sections;
});
const flatNavItems = computed(() => visibleNavSections.value.flatMap((section) => section.items.map((item) => ({ ...item, sectionLabelKey: section.labelKey }))));
const routeTitleKey = computed(() => (route?.meta?.titleKey as MessageKey | undefined) || 'platform.titleOverview');
const pageTitle = computed(() => props.title || t(routeTitleKey.value));
const activeNavItem = computed(() => flatNavItems.value.find((item) => item.to === route?.path || item.titleKey === routeTitleKey.value) || activeRailItem.value || flatNavItems.value[0]);
const eyebrowLabel = computed(() => {
  if (hasSubnav.value && activeRailItem.value) return t(activeRailItem.value.labelKey);
  return t('platform.brandSubtitle');
});
const operatorName = computed(() => auth.user?.displayName || auth.user?.username || 'NoNo Admin');
const operatorRole = computed(() => t(auth.isOwner ? 'admin.roleOwner' : 'admin.roleAdmin'));
const operatorInitial = computed(() => operatorName.value.trim().charAt(0).toUpperCase() || 'N');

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

function prefetchPlatformPages() {
  for (const record of router?.getRoutes?.() ?? []) {
    const load = record.components?.default;
    if (record.path.startsWith('/admin/') && typeof load === 'function') {
      void (load as () => Promise<unknown>)().catch(() => undefined);
    }
  }
}

onMounted(() => {
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('keydown', onDocumentKeydown);
  window.addEventListener('resize', closeMobileNavigationAtDesktop);
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(prefetchPlatformPages, { timeout: 3000 });
  else window.setTimeout(prefetchPlatformPages, 2000);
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
    data-testid="admin-shell"
    :data-has-subnav="String(hasSubnav)"
    :data-sider-collapsed="String(prefs.siderCollapsed)"
    :data-resizing="resizingSider ? 'true' : undefined"
  >
    <aside
      class="workbench-rail"
      data-testid="admin-rail"
      :aria-hidden="mobileNavOpen ? 'true' : undefined"
    >
      <RouterLink
        class="rail-brand"
        to="/admin"
        :title="t('platform.titleOverview')"
        :aria-label="t('platform.titleOverview')"
      >
        <span class="rail-logo">N</span>
      </RouterLink>

      <nav class="rail-scroll" :aria-label="t('admin.nav')">
        <RouterLink
          v-for="item in visibleRailItems"
          :key="item.to"
          class="rail-item"
          :class="{ 'is-active': route?.path === item.to || item.matches?.includes(route?.path || '') }"
          :to="item.to"
          :title="t(item.labelKey)"
        >
          <component :is="item.icon" :size="18" />
          <span class="rail-item-label">{{ t(item.railLabelKey || item.labelKey) }}</span>
        </RouterLink>

        <span class="rail-sep" aria-hidden="true"></span>

        <RouterLink
          class="rail-item"
          data-testid="switch-to-personal"
          to="/dashboard"
          :title="t('admin.switchToPersonal')"
        >
          <ArrowLeftRight :size="18" />
          <span class="rail-item-label">{{ t('admin.railPersonal') }}</span>
        </RouterLink>

        <RouterLink
          class="rail-item"
          to="/"
          :title="t('admin.viewHome')"
        >
          <Compass :size="18" />
          <span class="rail-item-label">{{ t('admin.railHome') }}</span>
        </RouterLink>
      </nav>

      <div v-if="hasSubnav" class="rail-footer">
        <button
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
      </div>
    </aside>

    <aside
      ref="mobileNavRef"
      class="workbench-sidebar"
      data-testid="admin-sidebar"
      :class="{ 'is-mobile-open': mobileNavOpen }"
      :role="mobileNavOpen ? 'dialog' : undefined"
      :aria-modal="mobileNavOpen ? 'true' : undefined"
      :aria-label="mobileNavOpen ? t('admin.nav') : undefined"
      :tabindex="mobileNavOpen ? -1 : undefined"
    >
      <div class="sidebar-inner">
        <div class="sidebar-header">
          <RouterLink class="sidebar-brand" to="/admin">
            <div class="brand-logo">N</div>
            <span class="brand-name">NoNo</span>
            <span class="brand-badge">{{ t('platform.brandSubtitle') }}</span>
          </RouterLink>
          <div v-if="hasSubnav && activeRailItem" class="sidebar-module-head">
            <span class="sidebar-module-title">{{ t(activeRailItem.labelKey) }}</span>
            <span class="brand-badge">{{ t('platform.brandSubtitle') }}</span>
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
              :class="{ 'router-link-active': route?.path === item.to || item.matches?.includes(route?.path || '') }"
              :to="item.to"
              active-class="nav-route-match"
              exact-active-class="nav-route-exact"
            >
              <span class="nav-icon"><component :is="item.icon" :size="17" /></span>
              <span class="nav-label">{{ t(item.labelKey) }}</span>
            </RouterLink>
          </section>
        </nav>

        <RouterLink v-if="mobileNavOpen" class="console-switch-link" to="/dashboard">
          <ArrowLeftRight :size="15" />
          <span>{{ t('admin.switchToPersonal') }}</span>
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
            <p><strong>{{ eyebrowLabel }}</strong></p>
            <h1>{{ pageTitle }}</h1>
          </div>
        </div>
        <div class="topbar-actions">
          <AdminAppearanceControl />
          <LanguageControl class="admin-language" />
          <ColorModeControl class="admin-color-mode" />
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
                <small>{{ operatorRole }} · {{ auth.user?.username || 'admin' }}</small>
              </div>
              <RouterLink class="user-menu-item" role="menuitem" to="/dashboard" @click="userMenuOpen = false">
                <ArrowLeftRight :size="16" /> {{ t('admin.switchToPersonal') }}
              </RouterLink>
              <RouterLink class="user-menu-item" role="menuitem" to="/" @click="userMenuOpen = false">
                <Compass :size="16" /> {{ t('admin.viewHome') }}
              </RouterLink>
              <button class="user-menu-item" role="menuitem" type="button" @click="logout">
                <LogOut :size="16" /> {{ t('admin.signOut') }}
              </button>
            </div>
          </div>
        </div>
      </header>

      <main class="workbench-stage">
        <slot><RouterView /></slot>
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
