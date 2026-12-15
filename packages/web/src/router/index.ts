import { requiresDocumentNavigation, resolveInternalRedirect } from '@/utils/redirect';
import { createRouter, createWebHistory } from 'vue-router';
import { useAuthStore } from '@/stores/auth';

// 导航页体积较大（约 86 kB JS + 85 kB CSS），改为动态导入后 /login、/setup、/admin/*
// 不再下载用不到的导航页代码；首屏多一次并行请求，但总字节数不变且缓存粒度更细。
const NavigationPage = () => import('@/views/NavigationPage.vue');
const PrivacyView = () => import('@/views/PrivacyView.vue');
const LoginView = () => import('@/views/LoginView.vue');
const SetupView = () => import('@/views/SetupView.vue');
const AdminLayout = () => import('@/components/AdminLayout.vue');
const AdminDashboard = () => import('@/views/admin/AdminDashboard.vue');
const SiteConfigView = () => import('@/views/admin/SiteConfigView.vue');
const NotabsView = () => import('@/views/admin/NotabsView.vue');
const LinksView = () => import('@/views/admin/LinksView.vue');
const ImportView = () => import('@/views/admin/ImportView.vue');
const AccountView = () => import('@/views/admin/AccountView.vue');
const NotificationsView = () => import('@/views/admin/NotificationsView.vue');
const AuditLogsView = () => import('@/views/admin/AuditLogsView.vue');
const TrashView = () => import('@/views/admin/TrashView.vue');
const MobileCaptureView = () => import('@/views/mobile/MobileCaptureView.vue');
const SharedFolderView = () => import('@/views/SharedFolderView.vue');

export const router = createRouter({
  history: createWebHistory(),
  scrollBehavior(to, from) {
    // Same page, new hash: an in-page tab switch (useHashTabs), so stay where the reader is.
    if (to.meta?.hashTabs && to.path === from?.path && to.hash !== from.hash) return false;
    // LinksView renders the toolbar only after the folders and bookmarks arrive.
    if (to.path === '/admin/links' && to.hash === '#bookmark-tools' && !document.getElementById('bookmark-tools')) return false;
    if (to.hash) return { el: to.hash, top: 16 };
    return { top: 0 };
  },
  routes: [
    { path: '/', component: NavigationPage },
    { path: '/login', component: LoginView },
    { path: '/setup', component: SetupView },
    { path: '/privacy', component: PrivacyView },
    { path: '/s/:token', component: SharedFolderView },
    // The shared URL arrives in-page (src/mobile/capture.ts), never in this route's query.
    { path: '/mobile/capture', component: MobileCaptureView, meta: { requiresAuth: true, returnAfterLogin: true } },
    {
      path: '/admin',
      component: AdminLayout,
      meta: { requiresAuth: true },
      children: [
        { path: '', component: AdminDashboard, meta: { titleKey: 'admin.titleDashboard' } },
        { path: '/admin/site', component: SiteConfigView, meta: { titleKey: 'admin.titleSite', hashTabs: true } },
        { path: '/admin/notabs', component: NotabsView, meta: { titleKey: 'admin.titleNotabs' } },
        { path: '/admin/folders', redirect: '/admin/links#folder-management' },
        { path: '/admin/add-bookmark', redirect: '/admin/links' },
        { path: '/admin/links', component: LinksView, meta: { titleKey: 'admin.titleLinks' } },
        { path: '/admin/bookmarks', redirect: '/admin/links' },
        { path: '/admin/import', component: ImportView, meta: { titleKey: 'admin.titleImport' } },
        { path: '/admin/automation', redirect: '/admin/import' },
        { path: '/admin/users', redirect: '/admin/account' },
        { path: '/admin/account', component: AccountView, meta: { titleKey: 'admin.titleAccount', hashTabs: true } },
        { path: '/admin/trash', component: TrashView, meta: { titleKey: 'admin.titleTrash' } },
        { path: '/admin/llm', redirect: '/admin/account#llm' },
        { path: '/admin/tokens', redirect: '/admin/account#api-tokens' },
        { path: '/admin/notifications', component: NotificationsView, meta: { titleKey: 'admin.titleNotifications' } },
        { path: '/admin/audit', component: AuditLogsView, meta: { titleKey: 'admin.titleAudit', requiresAdmin: true } },
      ],
    },
    { path: '/:username', component: NavigationPage },
  ],
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.loaded) await auth.loadSession().catch(() => undefined);
  if (to.meta.requiresAuth && !auth.authenticated) {
    if (auth.setupRequired) return '/setup';
    // Path only: query and hash are never carried into ?next=.
    return to.meta.returnAfterLogin ? { path: '/login', query: { next: to.path } } : '/login';
  }
  if (to.meta.requiresAdmin && !auth.isAdmin) return '/admin';
  if ((to.path === '/login' || to.path === '/setup') && auth.authenticated) {
    // Already signed in: honour ?next=, so the Android app can always start at /login?next=/nodesk/.
    const next = resolveInternalRedirect(to.query.next, '/admin');
    if (requiresDocumentNavigation(next)) {
      window.location.replace(next);
      return false;
    }
    return next;
  }
  return true;
});

// An admin call answered 401 means the session expired or was revoked elsewhere. Forget the user and,
// on a signed-in page, go to login and come back afterwards. Public pages stay put, and only the first
// of several parallel 401s acts, so this cannot loop.
function handleSessionExpired() {
  const auth = useAuthStore();
  if (!auth.authenticated) return;
  auth.user = null;
  const current = router.currentRoute.value;
  if (!current.meta.requiresAuth) return;
  void router.replace({ path: '/login', query: { next: current.path } });
}

if (typeof window !== 'undefined') window.addEventListener('nono:session-expired', handleSessionExpired);
