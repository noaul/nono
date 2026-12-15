import { describe, expect, it } from 'vitest';
import { nostarReturnPath, parseDeepLink, stripDeepLinkParams } from './deepLink';

describe('NoStar deep links', () => {
  it('opens the unread release list', () => {
    expect(parseDeepLink('?view=releases&show=unread')).toEqual({ view: 'releases', releaseShowMode: 'unread' });
    expect(parseDeepLink('?show=all&view=releases')).toEqual({ view: 'releases', releaseShowMode: 'all' });
  });

  it('switches view but keeps the saved list mode when show is missing or invalid', () => {
    expect(parseDeepLink('?view=releases')).toEqual({ view: 'releases' });
    expect(parseDeepLink('?view=releases&show=UNREAD')).toEqual({ view: 'releases' });
    expect(parseDeepLink('?view=releases&show=read')).toEqual({ view: 'releases' });
  });

  it('ignores show outside the release view and unknown or missing views', () => {
    expect(parseDeepLink('?view=forks&show=unread')).toEqual({ view: 'forks' });
    expect(parseDeepLink('?show=unread')).toBeNull();
    expect(parseDeepLink('?view=admin&show=unread')).toBeNull();
    expect(parseDeepLink('?view=__proto__')).toBeNull();
    expect(parseDeepLink('')).toBeNull();
  });

  it('removes only the consumed parameters', () => {
    expect(stripDeepLinkParams('https://x.test/nostar/?view=releases&show=unread')).toBe('/nostar/');
    expect(stripDeepLinkParams('https://x.test/nostar/?view=releases&debug=1#top')).toBe('/nostar/?debug=1#top');
    expect(stripDeepLinkParams('https://x.test/nostar/?debug=1')).toBeNull();
    expect(stripDeepLinkParams('https://x.test/nostar/?show=other')).toBeNull();
    expect(stripDeepLinkParams('https://x.test/nostar/?view=gists&show=other')).toBe('/nostar/?show=other');
  });

  it('keeps a valid deep link across login and drops anything else', () => {
    expect(nostarReturnPath('?view=releases&show=unread')).toBe('/nostar/?view=releases&show=unread');
    expect(nostarReturnPath('?view=releases&show=bogus&next=//evil.test')).toBe('/nostar/?view=releases');
    expect(nostarReturnPath('?view=bogus')).toBe('/nostar/');
    expect(nostarReturnPath('')).toBe('/nostar/');
  });
});
