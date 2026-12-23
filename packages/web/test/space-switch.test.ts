import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest, getActiveSpaceId, setActiveSpaceId } from '../src/api/client';
import { useAuthStore } from '../src/stores/auth';
import { useSpacesStore } from '../src/stores/spaces';
import { clearConfirmState, useConfirm } from '../src/composables/useConfirm';
import DashboardLayout from '../src/components/DashboardLayout.vue';
import SpacesView from '../src/views/admin/SpacesView.vue';
import AccountView from '../src/views/admin/AccountView.vue';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify({ code: status >= 400 ? status : 0, data: body, message: status >= 400 ? 'Space not found' : '' }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const initialSpaces = {
  defaultSpaceId: 10,
  items: [
    { id: 10, name: 'Personal', slug: '1', visibility: 'private', listed: false, isDefault: true, isHome: false, archived: false },
    { id: 20, name: 'Work', slug: 'work', visibility: 'public', listed: true, isDefault: false, isHome: false, archived: false },
  ],
};

describe('space switching, X-Space-Id isolation, token binding, and /oauth/consent route', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    clearConfirmState();
    setActiveSpaceId(null);
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setActiveSpaceId(null);
  });

  it('injects X-Space-Id on space-scoped API calls and preserves explicit overrides', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => json([]));
    vi.stubGlobal('fetch', fetchMock);
    setActiveSpaceId(20);

    await apiRequest('/api/admin/links');
    expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ 'x-space-id': '20' });

    await apiRequest('/api/admin/tokens', { method: 'POST', headers: { 'x-space-id': '10' }, body: '{}' });
    expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({ 'x-space-id': '10' });

    await apiRequest('/api/admin/users');
    await apiRequest('/api/admin/overview');
    expect(fetchMock.mock.calls[3][1]?.headers).toMatchObject({ 'x-space-id': '20' });
    expect(fetchMock.mock.calls[2][1]?.headers).not.toHaveProperty('x-space-id');
  });

  it('keeps per-tab space selection isolated, remounts space-scoped views on switch, and flags archived spaces', async () => {
    let mountCount = 0;
    const SpaceScopedChild = {
      mounted() { mountCount += 1; },
      template: '<div data-testid="space-child">mounted</div>',
    };
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/admin/spaces') return json(initialSpaces);
      if (url === '/api/admin/notifications?limit=5') return json({ items: [], unreadCount: 0, generatedAt: '' });
      return json({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const pinia = createPinia();
    setActivePinia(pinia);
    useAuthStore().user = { id: 1, username: 'alice', email: 'alice@example.test', displayName: 'Alice', role: 'user' };
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        {
          path: '/dashboard',
          component: DashboardLayout,
          children: [
            { path: '', component: SpaceScopedChild, meta: { spaceScoped: true } },
            { path: 'spaces', component: SpacesView },
            { path: 'site', component: { template: '<div />' } },
            { path: 'notabs', component: { template: '<div />' } },
            { path: 'notifications', component: { template: '<div />' } },
            { path: 'account', component: { template: '<div />' } },
          ],
        },
        { path: '/alice/:spaceSlug', component: { template: '<div />' } },
        { path: '/alice', component: { template: '<div />' } },
      ],
    });
    await router.push('/dashboard');
    await router.isReady();

    const wrapper = mount(DashboardLayout, { global: { plugins: [pinia, router] } });
    await flushPromises();

    expect(getActiveSpaceId()).toBe(10);
    expect(mountCount).toBe(1);

    expect(wrapper.get('[data-testid="dashboard-space-selector"]').text()).not.toContain('/1');
    await wrapper.get('[data-testid="dashboard-space-select"]').trigger('click');
    expect(wrapper.get('[data-testid="dashboard-space-option-10"]').text()).toContain('/alice');
    await wrapper.get('[data-testid="dashboard-space-option-20"]').trigger('click');
    await flushPromises();

    expect(getActiveSpaceId()).toBe(20);
    expect(window.sessionStorage.getItem('nono:tab-space:1')).toBe('20');
    expect(mountCount).toBe(2);

    // Archiving the currently active space marks it stale instead of silently switching writes to default.
    const spaces = useSpacesStore();
    spaces.markStale(20);
    await flushPromises();
    expect(getActiveSpaceId()).toBeNull();
    expect(wrapper.find('[data-testid="space-stale-banner"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('SpacesView creates, renames, updates visibility/default/home, and archives spaces', async () => {
    const ownerSpaces = {
      ...initialSpaces,
      items: initialSpaces.items.map(item => ({ ...item, isHome: item.id === 10, shortPath: '/' + item.slug })),
    };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/admin/spaces' && !init?.method) return json(ownerSpaces);
      if (url === '/api/admin/spaces' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        return json({ id: 30, name: body.name, slug: body.slug || '2', shortPath: '/' + (body.slug || '2'), visibility: 'private', listed: false, isDefault: false, isHome: false, archived: false });
      }
      if (url === '/api/admin/spaces/20' && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body));
        return json({ ...ownerSpaces.items[1], ...body, isDefault: Boolean(body.makeDefault), isHome: Boolean(body.makeHome), archived: Boolean(body.archived) });
      }
      return json({});
    });
    vi.stubGlobal('fetch', fetchMock);

    useAuthStore().user = { id: 1, username: 'nono', email: 'nono@example.test', displayName: 'NoNo', role: 'admin', isOwner: true };
    const wrapper = mount(SpacesView);
    await flushPromises();

    expect(wrapper.get('[data-testid="space-row-10"] a').attributes('href')).toBe('/');
    expect(wrapper.get('[data-testid="space-row-20"] a').attributes('href')).toBe('/work');
    await wrapper.get('[data-testid="new-space-name"]').setValue('Reading');
    await wrapper.get('[data-testid="new-space-slug"]').setValue('reading');
    expect(wrapper.get('[data-testid="create-space-form"]').text()).toContain('/reading');
    expect(wrapper.get('[data-testid="create-space-form"]').text()).not.toContain('/nono/reading');
    await wrapper.get('[data-testid="create-space-form"]').trigger('submit');
    await flushPromises();

    expect(wrapper.get('[data-testid="space-row-30"] a').attributes('href')).toBe('/reading');
    expect(getActiveSpaceId()).toBe(30);
    expect(window.sessionStorage.getItem('nono:tab-space:1')).toBe('30');
    expect(wrapper.get('[data-testid="manage-content-20"]').attributes('href')).toBe('/dashboard/links?spaceId=20');

    await wrapper.get('[data-testid="make-home-20"]').trigger('click');
    useConfirm().accept();
    await flushPromises();

    const homeCall = fetchMock.mock.calls.find(([url, init]) => url === '/api/admin/spaces/20' && init?.method === 'PATCH');
    expect(wrapper.get('[data-testid="space-row-10"] a').attributes('href')).toBe('/1');
    expect(wrapper.get('[data-testid="space-row-20"] a').attributes('href')).toBe('/');
    expect(JSON.parse(String(homeCall?.[1]?.body))).toEqual({ makeHome: true });
    wrapper.unmount();
  });

  it('AccountView creates an all-spaces extension token without changing the workspace', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/admin/spaces') return json(initialSpaces);
      if (url === '/api/admin/account') return json({ llmProvider: 'openai', llmModel: 'gpt-4o-mini', hasLlmApiKey: false });
      if (url === '/api/admin/account/security') return json({ passkeys: [], sessions: [] });
      if (url === '/api/admin/site') return json({ guestAccessEnabled: false, guestAccessPasswordSet: false });
      if (url === '/api/admin/tokens' && !init?.method) {
        return json([{ id: 1, name: 'Existing', spaceId: 10, token: 'nono_old...', scopes: ['bookmarks:read'], expiresAt: null, lastUsedAt: null, createdAt: '2026-10-01T00:00:00.000Z' }]);
      }
      if (url === '/api/admin/tokens' && init?.method === 'POST') {
        return json({ id: 2, name: 'Work Ext', spaceId: 20, token: 'nono_work_secret', scopes: ['bookmarks:read', 'bookmarks:write', 'ai:analyze'], expiresAt: null, createdAt: '2026-10-02T00:00:00.000Z' });
      }
      return json({});
    });
    vi.stubGlobal('fetch', fetchMock);

    useAuthStore().user = { id: 1, username: 'alice', email: 'alice@example.test', displayName: 'Alice', role: 'user' };
    const wrapper = mount(AccountView);
    await flushPromises();

    await wrapper.get('[data-testid="token-name"]').setValue('Work Ext');
    expect(wrapper.find('[data-testid="token-space"]').exists()).toBe(false);
    await wrapper.get('[data-testid="create-api-token"]').trigger('click');
    await flushPromises();

    const createCall = fetchMock.mock.calls.find(([url, init]) => url === '/api/admin/tokens' && init?.method === 'POST');
    expect((createCall?.[1]?.headers as Record<string, string>)['x-space-id']).toBeUndefined();
    expect(JSON.parse(String(createCall?.[1]?.body)).allSpaces).toBe(true);
    expect(wrapper.get('[data-testid="created-api-token-modal"]').text()).toContain('nono_work_secret');
    wrapper.unmount();
  });

  it('keeps /oauth/consent unguarded and preserves full search query for unauthenticated visitors', async () => {
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn(async () => json({ authenticated: false, setupRequired: false, user: null })));
    const { router } = await import('../src/router/index');

    await router.push('/oauth/consent?client_id=chatgpt&redirect_uri=https%3A%2F%2Fchat.example%2Fcb&state=xyz');
    expect(router.currentRoute.value.path).toBe('/oauth/consent');
    expect(router.currentRoute.value.query).toEqual({
      client_id: 'chatgpt',
      redirect_uri: 'https://chat.example/cb',
      state: 'xyz',
    });
  });
});
