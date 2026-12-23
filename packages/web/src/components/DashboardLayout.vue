<script setup lang="ts">
import '@/styles/admin.css';
import SpaceSwitcher from './SpaceSwitcher.vue';
import { spacePath } from '@/utils/spaceAddress';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  Bell,
  Boxes,
  Compass,
  Home,
  Layers,
  LogOut,
  Menu,
  Settings,
  Shield,
  User,
  X,
} from '@lucide/vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { useSpacesStore } from '@/stores/spaces';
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

const mobileNavOpen = ref(false);
const userMenuRef = ref<HTMLElement | null>(null);
const mobileNavRef = ref<HTMLElement | null>(null);
const mobileNavCloseRef = ref<HTMLButtonElement | null>(null);

type NavItem = { to: string; labelKey: MessageKey; titleKey: MessageKey; icon: Component; matches?: string[] };
type NavSection = { labelKey: MessageKey; items: NavItem[] };

const navSections: NavSection[] = [
  {
    labelKey: 'admin.sectionOperations',
    items: [
      { to: '/dashboard', labelKey: 'admin.navDashboard', titleKey: 'admin.titleDashboard', icon: Home },
      { to: '/dashboard/spaces', labelKey: 'admin.navSpaces', titleKey: 'admin.titleSpaces', icon: Boxes },
      { to: '/dashboard/site', labelKey: 'admin.navSite', titleKey: 'admin.titleSite', icon: Settings },
      {
        to: '/dashboard/notabs',
        labelKey: 'admin.navContentManagement',
        titleKey: 'admin.titleNotabs',
        icon: Layers,
        matches: ['/dashboard/notabs', '/dashboard/folders', '/dashboard/links', '/dashboard/import', '/dashboard/trash'],
      },
    ],
  },
  {
    labelKey: 'admin.sectionSystem',
    items: [
      { to: '/dashboard/notifications', labelKey: 'admin.navNotifications', titleKey: 'admin.titleNotifications', icon: Bell },
      { to: '/dashboard/account', labelKey: 'admin.navAccount', titleKey: 'admin.titleAccount', icon: User },
    ],
  },
];

const flatNavItems = computed(() => navSections.flatMap((section) => section.items.map((item) => ({ ...item, sectionLabelKey: section.labelKey }))));
const routeTitleKey = computed(() => (route?.meta?.titleKey as MessageKey | undefined) || 'admin.titleDashboard');
const pageTitle = computed(() => props.title || t(routeTitleKey.value));
const activeNavItem = computed(() => flatNavItems.value.find((item) => item.to === route?.path || item.matches?.includes(route?.path || '') || item.titleKey === routeTitleKey.value) || flatNavItems.value[0]);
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
  <div class="admin-shell" data-testid="dashboard-shell">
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
      <RouterLink class="sidebar-brand" to="/">
        <div class="brand-logo">N</div>
        <span class="brand-name">NoNo</span>
      </RouterLink>
      <button ref="mobileNavCloseRef" class="sidebar-mobile-close" type="button" :aria-label="t('admin.closeNav')" @click="mobileNavOpen = false">
        <X :size="18" />
      </button>

      <SpaceSwitcher />

      <nav class="admin-nav workbench-nav" :aria-label="t('admin.nav')">
        <section v-for="section in navSections" :key="section.labelKey" class="nav-section">
          <p>{{ t(section.labelKey) }}</p>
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

      <RouterLink
        v-if="auth.canAccessPlatform"
        class="console-switch-link"
        data-testid="switch-to-platform"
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
          <div class="page-title">
            <SpaceSwitcher v-if="route?.meta?.spaceScoped && spaces.activeSpaces.length > 1 && spaces.activeSpace" compact />
            <p v-else><strong>{{ t(activeNavItem?.sectionLabelKey || 'admin.sectionOperations') }}</strong></p>
            <h1>{{ pageTitle }}</h1>
          </div>
        </div>
        <div class="topbar-actions">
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
