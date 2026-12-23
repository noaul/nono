import { describe, expect, it } from 'vitest';
import { getNavigationEntries } from '../src/utils/navigationEntries';
import { scopesForProfile } from '../src/utils/tokenScopes';

describe('retired application navigation', () => {
  it('offers no retired standalone application shortcuts by default', () => {
    expect(getNavigationEntries(null)).toEqual([]);
  });

  it('drops saved shortcuts to retired apps (Yumi, NoMoney, NoStar, Clipper)', () => {
    expect(getNavigationEntries({ navigationEntriesVersion: 6, navigationEntries: [
      { id: 'yumi', label: 'Yumi', url: '/yumi' },
      { id: 'yumi-domains', label: 'Domains', url: '/yumi/domains?edit=1' },
      { id: 'nomoney', label: 'NoMoney', url: '/nomoney' },
      { id: 'nostar', label: 'NoStar', url: '/nostar/' },
      { id: 'clipper', label: 'Clipper', url: '/clipper' },
      { id: 'status', label: 'Status', url: '/status' },
    ] }).map(entry => entry.url)).toEqual(['/status']);
  });

  it('removes persisted clipping entries without discarding custom bookmark navigation', () => {
    expect(getNavigationEntries({ navigationEntriesVersion: 6, navigationEntries: [
      { id: 'clipper', label: 'Clipper', url: '/clipper' },
      { id: 'old-reading', label: 'Reading', url: '/clipper/?clip=8' },
      { id: 'bookmarks', label: 'Bookmarks', url: '/' },
    ] }).map(entry => entry.url)).toEqual(['/']);
  });

  it('issues bookmark and AI permissions for the extension profile', () => {
    expect(scopesForProfile('extension')).toEqual(['bookmarks:read', 'bookmarks:write', 'ai:analyze']);
  });
});
