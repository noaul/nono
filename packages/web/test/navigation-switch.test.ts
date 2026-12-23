import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import NavigationPage from '../src/views/NavigationPage.vue';
import { useAuthStore } from '../src/stores/auth';
import { useNavigationStore } from '../src/stores/navigation';

const apiRequest = vi.fn();

vi.mock('@/api/client', () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
  buildSearchUrl: (query: string) => `https://www.google.com/search?q=${encodeURIComponent(query)}`,
  jsonBody: (value: unknown) => JSON.stringify(value),
}));

function payloadFor(username: string, space: { id: number; name: string; slug: string }, folders: unknown[] = []) {
  return {
    site: {
      id: space.id,
      userId: username === 'alice' ? 1 : 2,
      name: `${username} - ${space.name}`,
      description: '',
      slug: username,
      backgroundColor: '#090a0f',
      fontColor: '#ffffff',
      searchUrlTemplate: 'https://www.google.com/search?q={query}',
      localSearchFirst: true,
      settings: {},
    },
    space: { ...space, visibility: 'public' as const },
    spaces: [
      { id: 1, name: 'Default', slug: '1', visibility: 'public' as const, path: `/${username}/1` },
      { id: 2, name: 'Work', slug: 'work', visibility: 'public' as const, path: `/${username}/work` },
    ],
    folders,
    access: { required: false, unlocked: true },
  };
}

describe('navigation switching and public space routing', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    apiRequest.mockReset();
  });

  it('clears old payload immediately when switching users or spaces and drops late responses', async () => {
    let resolveAlice!: (value: unknown) => void;
    apiRequest
      .mockImplementationOnce(() => new Promise((resolve) => { resolveAlice = resolve; }))
      .mockResolvedValueOnce(payloadFor('bob', { id: 2, name: 'Bob Space', slug: '1' }));

    const store = useNavigationStore();
    const first = store.load('alice', '', false, '1');
    const second = store.load('bob', '', false, '1');
    await second;
    expect(store.payload?.site.name).toBe('bob - Bob Space');

    // Resolve the stale Alice request afterwards: it must NOT overwrite Bob's payload.
    resolveAlice(payloadFor('alice', { id: 1, name: 'Alice Secret', slug: '1' }));
    await first;
    expect(store.payload?.site.name).toBe('bob - Bob Space');
    expect(apiRequest).toHaveBeenNthCalledWith(1, '/api/navigation/alice?space=1');
    expect(apiRequest).toHaveBeenNthCalledWith(2, '/api/navigation/bob?space=1');
  });

  it('shortens old owner links while retaining the query and hash for an unlisted space', async () => {
    const work = payloadFor('nono', { id: 20, name: 'Work', slug: 'work' });
    apiRequest.mockResolvedValue({ ...work, space: { ...work.space, path: '/work' }, spaces: [] });
    const pinia = createPinia();
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/:username/:spaceSlug', component: NavigationPage },
        { path: '/:username', component: NavigationPage },
      ],
    });
    await router.push('/nono/work?view=all#links');
    const wrapper = mount(NavigationPage, { global: { plugins: [pinia, router] } });
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/work?view=all#links');
    expect(apiRequest).toHaveBeenCalledWith('/api/navigation/nono?space=work');
    expect(apiRequest).toHaveBeenCalledWith('/api/navigation/work');
    wrapper.unmount();
  });

  it('renders the public space switcher, navigates to fixed space URLs, and shows owner-only blank-space actions', async () => {
    apiRequest.mockImplementation(async (url: string) => {
      if (url === '/api/navigation/alice?space=1' || url === '/api/navigation/alice') {
        return payloadFor('alice', { id: 1, name: 'Default', slug: '1' }, [
          { id: 10, userId: 1, parentId: null, name: 'Tab', sortOrder: 1, links: [] },
          { id: 11, userId: 1, parentId: 10, name: 'Links', sortOrder: 1, links: [{ id: 101, folderId: 11, name: 'Example', url: 'https://example.com', sortOrder: 1 }] },
        ]);
      }
      if (url === '/api/navigation/alice?space=work') {
        return payloadFor('alice', { id: 2, name: 'Work', slug: 'work' }, []);
      }
      throw new Error(`Unexpected: ${url}`);
    });

    const pinia = createPinia();
    setActivePinia(pinia);
    useAuthStore().user = { id: 1, username: 'alice', email: 'alice@example.test', displayName: 'Alice', role: 'user' };
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/:username/:spaceSlug', component: NavigationPage },
        { path: '/:username', component: NavigationPage },
      ],
    });
    await router.push('/alice/1');
    await router.isReady();

    const wrapper = mount(NavigationPage, { global: { plugins: [pinia, router] } });
    await flushPromises();

    expect(wrapper.get('[data-testid="public-space-trigger"]').text()).toContain('Default');
    await wrapper.get('[data-testid="public-space-trigger"]').trigger('click');
    await wrapper.get('[data-testid="public-space-option-work"]').trigger('click');
    await flushPromises();

    expect(router.currentRoute.value.path).toBe('/alice/work');
    expect(wrapper.get('[data-testid="public-space-trigger"]').text()).toContain('Work');
    expect(wrapper.find('[data-testid="public-space-empty"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
