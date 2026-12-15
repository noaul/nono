import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import App from './App';
import { useAppStore } from './store/useAppStore';

vi.unmock('./store/useAppStore');
vi.mock('./services/backendAdapter', () => ({ backend: { init: vi.fn(async () => undefined), isAvailable: false } }));
vi.mock('./services/autoSync', () => ({
  restoreServerManagedToken: vi.fn(), syncFromBackend: vi.fn(), startAutoSync: vi.fn(), stopAutoSync: vi.fn(),
}));
vi.mock('./services/storageScope', async (importOriginal) => ({
  ...await importOriginal<typeof import('./services/storageScope')>(),
  getStorageScope: () => '1',
  setStorageScope: vi.fn(() => false),
}));
vi.mock('./components/AppShell', () => ({ AppShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock('./components/BackToTop', () => ({ BackToTop: () => null }));
vi.mock('./components/DebugModeIndicator', () => ({ DebugModeIndicator: () => null }));
vi.mock('./views/RepositoriesView', () => ({ default: () => <p>repositories view</p> }));
vi.mock('./components/ReleaseTimeline', async () => {
  const { useAppStore: store } = await vi.importActual<typeof import('./store/useAppStore')>('./store/useAppStore');
  return { ReleaseTimeline: () => <p>releases view: {store(state => state.releaseShowMode)}</p> };
});

const sessionResponse = (authenticated: boolean) => ({
  ok: true, json: async () => ({ data: { authenticated, user: { id: 1 } } }),
});

describe('App deep links', () => {
  let replace: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.history.replaceState(null, '', '/nostar/?view=releases&show=unread');
    replace = vi.fn();
    // jsdom cannot navigate; record redirects and read everything else from the live document URL.
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      get href() { return document.URL; },
      get search() { return new URL(document.URL).search; },
      replace,
      reload: vi.fn(),
    } as unknown as Location);
    vi.mocked(window.fetch).mockResolvedValue(sessionResponse(true) as Response);
    useAppStore.setState({
      hasHydrated: false, isAuthenticated: true, currentView: 'repositories', releaseShowMode: 'all',
      includePreRelease: false, readReleases: new Set([7]),
    });
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('applies the unread release link only after the store has loaded, then clears it from the URL', async () => {
    render(<App />);
    // Let the session request settle first so the store is the last thing to become ready.
    await waitFor(() => expect(window.fetch).toHaveBeenCalled());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(useAppStore.getState().currentView).toBe('repositories');
    expect(new URL(document.URL).search).toBe('?view=releases&show=unread');

    // Rehydration restores the saved preferences; the link must win over them, not the other way round.
    act(() => useAppStore.setState({ hasHydrated: true, currentView: 'gists', releaseShowMode: 'all' }));
    expect(await screen.findByText('releases view: unread')).toBeInTheDocument();
    const state = useAppStore.getState();
    expect(state.includePreRelease).toBe(false);
    expect([...state.readReleases]).toEqual([7]);
    expect(new URL(document.URL).search).toBe('');
  });

  it('lets the user switch back by hand without the link reapplying', async () => {
    useAppStore.setState({ hasHydrated: true });
    render(<App />);
    expect(await screen.findByText('releases view: unread')).toBeInTheDocument();
    act(() => useAppStore.getState().setReleaseShowMode('all'));
    expect(await screen.findByText('releases view: all')).toBeInTheDocument();
    act(() => useAppStore.setState({ hasHydrated: false }));
    act(() => useAppStore.setState({ hasHydrated: true }));
    expect(useAppStore.getState().releaseShowMode).toBe('all');
  });

  it('switches view but keeps the saved list mode when show is invalid', async () => {
    window.history.replaceState(null, '', '/nostar/?view=releases&show=everything&keep=1');
    useAppStore.setState({ hasHydrated: true });
    render(<App />);
    expect(await screen.findByText('releases view: all')).toBeInTheDocument();
    expect(new URL(document.URL).search).toBe('?keep=1');
  });

  it('leaves preferences alone for unrelated or unknown parameters', async () => {
    window.history.replaceState(null, '', '/nostar/?show=unread&view=nowhere');
    useAppStore.setState({ hasHydrated: true });
    render(<App />);
    expect(await screen.findByText('repositories view')).toBeInTheDocument();
    expect(useAppStore.getState().releaseShowMode).toBe('all');
  });

  it('keeps the link through the NoNo login redirect', async () => {
    vi.mocked(window.fetch).mockResolvedValue(sessionResponse(false) as Response);
    render(<App />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith(`/login?next=${encodeURIComponent('/nostar/?view=releases&show=unread')}`));
    expect(useAppStore.getState().currentView).toBe('repositories');
  });
});
