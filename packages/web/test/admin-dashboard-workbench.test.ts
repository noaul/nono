import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AdminLayout from '../src/components/AdminLayout.vue';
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

describe('admin dashboard workbench', () => {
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
          path: '/admin',
          component: { template: '<router-view />' },
          children: [
            { path: '', component: { template: '<div>overview</div>' } },
            { path: 'site', component: page },
            { path: 'notabs', component: { template: '<div>notabs</div>' } },
            { path: 'folders', component: page },
            { path: 'links', component: page },
            { path: 'automation', component: page },
            { path: 'llm', component: page },
            { path: 'tokens', component: page },
            { path: 'account', component: page },
          ],
        },
      ],
    });
    await router.push('/admin/notabs');
    await router.isReady();

    const wrapper = mount(AdminLayout, {
      global: { plugins: [router] },
    });
    await flushPromises();

    const overview = wrapper.findAll('.nav-button').find((link) => link.text().includes('总览'));
    const contentManagement = wrapper.findAll('.nav-button').find((link) => link.text().includes('内容管理'));
    expect(overview?.classes()).not.toContain('router-link-active');
    expect(contentManagement?.classes()).toContain('router-link-active');
    wrapper.unmount();
  });

  it('renders a compact admin dashboard with prioritised actionable cards, deep links, and grouped tools', async () => {
    useAuthStore().user = { id: 1, username: 'admin', role: 'admin' } as never;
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
          nostar: ok({ unreadReleases: 3 }),
          backup: ok({ enabled: true, lastSuccessAt: '2026-10-01T19:00:00.000Z', lastFailureAt: null, lastError: null }),
          nomoney: ok({
            due: { buckets: { overdue: 1, today: 0, week: 2, month: 0 }, next: [{ name: '主卡', daysLeft: -2 }] },
          }),
        };
      }
      throw new Error(`Unexpected request: ${path}`);
    });

    const wrapper = mountDashboard();
    await flushPromises();

    expect(wrapper.find('.dashboard-hero').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('运营中枢');
    expect(wrapper.find('.dashboard-overview-header').exists()).toBe(true);
    expect(wrapper.findAll('.ops-metric-card')).toHaveLength(4);
    expect(wrapper.findAll('.ops-metric-card strong').map((metric) => metric.text())).toEqual(['1', '2', '6', '1']);
    expect(wrapper.findAll('.dashboard-primary-action')).toHaveLength(4);
    expect(wrapper.findAll('.dashboard-tool-link')).toHaveLength(7);
    expect(wrapper.find('.dashboard-shortcuts-panel').exists()).toBe(false);
    expect(wrapper.find('.dashboard-shortcut-grid').exists()).toBe(false);

    // Actionable cards are sorted by urgency: critical (nomoney) -> warning (bookmarks, notifications) -> info (nostar) -> ok (backup).
    const attentionCards = wrapper.findAll('.dashboard-attention-card');
    expect(attentionCards.map((card) => card.attributes('data-card-id'))).toEqual([
      'nomoney',
      'bookmarks',
      'notifications',
      'nostar',
      'backup',
    ]);
    expect(attentionCards[0].attributes('href')).toBe('/nomoney/dashboard?due=overdue');
    // Only broken + timeout with check enabled count as issues (2, not disabled/redirected/restricted/unchecked).
    expect(attentionCards[1].attributes('href')).toBe('/admin/links?health=issues#bookmark-tools');
    expect(attentionCards[1].text()).toContain('2 项异常');
    expect(attentionCards[2].attributes('href')).toBe('/admin/notifications');
    expect(attentionCards[3].attributes('href')).toBe('/nostar/?view=releases&show=unread');
    expect(attentionCards[4].attributes('href')).toBe('/nodesk/?settings=backups');

    // Switching to pending view hides the all-clear backup card and keeps the 4 actionable cards.
    const pendingTab = wrapper.findAll('.dashboard-filter-tab')[0];
    await pendingTab.trigger('click');
    expect(wrapper.findAll('.dashboard-attention-card').map((card) => card.attributes('data-card-id'))).toEqual([
      'nomoney',
      'bookmarks',
      'notifications',
      'nostar',
    ]);

    const destinations = wrapper.findAll('.dashboard-primary-action, .dashboard-tool-link').map((link) => link.attributes('href'));
    expect(destinations).toEqual(expect.arrayContaining([
      '/admin/links#new-bookmark',
      '/admin/import',
      '/admin/notabs',
      '/admin/links#folder-management',
      '/admin/links#bookmark-tools',
      '/admin/account#llm',
      '/admin/account#api-tokens',
      '/admin/notifications',
      '/nodesk',
      '/nomoney',
    ]));
    wrapper.unmount();
  });

  it('keeps non-admin accounts off /api/admin/overview and hides NoMoney private data while showing bookmark issues', async () => {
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
      throw new Error(`Forbidden request for non-admin: ${path}`);
    });

    const wrapper = mountDashboard();
    await flushPromises();

    expect(apiRequest.mock.calls.map(([path]) => path)).toEqual(['/api/admin/folders', '/api/admin/links']);
    const destinations = wrapper.findAll('.dashboard-tool-link').map((link) => link.attributes('href'));
    expect(destinations).toContain('/nodesk');
    expect(destinations).not.toContain('/nomoney');

    const attentionCards = wrapper.findAll('.dashboard-attention-card');
    expect(attentionCards).toHaveLength(1);
    expect(attentionCards[0].attributes('data-card-id')).toBe('bookmarks');
    expect(attentionCards[0].attributes('href')).toBe('/admin/links#bookmark-tools');
    // Unchecked bookmarks must be explicitly noted and never described as normal/reachable.
    expect(attentionCards[0].text()).toContain('1 个未检测');
    expect(attentionCards[0].text()).not.toContain('均可访问');
    expect(wrapper.text()).not.toContain('NoMoney');
    wrapper.unmount();
  });

  it('routes NoMoney to the most urgent non-empty due bucket and uses base paths when empty', async () => {
    useAuthStore().user = { id: 1, username: 'admin', role: 'admin' } as never;
    const cases = [
      { buckets: { overdue: 0, today: 1, week: 2, month: 3 }, expectedHref: '/nomoney/dashboard?due=today', unread: 2, nostarHref: '/nostar/?view=releases&show=unread' },
      { buckets: { overdue: 0, today: 0, week: 2, month: 3 }, expectedHref: '/nomoney/dashboard?due=week', unread: 0, nostarHref: '/nostar/' },
      { buckets: { overdue: 0, today: 0, week: 0, month: 1 }, expectedHref: '/nomoney/dashboard?due=month', unread: 0, nostarHref: '/nostar/' },
      { buckets: { overdue: 0, today: 0, week: 0, month: 0 }, expectedHref: '/nomoney/dashboard', unread: 0, nostarHref: '/nostar/' },
    ];

    for (const scenario of cases) {
      apiRequest.mockReset();
      apiRequest.mockImplementation(async (path: string) => {
        if (path === '/api/admin/folders') return [];
        if (path === '/api/admin/links') return [];
        if (path === '/api/admin/overview') {
          return {
            notifications: ok({ unread: 0, urgent: 0 }),
            links: ok({ total: 0, broken: 0 }),
            nostar: ok({ unreadReleases: scenario.unread }),
            backup: ok({ enabled: true, lastSuccessAt: '2026-10-01T19:00:00.000Z', lastFailureAt: null }),
            nomoney: ok({ due: { buckets: scenario.buckets, next: [] } }),
          };
        }
        throw new Error(`Unexpected: ${path}`);
      });

      const wrapper = mountDashboard();
      await flushPromises();
      expect(wrapper.find('[data-card-id="nomoney"]').attributes('href')).toBe(scenario.expectedHref);
      expect(wrapper.find('[data-card-id="nostar"]').attributes('href')).toBe(scenario.nostarHref);
      wrapper.unmount();
    }
  });

  it('separates loading, zero, and independent degradation states and ignores stale refresh responses', async () => {
    useAuthStore().user = { id: 1, username: 'admin', role: 'admin' } as never;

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
          notifications: ok({ unread: 0, urgent: 0 }),
          links: ok({ total: 1, broken: 1 }),
          nostar: ok({ unreadReleases: 0 }),
          backup: ok({ enabled: true, lastSuccessAt: '2026-10-02T01:00:00.000Z', lastFailureAt: null }),
          nomoney: { state: 'unavailable', error: 'nomoney offline' },
        });
      }
      return Promise.reject(new Error(`Unexpected: ${path}`));
    });

    const wrapper = mountDashboard();
    // While requests are still pending, metrics must show loading placeholder rather than 0.
    expect(wrapper.findAll('.ops-metric-card strong').every((el) => el.text() === '…')).toBe(true);

    await flushPromises();
    expect(wrapper.findAll('.ops-metric-card strong').map((metric) => metric.text())).toEqual(['—', '—', '1', '—']);
    expect(wrapper.find('[data-card-id="nomoney"]').attributes('data-status')).toBe('loading');
    expect(wrapper.find('[data-card-id="bookmarks"]').attributes('data-status')).toBe('ready');

    // Trigger a second refresh before the first overview resolves.
    await wrapper.find('.dashboard-refresh-btn').trigger('click');
    await flushPromises();

    // Folders failed independently -> metric shows '—' (not '0'); links succeeded -> '1'.
    expect(wrapper.findAll('.ops-metric-card strong').map((metric) => metric.text())).toEqual(['—', '—', '1', '—']);
    // NoMoney failed independently while NoStar & bookmarks remain usable.
    const nomoneyCard = wrapper.find('[data-card-id="nomoney"]');
    expect(nomoneyCard.attributes('data-status')).toBe('unavailable');
    expect(nomoneyCard.text()).toContain('读取失败');
    expect(wrapper.find('[data-card-id="bookmarks"]').attributes('href')).toBe('/admin/links?health=issues#bookmark-tools');
    expect(wrapper.find('[data-card-id="nostar"]').attributes('data-status')).toBe('ready');

    // Now resolve the older first overview with different data: it must be ignored (no race overwrite).
    resolveInitialOverview({
      generatedAt: '2026-10-01T00:00:00.000Z',
      notifications: ok({ unread: 99, urgent: 9 }),
      links: ok({ total: 1, broken: 1 }),
      nostar: ok({ unreadReleases: 88 }),
      backup: ok({ enabled: false }),
      nomoney: ok({ due: { buckets: { overdue: 9 }, next: [] } }),
    });
    await flushPromises();

    expect(wrapper.find('[data-card-id="nomoney"]').attributes('data-status')).toBe('unavailable');
    expect(wrapper.find('[data-card-id="nostar"]').text()).not.toContain('88');
    wrapper.unmount();
  });
});
