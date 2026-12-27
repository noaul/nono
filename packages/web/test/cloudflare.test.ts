import { enableAutoUnmount, flushPromises, mount, RouterLinkStub } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setLocalePreference } from '@/composables/useI18n';
import { useAuthStore } from '@/stores/auth';
import { useSpacesStore } from '@/stores/spaces';
import NotificationBell from '@/components/admin/NotificationBell.vue';
import RegisterView from '@/views/RegisterView.vue';
import AdminDashboard from '@/views/admin/AdminDashboard.vue';
import AuditLogsView from '@/views/admin/AuditLogsView.vue';
import LinksView from '@/views/admin/LinksView.vue';
import NotificationsView from '@/views/admin/NotificationsView.vue';
import SiteConfigView from '@/views/admin/SiteConfigView.vue';
import PlatformRegistrationView from '@/views/platform/PlatformRegistrationView.vue';

vi.hoisted(() => vi.stubEnv('VITE_DEPLOYMENT_TARGET', 'cloudflare'));
const apiRequest = vi.hoisted(() => vi.fn());
vi.mock('@/api/client', () => ({ apiRequest, jsonBody: JSON.stringify }));
enableAutoUnmount(afterEach);
const stubs = { RouterLink: RouterLinkStub };
const owner = { id: 1, username: 'owner', email: 'owner@example.test', displayName: '', role: 'admin', isOwner: true } as const;

beforeEach(() => {
  setActivePinia(createPinia());
  apiRequest.mockReset();
});

afterEach(() => {
  setLocalePreference('site');
  vi.useRealTimers();
});

it.each(['zh', 'en'] as const)('ignores stale health filters and keeps bookmark tools in %s', async (locale) => {
  setLocalePreference(locale);
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/dashboard/links', component: LinksView }] });
  await router.push('/dashboard/links?health=issues');
  useSpacesStore().$patch({ activeSpaceId: 1, items: [{
    id: 1, name: 'Home', slug: 'home', visibility: 'private', listed: false,
    isDefault: true, isHome: true, archived: false, linkHealthCheckEnabled: true,
  }] });
  apiRequest.mockResolvedValueOnce([{ id: 1, name: 'Home' }]).mockResolvedValueOnce([
    { id: 1, folderId: 1, name: 'Docs', url: 'https://example.test', healthStatus: 'ok' },
    { id: 2, folderId: 1, name: 'More', url: 'https://more.test', healthStatus: 'broken' },
  ]);
  const wrapper = mount(LinksView, { global: { plugins: [router] } });
  await flushPromises();
  expect(wrapper.find('[data-testid*="health"]').exists()).toBe(false);
  expect(wrapper.findAll('[data-testid^="link-row-"]')).toHaveLength(2);
  expect(wrapper.get('[data-testid="load-duplicates"]').text()).toBe(locale === 'zh' ? '查重复' : 'Find duplicates');
  vi.useFakeTimers();
  apiRequest.mockResolvedValueOnce({ items: [] });
  await wrapper.get('[data-testid="link-search"]').setValue('unknown');
  await vi.advanceTimersByTimeAsync(250);
  expect(apiRequest).toHaveBeenLastCalledWith('/api/admin/links/search?q=unknown&limit=100');
  expect(wrapper.get('.links-empty-copy').text()).not.toMatch(/状态筛选|status filter/);
  await wrapper.get('[data-testid="empty-clear-link-filters"]').trigger('click');
  expect(wrapper.findAll('[data-testid^="link-row-"]')).toHaveLength(2);
});

it('omits stale health settings on unrelated site edits', async () => {
  const site = { name: 'Home', settings: { linkHealthCheck: { enabled: true }, custom: 12 } };
  apiRequest.mockResolvedValue(site);
  const wrapper = mount(SiteConfigView);
  await flushPromises();
  expect(wrapper.find('[data-testid="site-link-health-check"]').exists()).toBe(false);
  await wrapper.get('#site-config-form').trigger('submit');
  const settings = JSON.parse(apiRequest.mock.calls.at(-1)![1].body).settings;
  expect(settings.custom).toBe(12);
  expect(settings).not.toHaveProperty('linkHealthCheck');
});

