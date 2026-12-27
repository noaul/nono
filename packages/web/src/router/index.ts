import { requiresDocumentNavigation, resolveInternalRedirect } from '@/utils/redirect';
import { createRouter, createWebHistory, type RouteLocationGeneric } from 'vue-router';
import type { PlatformPermission } from '@/api/types';
import { useAuthStore } from '@/stores/auth';

const NavigationPage = () => import('@/views/NavigationPage.vue');
const PrivacyView = () => import('@/views/PrivacyView.vue');
const LoginView = () => import('@/views/LoginView.vue');
const RegisterView = () => import('@/views/RegisterView.vue');
const SetupView = () => import('@/views/SetupView.vue');

const DashboardLayout = () => import('@/components/DashboardLayout.vue');
const AdminDashboard = () => import('@/views/admin/AdminDashboard.vue');
const SpacesView = () => import('@/views/admin/SpacesView.vue');
const SiteConfigView = () => import('@/views/admin/SiteConfigView.vue');
const NotabsView = () => import('@/views/admin/NotabsView.vue');
const LinksView = () => import('@/views/admin/LinksView.vue');
const ImportView = () => import('@/views/admin/ImportView.vue');
const AccountView = () => import('@/views/admin/AccountView.vue');
const NotificationsView = () => import('@/views/admin/NotificationsView.vue');
const TrashView = () => import('@/views/admin/TrashView.vue');

const AdminLayout = () => import('@/components/AdminLayout.vue');
const PlatformOverviewView = () => import('@/views/platform/PlatformOverviewView.vue');
const PlatformUsersView = () => import('@/views/platform/PlatformUsersView.vue');
const PlatformGroupsView = () => import('@/views/platform/PlatformGroupsView.vue');
const PlatformPlansView = () => import('@/views/platform/PlatformPlansView.vue');
const PlatformAttributesView = () => import('@/views/platform/PlatformAttributesView.vue');
const PlatformPermissionsView = () => import('@/views/platform/PlatformPermissionsView.vue');
const PlatformRegistrationView = () => import('@/views/platform/PlatformRegistrationView.vue');
const PlatformLoginPolicyView = () => import('@/views/platform/PlatformLoginPolicyView.vue');
const AuditLogsView = () => import('@/views/admin/AuditLogsView.vue');

const MobileCaptureView = () => import('@/views/mobile/MobileCaptureView.vue');
const SharedFolderView = () => import('@/views/SharedFolderView.vue');

// Loaded via Vite glob so the route resolves McpConsentView.vue automatically once present.
const mcpConsentModules = import.meta.glob('../views/McpConsentView.vue');
const McpConsentView = () => {
  const loader = Object.values(mcpConsentModules)[0];
  return loader ? loader() : Promise.resolve({ template: '<main />' });
};

function forwardTo(path: string, defaultHash = '') {
  return (to: RouteLocationGeneric) => ({
    path,
    query: to.query,
    hash: to.hash || defaultHash,
  });
}

