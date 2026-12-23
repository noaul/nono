import type { fetchPublicResource } from './safe-fetch.js';

export const BING_BACKGROUND = '/api/backgrounds/bing';

// Recognize saved defaults without changing custom wallpapers or rewriting site records.
export function backgroundLocation(value?: string | null) {
  return value === 'https://api.dujin.org/bing/1920.php' ? BING_BACKGROUND : value;
}

export async function dailyBingImageUrl(fetchResource: typeof fetchPublicResource) {
  const origin = 'https://www.bing.com';
  const archive = await fetchResource(`${origin}/HPImageArchive.aspx?format=js&idx=0&n=1&mkt=zh-CN`, {
    headers: { accept: 'application/json' },
    maxBytes: 64 * 1024,
    timeoutMs: 5000,
  });
  if (archive.statusCode !== 200) throw new Error('Bing archive unavailable');
  const path = JSON.parse(archive.body.toString('utf8'))?.images?.[0]?.url;
  if (typeof path !== 'string' || !path.startsWith('/th?id=OHR.')) throw new Error('Invalid Bing wallpaper path');
  return origin + path;
}