it.each([false, true])('removes health cards and shortcuts without leaving an empty status section (owner=%s)', async (isOwner) => {
  if (isOwner) useAuthStore().user = owner;
  apiRequest.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce({
    notifications: { state: 'ok', data: { unread: 1 } },
  });
  const wrapper = mount(AdminDashboard, { global: { stubs } });
  await flushPromises();
  expect(wrapper.find('[data-card-id="bookmarks"]').exists()).toBe(false);
  expect(wrapper.find('.dashboard-attention-section').exists()).toBe(isOwner);
  expect(wrapper.find('[data-card-id="notifications"]').exists()).toBe(isOwner);
  expect(wrapper.text()).not.toContain('健康检查');
  expect(wrapper.text()).toContain('书签查重');
});

it('removes health actions from audit filters', async () => {
  apiRequest.mockResolvedValue({ items: [], total: 0 });
  const wrapper = mount(AuditLogsView, { global: { plugins: [createPinia()] } });
  await flushPromises();
  expect(wrapper.find('option[value^="health_"]').exists()).toBe(false);
  expect(wrapper.find('option[value="update"]').exists()).toBe(true);
});

it('filters health alerts from the inbox and bell, preserving other unread alerts beyond the preview', async () => {
  const shared = { read: false, occurredAt: '2026-01-01T00:00:00Z', severity: 'warning' };
  apiRequest.mockResolvedValue({ unreadCount: 9, items: [
    { ...shared, key: 'a', title: 'Broken link', source: 'links', href: '/dashboard/links', entityId: 1 },
    { ...shared, key: 'b', title: 'Renewal', source: 'nodesk', href: '/nodesk/' },
  ] });
  const view = mount(NotificationsView, { global: { stubs } });
  const bell = mount(NotificationBell, { global: { stubs } });
  await flushPromises();
  await bell.get('.notification-bell-button').trigger('click');
  await flushPromises();
  expect(view.find('[data-testid="notification-source-links"]').exists()).toBe(false);
  expect(view.get('[data-testid="notification-unread-count"]').text()).toBe('8');
  expect(bell.get('.notification-badge').text()).toBe('8');
  expect(view.find('[data-testid="open-notification-center"]').exists()).toBe(false);
  for (const wrapper of [view, bell]) {
    expect(wrapper.text()).toContain('Renewal');
    expect(wrapper.text()).not.toContain('Broken link');
  }
});

it('keeps invitation and Turnstile settings while disabling verification and SMTP', async () => {
  const auth = useAuthStore();
  auth.user = owner;
  apiRequest.mockResolvedValue({ allowRegistration: true, registrationPolicy: { verifyEmail: true, smtpConfigured: true } });
  const wrapper = mount(PlatformRegistrationView);
  await flushPromises();
  expect(wrapper.find('[data-testid="policy-verify-email"], [data-testid="mail-delivery-panel"]').exists()).toBe(false);
  expect(wrapper.text()).not.toContain('邮箱验证');
  expect(auth.registration.verifyEmail).toBe(false);
  expect(wrapper.find('[data-testid="policy-turnstile"]').exists()).toBe(true);
  await wrapper.get('[data-testid="policy-invite-only"]').setValue(true);
  await wrapper.get('[data-testid="registration-form"]').trigger('submit');
  const put = apiRequest.mock.calls.find(([, options]) => options?.method === 'PUT')!;
  expect(JSON.parse(put[1].body).registrationPolicy).toEqual({ inviteOnly: true, verifyEmail: false, turnstile: false, smtp: null });
});

it('registers with an email address and invite but no code even if the session requests verification', async () => {
  const auth = useAuthStore();
  auth.registrationOpen = true;
  auth.registration = { inviteOnly: true, verifyEmail: true };
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/login', component: { template: '<div/>' } }] });
  await router.push('/login');
  const wrapper = mount(RegisterView, { global: { plugins: [router], stubs } });
  expect(wrapper.find('#register-code, [data-testid="send-email-code"]').exists()).toBe(false);
  await wrapper.get('#register-username').setValue('alice');
  await wrapper.get('#register-email').setValue('alice@example.test');
  await wrapper.get('#register-password').setValue('example-password');
  await wrapper.get('#register-invite').setValue('invite');
  expect(wrapper.get('[data-testid="register-submit"]').attributes('disabled')).toBeUndefined();
  apiRequest.mockResolvedValueOnce({ user: {} });
  await wrapper.get('form').trigger('submit');
  await flushPromises();
  expect(apiRequest).toHaveBeenCalledTimes(1);
  expect(apiRequest.mock.calls[0][0]).toBe('/api/auth/register');
  expect(JSON.parse(apiRequest.mock.calls[0][1].body)).toEqual({
    username: 'alice', email: 'alice@example.test', password: 'example-password', inviteCode: 'invite',
  });
});
