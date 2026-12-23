const nodeskPublicPrefixes = ['/images/', '/live2d/', '/music/'];
const nodeskPublicFiles = new Set(['/favicon.png', '/manifest.json']);
const versionedAvatarPath = /^\/images\/avatar-[a-f0-9]{64}\.webp$/i;

export function targetFor(url = '/', ports) {
  if (url === '/nodesk' || url.startsWith('/nodesk/') || url.startsWith('/nodesk?')) {
    return { name: 'nodesk', port: ports.nodesk, path: url };
  }

  const pathname = url.split('?', 1)[0];
  if (versionedAvatarPath.test(pathname)) {
    return { name: 'nono', port: ports.nono, path: url };
  }
  if (nodeskPublicFiles.has(pathname) || nodeskPublicPrefixes.some(prefix => pathname.startsWith(prefix))) {
    return { name: 'nodesk', port: ports.nodesk, path: `/nodesk${url}` };
  }

  return { name: 'nono', port: ports.nono, path: url };
}

export function isPublicInternalPath(url = '/') {
  let pathname = url.split('?', 1)[0].toLowerCase();
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  return pathname === '/api/internal' || pathname.startsWith('/api/internal/');
}

const retiredSites = new Map([
  ['nomoney', { variable: 'RETIRED_NOMONEY_REDIRECT_URL', home: 'https://money.noaul.com/' }],
  ['yumi', { variable: 'RETIRED_NOMONEY_REDIRECT_URL', home: 'https://money.noaul.com/' }],
  ['nostar', { variable: 'RETIRED_NOSTAR_REDIRECT_URL', home: 'https://stars.noaul.com/' }],
]);

export function retiredRouteFor({ method, url = '/', headers = {} }, env = process.env) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.split('?', 1)[0]).toLowerCase();
  } catch {
    return { status: 404 };
  }
  const [root, section, ...rest] = pathname.split(/[\\/]+/).filter(Boolean);
  if (root === 'api' && retiredSites.has(section)) return { status: 404 };

  const site = retiredSites.get(root);
  if (!site) return null;

  const acceptsHtml = String(headers.accept || '').split(',').some((range) => {
    const [type, ...parameters] = range.trim().toLowerCase().split(';');
    return type.trim() === 'text/html' && !parameters.some((param) => /^q\s*=\s*0(?:\.0*)?$/.test(param.trim()));
  });
  const destination = headers['sec-fetch-dest'];
  if ((method === 'GET' || method === 'HEAD') && acceptsHtml &&
      (!destination || destination === 'document' || destination === 'iframe') &&
      !['api', 'internal', 'assets', 'static', 'fonts', 'images', '_next'].includes(section) &&
      ![section, ...rest].some((segment) => segment?.includes('.')) &&
      env[site.variable] === site.home) {
    return { status: 302, location: site.home };
  }
  return { status: 404 };
}

/**
 * A page load of an app that needs NoNo sign-in, made without even a session cookie, goes straight
 * to the login page instead of loading an app shell that would bounce anyway. The apps still check
 * the session themselves; this only saves a round trip and a flash of empty UI.
 */
export function loginRedirectFor({ method = 'GET', url = '/', headers = {} } = {}) {
  if (method !== 'GET' && method !== 'HEAD') return null;
  if (!String(headers.accept || '').includes('text/html')) return null;
  const pathname = url.split('?', 1)[0];
  if (pathname !== '/admin' && !pathname.startsWith('/admin/')) return null;
  if (pathname.startsWith('/admin/api/') || pathname.startsWith('/admin/assets/')) return null;
  if (/(?:^|;\s*)nono_session=[^;]+/.test(String(headers.cookie || ''))) return null;
  return `/login?next=${encodeURIComponent(url)}`;
}

export function isRetiredNodeskPath(url = '/') {
  let pathname;
  try { pathname = decodeURIComponent(url.split('?', 1)[0]).toLowerCase(); }
  catch { return false; }
  return ['/blog', '/blogs', '/nodesk/blog', '/nodesk/blogs', '/nodesk/write', '/nodesk/rss.xml']
    .some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`));
}