export const router = createRouter({
  history: createWebHistory(),
  scrollBehavior(to, from) {
    if (to.meta?.hashTabs && to.path === from?.path && to.hash !== from.hash) return false;
    if (to.path === '/dashboard/links' && to.hash === '#bookmark-tools' && !document.getElementById('bookmark-tools')) return false;
    if (to.hash) return { el: to.hash, top: 16 };
    return { top: 0 };
  },
  routes: [
    { path: '/', component: NavigationPage },
    { path: '/login', component: LoginView },
    { path: '/register', component: RegisterView },
    { path: '/setup', component: SetupView },
    { path: '/privacy', component: PrivacyView },
    { path: '/s/:token', component: SharedFolderView },
    // No auth guard: McpConsentView handles session lookup and login return with full search preserved.
    { path: '/oauth/consent', component: McpConsentView },
    // The shared URL arrives in-page (src/mobile/capture.ts), never in this route's query.
    { path: '/mobile/capture', component: MobileCaptureView, meta: { requiresAuth: true, returnAfterLogin: true } },
    // Personal workbench (/dashboard)
    {
      path: '/dashboard',
      component: DashboardLayout,
      meta: { requiresAuth: true },
      children: [
        { path: '', component: AdminDashboard, meta: { titleKey: 'admin.titleDashboard', spaceScoped: true } },
        { path: '/dashboard/spaces', component: SpacesView, meta: { titleKey: 'admin.titleSpaces' } },
        { path: '/dashboard/site', component: SiteConfigView, meta: { titleKey: 'admin.titleSite', hashTabs: true, spaceScoped: true } },
        { path: '/dashboard/notabs', component: NotabsView, meta: { titleKey: 'admin.titleNotabs', spaceScoped: true } },
        { path: '/dashboard/folders', redirect: '/dashboard/links#folder-management' },
        { path: '/dashboard/add-bookmark', redirect: '/dashboard/links' },
        { path: '/dashboard/links', component: LinksView, meta: { titleKey: 'admin.titleLinks', spaceScoped: true } },
        { path: '/dashboard/bookmarks', redirect: '/dashboard/links' },
        { path: '/dashboard/import', component: ImportView, meta: { titleKey: 'admin.titleImport', spaceScoped: true } },
        { path: '/dashboard/automation', redirect: '/dashboard/import' },
        { path: '/dashboard/trash', component: TrashView, meta: { titleKey: 'admin.titleTrash', spaceScoped: true } },
        { path: '/dashboard/notifications', component: NotificationsView, meta: { titleKey: 'admin.titleNotifications' } },
        { path: '/dashboard/account', component: AccountView, meta: { titleKey: 'admin.titleAccount', hashTabs: true } },
        { path: '/dashboard/connections', redirect: '/dashboard/account#mcp' },
        { path: '/dashboard/llm', redirect: '/dashboard/account#llm' },
        { path: '/dashboard/tokens', redirect: '/dashboard/account#api-tokens' },
      ],
    },
    // Legacy personal /admin/* routes redirect cleanly to /dashboard/* for all users.
    { path: '/admin/site', redirect: forwardTo('/dashboard/site') },
    { path: '/admin/notabs', redirect: forwardTo('/dashboard/notabs') },
    { path: '/admin/folders', redirect: forwardTo('/dashboard/links', '#folder-management') },
    { path: '/admin/add-bookmark', redirect: forwardTo('/dashboard/links') },
    { path: '/admin/links', redirect: forwardTo('/dashboard/links') },
    { path: '/admin/bookmarks', redirect: forwardTo('/dashboard/links') },
    { path: '/admin/import', redirect: forwardTo('/dashboard/import') },
    { path: '/admin/automation', redirect: forwardTo('/dashboard/import') },
    { path: '/admin/trash', redirect: forwardTo('/dashboard/trash') },
    { path: '/admin/notifications', redirect: forwardTo('/dashboard/notifications') },
    { path: '/admin/account', redirect: forwardTo('/dashboard/account') },
    { path: '/admin/llm', redirect: forwardTo('/dashboard/account', '#llm') },
    { path: '/admin/tokens', redirect: forwardTo('/dashboard/account', '#api-tokens') },
    // Platform console (/admin)
    {
      path: '/admin',
      component: AdminLayout,
      meta: { requiresAuth: true, requiresPlatform: true },
      children: [
        { path: '', component: PlatformOverviewView, meta: { titleKey: 'platform.titleOverview' } },
        { path: '/admin/users', component: PlatformUsersView, meta: { titleKey: 'platform.titleUsers', requiredPermission: 'users:read' } },
        { path: '/admin/groups', component: PlatformGroupsView, meta: { titleKey: 'platform.titleGroups', requiredPermission: 'users:read' } },
        { path: '/admin/plans', component: PlatformPlansView, meta: { titleKey: 'platform.titlePlans', requiredPermission: 'users:read' } },
        { path: '/admin/attributes', component: PlatformAttributesView, meta: { titleKey: 'platform.titleAttributes', requiredPermission: 'users:read' } },
        { path: '/admin/permissions', component: PlatformPermissionsView, meta: { titleKey: 'platform.titlePermissions', requiredPermission: 'users:read' } },
        { path: '/admin/registration', component: PlatformRegistrationView, meta: { titleKey: 'platform.titleRegistration', requiresOwner: true } },
        { path: '/admin/login', component: PlatformLoginPolicyView, meta: { titleKey: 'platform.titleLoginPolicy', requiresOwner: true } },
        { path: '/admin/audit', component: AuditLogsView, meta: { titleKey: 'admin.titleAudit', requiredPermission: 'audit:read' } },
      ],
    },
    { path: '/:username/:spaceSlug', component: NavigationPage },
    { path: '/:username', component: NavigationPage },
  ],
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.loaded) await auth.loadSession().catch(() => undefined);
  if (to.meta.requiresAuth && !auth.authenticated) {
    if (auth.setupRequired) return '/setup';
    return to.meta.returnAfterLogin ? { path: '/login', query: { next: to.path } } : '/login';
  }
  if (to.meta.requiresPlatform && !auth.canAccessPlatform) return '/dashboard';
  if (to.meta.requiresOwner && !auth.isPlatformOwner) return '/admin';
  if (to.meta.requiredPermission && !auth.hasPlatformPermission(to.meta.requiredPermission as PlatformPermission)) {
    return '/admin';
  }
  if ((to.path === '/' || to.path === '/register') && !auth.authenticated && auth.setupRequired) return '/setup';
  if ((to.path === '/login' || to.path === '/setup' || to.path === '/register') && auth.authenticated) {
    const next = resolveInternalRedirect(to.query.next, '/dashboard');
    if (requiresDocumentNavigation(next)) {
      window.location.replace(next);
      return false;
    }
    if ((next === '/admin' || next.startsWith('/admin/')) && !auth.canAccessPlatform) return '/dashboard';
    return next;
  }
  return true;
});

function handleSessionExpired() {
  const auth = useAuthStore();
  if (!auth.authenticated) return;
  auth.user = null;
  const current = router.currentRoute.value;
  if (!current.meta.requiresAuth) return;
  void router.replace({ path: '/login', query: { next: current.path } });
}

if (typeof window !== 'undefined') window.addEventListener('nono:session-expired', handleSessionExpired);
