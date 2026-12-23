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
import type { MessageKey } from '@/locales';

const props = withDefaults(defineProps<{ title?: string }>(), {
  title: '',
});

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();
const userMenuOpen = ref(false);
const { t } = useI18n();

const mobileNavOpen = ref(false);
const userMenuRef = ref<HTMLElement | null>(null);
const mobileNavRef = ref<HTMLElement | null>(null);
const mobileNavCloseRef = ref<HTMLButtonElement | null>(null);

type NavItem = {
  to: string;
  labelKey: MessageKey;
  titleKey: MessageKey;
  icon: Component;
  permission?: PlatformPermission;
  ownerOnly?: boolean;
};
type NavSection = { labelKey: MessageKey; items: NavItem[] };

const navSections: NavSection[] = [
  {
    labelKey: 'platform.sectionDirectory',
    items: [
      { to: '/admin', labelKey: 'platform.navOverview', titleKey: 'platform.titleOverview', icon: LayoutDashboard },
      { to: '/admin/users', labelKey: 'platform.navUsers', titleKey: 'platform.titleUsers', icon: Users, permission: 'users:read' },
      { to: '/admin/groups', labelKey: 'platform.navGroups', titleKey: 'platform.titleGroups', icon: UsersRound, permission: 'users:read' },
      { to: '/admin/plans', labelKey: 'platform.navPlans', titleKey: 'platform.titlePlans', icon: Crown, permission: 'users:read' },
      { to: '/admin/attributes', labelKey: 'platform.navAttributes', titleKey: 'platform.titleAttributes', icon: SlidersHorizontal, permission: 'users:read' },
    ],
  },
  {
    labelKey: 'platform.sectionGovernance',
    items: [
      { to: '/admin/permissions', labelKey: 'platform.navPermissions', titleKey: 'platform.titlePermissions', icon: ShieldCheck, permission: 'users:read' },
      { to: '/admin/registration', labelKey: 'platform.navRegistration', titleKey: 'platform.titleRegistration', icon: UserPlus, ownerOnly: true },
      { to: '/admin/login', labelKey: 'platform.navLoginPolicy', titleKey: 'platform.titleLoginPolicy', icon: KeyRound, ownerOnly: true },
      { to: '/admin/audit', labelKey: 'admin.navAudit', titleKey: 'admin.titleAudit', icon: ScrollText, permission: 'audit:read' },
    ],
  },
];

function isVisibleItem(entry: NavItem) {
  if (entry.ownerOnly) return auth.isPlatformOwner;
  if (entry.permission) return auth.hasPlatformPermission(entry.permission);
  return true;
}

const visibleNavSections = computed(() =>
  navSections
    .map((section) => ({ ...section, items: section.items.filter(isVisibleItem) }))
    .filter((section) => section.items.length),
);
const flatNavItems = computed(() => visibleNavSections.value.flatMap((section) => section.items.map((item) => ({ ...item, sectionLabelKey: section.labelKey }))));
const routeTitleKey = computed(() => (route?.meta?.titleKey as MessageKey | undefined) || 'platform.titleOverview');
const pageTitle = computed(() => props.title || t(routeTitleKey.value));
const activeNavItem = computed(() => flatNavItems.value.find((item) => item.to === route?.path || item.titleKey === routeTitleKey.value) || flatNavItems.value[0]);
const operatorName = computed(() => auth.user?.displayName || auth.user?.username || 'NoNo Admin');
const operatorRole = computed(() => t(auth.isOwner ? 'admin.roleOwner' : 'admin.roleAdmin'));
const operatorInitial = computed(() => operatorName.value.trim().charAt(0).toUpperCase() || 'N');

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
  <div class="admin-shell" data-testid="admin-shell">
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
      <RouterLink class="sidebar-brand" to="/admin">
        <div class="brand-logo">N</div>
        <span class="brand-name">NoNo</span>
        <span class="brand-badge">{{ t('platform.brandSubtitle') }}</span>
      </RouterLink>
      <button ref="mobileNavCloseRef" class="sidebar-mobile-close" type="button" :aria-label="t('admin.closeNav')" @click="mobileNavOpen = false">
        <X :size="18" />
      </button>

      <nav class="admin-nav workbench-nav" :aria-label="t('admin.nav')">
        <section v-for="section in visibleNavSections" :key="section.labelKey" class="nav-section">
          <p>{{ t(section.labelKey) }}</p>
          <RouterLink
            v-for="item in section.items"
            :key="item.to"
            class="nav-button nav-button-plain"
            :class="{ 'router-link-active': route?.path === item.to }"
            :to="item.to"
            active-class="nav-route-match"
            exact-active-class="nav-route-exact"
          >
            <span class="nav-icon"><component :is="item.icon" :size="17" /></span>
            <span class="nav-label">{{ t(item.labelKey) }}</span>
          </RouterLink>
        </section>
      </nav>

      <RouterLink class="console-switch-link" data-testid="switch-to-personal" to="/dashboard">
        <ArrowLeftRight :size="15" />
        <span>{{ t('admin.switchToPersonal') }}</span>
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
            <p><strong>{{ t(activeNavItem?.sectionLabelKey || 'platform.sectionDirectory') }}</strong></p>
            <h1>{{ pageTitle }}</h1>
          </div>
        </div>
        <div class="topbar-actions">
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
