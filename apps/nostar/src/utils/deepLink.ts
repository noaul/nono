import type { AppState } from '../types';

type View = AppState['currentView'];
type ShowMode = AppState['releaseShowMode'];

const VIEWS: readonly View[] = ['repositories', 'gists', 'releases', 'forks', 'subscription', 'settings'];
const SHOW_MODES: readonly ShowMode[] = ['all', 'unread'];

export interface NoStarDeepLink {
  view: View;
  /** Only set for the release view; other views have no list mode to choose. */
  releaseShowMode?: ShowMode;
}

/**
 * Reads `?view=…&show=…` links such as `/nostar/?view=releases&show=unread`.
 * An unknown view makes the whole link a no-op; `show` is honoured only for releases,
 * so unrelated or malformed parameters never overwrite saved preferences.
 */
export function parseDeepLink(search: string): NoStarDeepLink | null {
  const params = new URLSearchParams(search);
  const view = params.get('view');
  if (!view || !(VIEWS as readonly string[]).includes(view)) return null;
  const link: NoStarDeepLink = { view: view as View };
  const show = params.get('show');
  if (view === 'releases' && show && (SHOW_MODES as readonly string[]).includes(show)) {
    link.releaseShowMode = show as ShowMode;
  }
  return link;
}

/** Returns the URL without the parameters the deep link consumed, or null when nothing changes. */
export function stripDeepLinkParams(href: string): string | null {
  const url = new URL(href);
  const link = parseDeepLink(url.search);
  if (!link) return null;
  url.searchParams.delete('view');
  if (link.view === 'releases') url.searchParams.delete('show');
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Login return path that keeps a deep link, limited to NoStar's own route. */
export function nostarReturnPath(search: string): string {
  const link = parseDeepLink(search);
  if (!link) return '/nostar/';
  const params = new URLSearchParams({ view: link.view });
  if (link.releaseShowMode) params.set('show', link.releaseShowMode);
  return `/nostar/?${params.toString()}`;
}
