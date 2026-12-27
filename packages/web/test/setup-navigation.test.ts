import { createPinia, setActivePinia } from 'pinia';
import { expect, it, vi } from 'vitest';

const sessionMock = vi.fn();
vi.mock('@/api/client', () => ({
  apiRequest: (...args: unknown[]) => sessionMock(...args),
  jsonBody: JSON.stringify,
}));

it.each([
  ['/', true, '/setup'],
  ['/', false, '/'],
  ['/alice', true, '/alice'],
  ['/register', true, '/setup'],
] as const)('resolves %s with setupRequired=%s to %s', async (path, setupRequired, expected) => {
  vi.resetModules();
  setActivePinia(createPinia());
  sessionMock.mockResolvedValue({ user: null, setupRequired, authenticated: false });
  const { router } = await import('../src/router/index');
  await router.push(path);
  expect(router.currentRoute.value.path).toBe(expected);
});
