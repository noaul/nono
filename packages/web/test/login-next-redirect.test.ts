import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sessionMock = vi.fn();

vi.mock('@/api/client', () => ({
  apiRequest: (...args: unknown[]) => sessionMock(...args),
  jsonBody: (value: unknown) => JSON.stringify(value),
}));

describe('visiting /login while signed in', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.resetModules();
    sessionMock.mockReset();
    sessionMock.mockResolvedValue({
      authenticated: true,
      setupRequired: false,
      user: { id: 1, username: 'admin', role: 'admin', isOwner: true },
    });
  });

  it('goes to a SPA next path instead of /dashboard', async () => {
    const { router } = await import('../src/router/index');
    await router.push('/login?next=%2Fdashboard%2Flinks');
    expect(router.currentRoute.value.fullPath).toBe('/dashboard/links');
  });

  it('leaves the SPA for document paths such as /nodesk/', async () => {
    const replace = vi.fn();
    vi.stubGlobal('location', { ...window.location, replace });
    const { router } = await import('../src/router/index');
    await router.push('/login?next=%2Fnodesk%2F');
    expect(replace).toHaveBeenCalledWith('/nodesk/');
    vi.unstubAllGlobals();
  });

  it('ignores unsafe next values and falls back to /dashboard', async () => {
    const { router } = await import('../src/router/index');
    await router.push('/login?next=%2F%2Fevil.example');
    expect(router.currentRoute.value.path).toBe('/dashboard');
  });

  it('prevents regular users from being redirected to /admin via ?next=', async () => {
    sessionMock.mockResolvedValue({
      authenticated: true,
      setupRequired: false,
      user: { id: 2, username: 'alice', role: 'user', isOwner: false, platformPermissions: [] },
    });
    const { router } = await import('../src/router/index');
    await router.push('/login?next=%2Fadmin%2Fusers');
    expect(router.currentRoute.value.path).toBe('/dashboard');
  });
});
