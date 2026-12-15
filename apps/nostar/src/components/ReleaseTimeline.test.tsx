import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReleaseTimeline } from './ReleaseTimeline';
import { useAppStore } from '../store/useAppStore';
import { createRelease, createReleaseAsset } from '../test/releaseFixtures';
import { createCustomReleaseRepository, CUSTOM_RELEASE_SOURCE_ID } from '../utils/releaseSources';
import { GitHubApiService } from '../services/githubApi';
import type { AssetFilter } from '../types';

vi.unmock('../store/useAppStore');
vi.mock('../hooks/useDialog', () => ({ useDialog: () => ({ toast: vi.fn(), confirm: vi.fn() }) }));

describe('release filter and refresh behavior', () => {
  beforeEach(() => {
    useAppStore.setState({
      releases: [createRelease({ name: 'app' })], readReleases: new Set([1]),
      repositories: [], releaseSubscriptions: new Set(), githubToken: 'test', language: 'en',
      releaseSourceSettings: { enabledSourceIds: [CUSTOM_RELEASE_SOURCE_ID], watchCustomReleaseRepos: [], customReleaseRepos: [createCustomReleaseRepository('owner/app')!] },
      releaseSelectedFilters: ['custom'], releaseShowMode: 'all', releaseLatestMode: 'all',
      releaseViewMode: 'timeline', releaseSearchQuery: '', releaseIsRefreshing: false,
      assetFilters: [{ id: 'custom', name: 'Test', keywords: ['linux'] }],
    });
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  const setFilter = (rules: Partial<AssetFilter>) => {
    useAppStore.setState({ assetFilters: [{ id: 'custom', name: 'Test', keywords: [], ...rules }] });
  };

  it('excludes a repository before its always-include and keyword rules', () => {
    setFilter({ keywords: ['linux'], includeRepos: ['OWNER/APP'], alwaysExcludeRepos: ['owner/app'] });
    render(<ReleaseTimeline />);
    expect(screen.queryByRole('heading', { name: 'app' })).not.toBeInTheDocument();
  });

  it('always includes a repository with no matching assets', () => {
    setFilter({ keywords: ['windows'], includeRepos: ['OWNER/APP'] });
    render(<ReleaseTimeline />);
    expect(screen.getByRole('heading', { name: 'app' })).toBeInTheDocument();
  });

  it('hides releases whose real assets all hit the blacklist despite generated archives', () => {
    setFilter({ excludeKeywords: ['linux'] });
    render(<ReleaseTimeline />);
    expect(screen.queryByRole('heading', { name: 'app' })).not.toBeInTheDocument();
  });

  it('does not let automatic source archive extensions match every release', () => {
    setFilter({ keywords: ['zip'] });
    useAppStore.setState({ releases: [createRelease({ name: 'Release fixture', assets: [createReleaseAsset({ name: 'app.whl' })] })] });
    render(<ReleaseTimeline />);
    expect(screen.queryByRole('heading', { name: 'app' })).not.toBeInTheDocument();
  });

  it('applies edited preset filters instead of also applying the original preset', () => {
    useAppStore.setState({ releaseSelectedFilters: ['preset-linux'], assetFilters: [{ id: 'preset-linux', name: 'Linux', keywords: ['linux'], excludeKeywords: ['zip'] } as AssetFilter] });
    render(<ReleaseTimeline />);
    expect(screen.queryByRole('heading', { name: 'app' })).not.toBeInTheDocument();
  });

  it('displays only the union of links contributed by matching filters', () => {
    useAppStore.setState({
      releases: [createRelease({ assets: [createReleaseAsset(), createReleaseAsset({ id: 101, name: 'app-linux-debug.zip' })], body: '[Windows download](https://example.com/app.exe)' })],
      releaseSelectedFilters: ['linux', 'windows', 'excluded', 'empty'],
      assetFilters: [
        { id: 'linux', name: 'Linux', keywords: ['linux'], excludeKeywords: ['debug'] },
        { id: 'windows', name: 'Windows', keywords: ['windows'] },
        { id: 'excluded', name: 'Excluded', keywords: ['source'], alwaysExcludeRepos: ['owner/app'] },
        { id: 'empty', name: 'Empty', keywords: [] },
      ],
    });
    render(<ReleaseTimeline />);
    fireEvent.click(screen.getByRole('button', { name: 'Show Assets' }));
    expect(screen.getByRole('link', { name: /app-linux.zip/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Windows download' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /debug/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Source code/ })).not.toBeInTheDocument();
  });

  it('allows another selected filter to include a repository excluded by one filter', () => {
    useAppStore.setState({
      releaseSelectedFilters: ['excluded', 'included'],
      assetFilters: [
        { id: 'excluded', name: 'Excluded', keywords: ['linux'], alwaysExcludeRepos: ['owner/app'] },
        { id: 'included', name: 'Included', keywords: [], includeRepos: ['owner/app'] },
      ],
    });
    render(<ReleaseTimeline />);
    expect(screen.getByRole('heading', { name: 'app' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show Assets' }));
    expect(screen.getAllByRole('link', { name: /Source code/ })).toHaveLength(2);
  });

  it('updates existing content from the fetched first page even with no new releases', async () => {
    useAppStore.setState({ releaseSelectedFilters: [] });
    vi.spyOn(GitHubApiService.prototype, 'getMultipleRepositoryReleases').mockResolvedValue({
      releases: [], failedRepos: [], latestReleases: [createRelease({ name: 'Release fixture', body: 'New release notes' })],
    });
    render(<ReleaseTimeline />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[0]);
    await waitFor(() => expect(useAppStore.getState().releases[0].body).toBe('New release notes'));
    expect(useAppStore.getState().readReleases.has(1)).toBe(false);
  });
});

describe('release unread reading', () => {
  const repoB = { id: 20, full_name: 'owner/lib', name: 'lib' };
  beforeEach(() => {
    useAppStore.setState({
      releases: [
        createRelease({ id: 1, tag_name: 'v1', published_at: '2026-01-01T00:00:00Z' }),
        createRelease({ id: 2, tag_name: 'v2', published_at: '2026-02-01T00:00:00Z' }),
        createRelease({ id: 3, tag_name: 'v0.9', repository: repoB, html_url: 'https://github.com/owner/lib/releases/tag/v0.9' }),
      ],
      readReleases: new Set([1]),
      repositories: [], releaseSubscriptions: new Set(), githubToken: 'test', language: 'en',
      releaseSourceSettings: {
        enabledSourceIds: [CUSTOM_RELEASE_SOURCE_ID], watchCustomReleaseRepos: [],
        customReleaseRepos: [createCustomReleaseRepository('owner/app')!, createCustomReleaseRepository('owner/lib')!],
      },
      releaseSelectedFilters: [], releaseShowMode: 'unread', releaseLatestMode: 'all',
      releaseViewMode: 'timeline', releaseSearchQuery: '', releaseIsRefreshing: false,
      includePreRelease: true, assetFilters: [],
    });
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  const tags = () => screen.queryAllByText(/^v[\d.]+$/).map(node => node.textContent);
  const modeButton = (name: RegExp) => within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name });

  it('lists only unread releases with counts on the all/unread switch', () => {
    render(<ReleaseTimeline />);
    expect(tags().sort()).toEqual(['v0.9', 'v2']);
    expect(modeButton(/^Unread/)).toHaveAttribute('aria-pressed', 'true');
    expect(modeButton(/^Unread/)).toHaveTextContent('2');
    expect(modeButton(/^All/)).toHaveTextContent('3');
    expect(screen.getByTestId('release-unread-total')).toHaveTextContent('2 unread');
  });

  it('switches between all and unread by hand without touching read state or source preferences', () => {
    const before = useAppStore.getState();
    render(<ReleaseTimeline />);
    fireEvent.click(modeButton(/^All/));
    expect(useAppStore.getState().releaseShowMode).toBe('all');
    expect(tags().sort()).toEqual(['v0.9', 'v1', 'v2']);
    fireEvent.click(modeButton(/^Unread/));
    expect(useAppStore.getState().releaseShowMode).toBe('unread');
    const after = useAppStore.getState();
    expect([...after.readReleases]).toEqual([1]);
    expect(after.includePreRelease).toBe(true);
    expect(after.releaseSourceSettings).toBe(before.releaseSourceSettings);
  });

  it('keeps a release read here on screen until the list mode changes', () => {
    render(<ReleaseTimeline />);
    fireEvent.click(screen.getByText('v2'));
    expect(useAppStore.getState().readReleases.has(2)).toBe(true);
    expect(tags().sort()).toEqual(['v0.9', 'v2']);
    expect(modeButton(/^Unread/)).toHaveTextContent('1');
    fireEvent.click(modeButton(/^All/));
    fireEvent.click(modeButton(/^Unread/));
    expect(tags()).toEqual(['v0.9']);
  });

  it('does not mark a release read when text in it is selected', () => {
    const selection = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'v2' } as Selection);
    render(<ReleaseTimeline />);
    fireEvent.click(screen.getByText('v2'));
    expect(useAppStore.getState().readReleases.has(2)).toBe(false);
    selection.mockRestore();
  });

  it('drops releases read elsewhere, such as by a backend sync after mounting', () => {
    render(<ReleaseTimeline />);
    act(() => useAppStore.setState({ readReleases: new Set([1, 3]) }));
    expect(tags()).toEqual(['v2']);
  });

  it('shows releases that arrive after mounting while in unread mode', () => {
    render(<ReleaseTimeline />);
    act(() => useAppStore.setState(state => ({ releases: [...state.releases, createRelease({ id: 4, tag_name: 'v3', published_at: '2026-03-01T00:00:00Z' })] })));
    expect(tags().sort()).toEqual(['v0.9', 'v2', 'v3']);
  });

  it('explains unread releases hidden by search and clears it on request', () => {
    useAppStore.setState({ releaseSearchQuery: 'nothing-matches' });
    render(<ReleaseTimeline />);
    expect(screen.getByTestId('release-filter-feedback')).toHaveTextContent('2 more unread hidden by these filters');
    expect(screen.getByTestId('release-empty-state')).toHaveTextContent('No unread releases match these filters');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    expect(useAppStore.getState().releaseSearchQuery).toBe('');
    expect(tags().sort()).toEqual(['v0.9', 'v2']);
    expect(screen.queryByTestId('release-filter-feedback')).not.toBeInTheDocument();
  });

  it('removes a single filter chip without clearing the others', () => {
    useAppStore.setState({ releaseSearchQuery: 'v', releaseLatestMode: 'latest', releaseSelectedFilters: ['x'], assetFilters: [{ id: 'x', name: 'X', keywords: [] }] });
    render(<ReleaseTimeline />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove filter: latest version per repository' }));
    const state = useAppStore.getState();
    expect(state.releaseLatestMode).toBe('all');
    expect(state.releaseSearchQuery).toBe('v');
    expect(state.releaseSelectedFilters).toEqual(['x']);
  });

  it('counts older unread versions hidden by latest-only mode', () => {
    useAppStore.setState({ readReleases: new Set([2]), releaseLatestMode: 'latest' });
    render(<ReleaseTimeline />);
    expect(tags()).toEqual(['v0.9']);
    expect(screen.getByTestId('release-filter-feedback')).toHaveTextContent('1 more unread hidden by these filters');
  });

  it('shows an all-caught-up state that leads back to all releases', () => {
    useAppStore.setState({ readReleases: new Set([1, 2, 3]) });
    render(<ReleaseTimeline />);
    expect(screen.getByTestId('release-empty-state')).toHaveTextContent('You are all caught up');
    expect(screen.getByTestId('release-unread-total')).toHaveTextContent('All read');
    fireEvent.click(screen.getByRole('button', { name: 'Show all releases' }));
    expect(useAppStore.getState().releaseShowMode).toBe('all');
    expect(tags().sort()).toEqual(['v0.9', 'v1', 'v2']);
  });

  it('respects the pre-release preference when counting unread', () => {
    useAppStore.setState({
      includePreRelease: false,
      releases: [...useAppStore.getState().releases, createRelease({ id: 5, tag_name: 'v4', prerelease: true, published_at: '2026-04-01T00:00:00Z' })],
    });
    render(<ReleaseTimeline />);
    expect(tags().sort()).toEqual(['v0.9', 'v2']);
    expect(useAppStore.getState().includePreRelease).toBe(false);
  });

  it('shows per-repository unread counts in the repository view', () => {
    useAppStore.setState({ releaseViewMode: 'repository', releaseShowMode: 'all' });
    render(<ReleaseTimeline />);
    const header = screen.getByRole('heading', { level: 3, name: 'app' }).closest('button')!;
    expect(header).toHaveTextContent('1 unread');
    expect(header).toHaveAttribute('aria-expanded', 'false');
  });
});
