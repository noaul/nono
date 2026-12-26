import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DashboardLayout from '../src/components/DashboardLayout.vue';
import AdminDashboard from '../src/views/admin/AdminDashboard.vue';
import { useAuthStore } from '../src/stores/auth';

const apiRequest = vi.fn();

vi.mock('@/api/client', () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
}));

const ok = (data: unknown) => ({ state: 'ok', data });

function mountDashboard() {
  return mount(AdminDashboard, {
    global: {
      stubs: {
        RouterLink: {
          props: ['to'],
          template: '<a :href="typeof to === \'string\' ? to : to.path"><slot /></a>',
        },
      },
    },
  });
}

describe('personal dashboard workbench', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    apiRequest.mockReset();
  });

  it('highlights only the exact sidebar route', async () => {
    apiRequest.mockResolvedValue({ settings: {} });
    const page = { template: '<div />' };
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: page },
        {
          path: '/dashboard',
          component: { template: '<router-view />' },
          children: [
            { path: '', component: { template: '<div>overview</div>' } },
            { path: 'site', component: page },
            { path: 'notabs', component: { template: '<div>notabs</div>' } },
            { path: 'folders', component: page },
            { path: 'links', component: page },
            { path: 'import', component: page },
            { path: 'account', component: page },
            { path: 'notifications', component: page },
          ],
        },
      ],
    });
    await router.push('/dashboard/notabs');
    await router.isReady();

    const wrapper = mount(DashboardLayout, {
      global: { plugins: [router] },
    });
    await flushPromises();

    const overview = wrapper.findAll('.rail-item').find((link) => link.text().includes('总览'));
    const contentManagement = wrapper.findAll('.rail-item').find((link) => link.attributes('title') === '内容管理');
    const notabs = wrapper.findAll('.nav-button').find((link) => link.text().includes('NoTab 管理'));
    expect(overview?.classes()).not.toContain('is-active');
    expect(contentManagement?.classes()).toContain('is-active');
    expect(notabs?.classes()).toContain('router-link-active');
    wrapper.unmount();
  });

  it('renders a compact dashboard with prioritised actionable cards, /dashboard deep links, and no retired product cards', async () => {
    useAuthStore().user = { id: 1, username: 'admin', role: 'admin', isOwner: true } as never;
    apiRequest.mockImplementation(async (path: string) => {
      if (path === '/api/admin/folders') {
        return [
          { id: 1, userId: 1, parentId: null, name: '常用', sortOrder: 1, locked: false },
          { id: 2, userId: 1, parentId: 1, name: '工具', sortOrder: 1, locked: false },
          { id: 3, userId: 1, parentId: 1, name: '私密', sortOrder: 2, locked: true },
        ];
      }
      if (path === '/api/admin/links') {
        return [
          { id: 1, folderId: 2, name: 'Broken', url: 'https://broken.test', sortOrder: 1, healthCheckEnabled: true, healthStatus: 'broken' },
          { id: 2, folderId: 2, name: 'Timeout', url: 'https://timeout.test', sortOrder: 2, healthCheckEnabled: true, healthStatus: 'timeout' },
          { id: 3, folderId: 2, name: 'Disabled broken', url: 'https://disabled.test', sortOrder: 3, healthCheckEnabled: false, healthStatus: 'broken' },
          { id: 4, folderId: 2, name: 'Redirected', url: 'https://redirect.test', sortOrder: 4, healthCheckEnabled: true, healthStatus: 'redirected' },
          { id: 5, folderId: 2, name: 'Restricted', url: 'https://restricted.test', sortOrder: 5, healthCheckEnabled: true, healthStatus: 'restricted' },
          { id: 6, folderId: 2, name: 'Unchecked', url: 'https://unchecked.test', sortOrder: 6, healthCheckEnabled: true, healthStatus: null },
        ];
      }
      if (path === '/api/admin/overview') {
        return {
          generatedAt: '2026-10-01T19:00:00.000Z',
          notifications: ok({ unread: 4, urgent: 1 }),
          links: ok({ total: 6, broken: 2 }),
          backup: ok({ enabled: true, lastSuccessAt: '2026-10-01T19:00:00.000Z', lastFailureAt: null, lastError: null }),
        };
      }
      throw new Error(`Unexpected request: ${path}`);
    });

    const wrapper = mountDashboard();
    await flushPromises();

    expect(wrapper.find('.dashboard-hero').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('NoMoney');
    expect(wrapper.text()).not.toContain('NoStar');
    expect(wrapper.find('.dashboard-overview-header').exists()).toBe(true);
    expect(wrapper.findAll('.ops-metric-card')).toHaveLength(4);
    expect(wrapper.findAll('.ops-metric-card strong').map((metric) => metric.text())).toEqual(['1', '2', '6', '1']);
    expect(wrapper.findAll('.dashboard-primary-action')).toHaveLength(4);
    expect(wrapper.findAll('.dashboard-tool-link')).toHaveLength(6);

    const attentionCards = wrapper.findAll('.dashboard-attention-card');
    expect(attentionCards.map((card) => card.attributes('data-card-id'))).toEqual([
      'bookmarks',
      'notifications',
      'backup',
    ]);
    expect(attentionCards[0].attributes('href')).toBe('/dashboard/links?health=issues#bookmark-tools');
    expect(attentionCards[0].text()).toContain('2 项异常');
    expect(attentionCards[1].attributes('href')).toBe('/dashboard/notifications');
    expect(attentionCards[2].attributes('href')).toBe('/nodesk/?settings=backups');

    const pendingTab = wrapper.findAll('.dashboard-filter-tab')[0];
    await pendingTab.trigger('click');
    expect(wrapper.findAll('.dashboard-attention-card').map((card) => card.attributes('data-card-id'))).toEqual([
      'bookmarks',
      'notifications',
    ]);

    const destinations = wrapper.findAll('.dashboard-primary-action, .dashboard-tool-link').map((link) => link.attributes('href'));
    expect(destinations).toEqual(expect.arrayContaining([
      '/dashboard/links#new-bookmark',
      '/dashboard/import',
      '/dashboard/notabs',
      '/dashboard/links#folder-management',
      '/dashboard/links#bookmark-tools',
      '/dashboard/account#llm',
      '/dashboard/account#api-tokens',
      '/dashboard/notifications',
      '/nodesk',
    ]));
    expect(destinations).not.toContain('/nomoney');
    wrapper.unmount();
  });

  it('keeps non-owner accounts off /api/admin/overview while showing bookmark issues', async () => {
    useAuthStore().user = { id: 2, username: 'reader', role: 'user' } as never;
    apiRequest.mockImplementation(async (path: string) => {
      if (path === '/api/admin/folders') return [];
      if (path === '/api/admin/links') {
        return [
          { id: 1, folderId: 2, name: 'Unchecked', url: 'https://a.test', sortOrder: 1, healthCheckEnabled: true, healthStatus: null },
          { id: 2, folderId: 2, name: 'Redirected', url: 'https://b.test', sortOrder: 2, healthCheckEnabled: true, healthStatus: 'redirected' },
          { id: 3, folderId: 2, name: 'Disabled', url: 'https://c.test', sortOrder: 3, healthCheckEnabled: false, healthStatus: 'invalid' },
        ];
      }
      throw new Error(`Forbidden request for non-owner: ${path}`);
    });

    const wrapper = mountDashboard();
    await flushPromises();

    expect(apiRequest.mock.calls.map(([path]) => path)).toEqual(['/api/admin/folders', '/api/admin/links']);
    const destinations = wrapper.findAll('.dashboard-tool-link').map((link) => link.attributes('href'));
    expect(destinations).toContain('/nodesk');

    const attentionCards = wrapper.findAll('.dashboard-attention-card');
    expect(attentionCards).toHaveLength(1);
    expect(attentionCards[0].attributes('data-card-id')).toBe('bookmarks');
    expect(attentionCards[0].attributes('href')).toBe('/dashboard/links#bookmark-tools');
    expect(attentionCards[0].text()).toContain('1 个未检测');
    expect(attentionCards[0].text()).not.toContain('均可访问');
    wrapper.unmount();
  });

  it('offers one inline retry without duplicate errors when all sources fail', async () => {
    useAuthStore().user = { id: 1, username: 'nono', role: 'admin', isOwner: true } as never;
    apiRequest.mockRejectedValue(new Error('offline'));
    const wrapper = mountDashboard();
    await flushPromises();
    expect(wrapper.findAll('.dashboard-inline-retry')).toHaveLength(1);
    expect(wrapper.findAll('.dashboard-attention-card')).toHaveLength(0);
    expect(wrapper.find('.dashboard-attention-tabs').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('跨应用');
    wrapper.unmount();
  });

  it('separates loading, zero, and independent degradation states and ignores stale refresh responses', async () => {
    useAuthStore().user = { id: 1, username: 'admin', role: 'admin', isOwner: true } as never;

    let resolveInitialOverview!: (value: unknown) => void;
    const initialOverviewPromise = new Promise((resolve) => {
      resolveInitialOverview = resolve;
    });

    let overviewCallCount = 0;
    apiRequest.mockImplementation((path: string) => {
      if (path === '/api/admin/folders') return Promise.reject(new Error('folders offline'));
      if (path === '/api/admin/links') {
        return Promise.resolve([
          { id: 1, folderId: 2, name: 'Invalid', url: 'not-a-url', sortOrder: 1, healthCheckEnabled: true, healthStatus: 'invalid' },
        ]);
      }
      if (path === '/api/admin/overview') {
        overviewCallCount += 1;
        if (overviewCallCount === 1) return initialOverviewPromise;
        return Promise.resolve({
          generatedAt: '2026-10-02T02:00:00.000Z',
          notifications: { state: 'unavailable', error: 'notifications offline' },
          links: ok({ total: 1, broken: 1 }),
          backup: ok({ enabled: true, lastSuccessAt: '2026-10-02T01:00:00.000Z', lastFailureAt: null }),
        });
      }
      return Promise.reject(new Error(`Unexpected: ${path}`));
    });

    const wrapper = mountDashboard();
    expect(wrapper.findAll('.ops-metric-card strong').every((el) => el.text() === '…')).toBe(true);

    await flushPromises();
    expect(wrapper.findAll('.ops-metric-card strong').map((metric) => metric.text())).toEqual(['—', '—', '1', '—']);
    expect(wrapper.find('[data-card-id="notifications"]').attributes('data-status')).toBe('loading');
    expect(wrapper.find('[data-card-id="bookmarks"]').attributes('data-status')).toBe('ready');

    await wrapper.find('.dashboard-refresh-btn').trigger('click');
    await flushPromises();

    expect(wrapper.findAll('.ops-metric-card strong').map((metric) => metric.text())).toEqual(['—', '—', '1', '—']);
    const notifCard = wrapper.find('[data-card-id="notifications"]');
    expect(notifCard.attributes('data-status')).toBe('unavailable');
    expect(notifCard.text()).toContain('读取失败');
    expect(wrapper.find('[data-card-id="bookmarks"]').attributes('href')).toBe('/dashboard/links?health=issues#bookmark-tools');
    expect(wrapper.find('[data-card-id="backup"]').attributes('data-status')).toBe('ready');

    resolveInitialOverview({
      generatedAt: '2026-10-01T00:00:00.000Z',
      notifications: ok({ unread: 99, urgent: 9 }),
      links: ok({ total: 1, broken: 1 }),
      backup: ok({ enabled: false }),
    });
    await flushPromises();

    expect(wrapper.find('[data-card-id="notifications"]').attributes('data-status')).toBe('unavailable');
    expect(wrapper.find('[data-card-id="backup"]').text()).not.toContain('未开启');
    wrapper.unmount();
  });
});
