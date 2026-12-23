import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const modulePath = path.resolve('docker/gateway-routing.mjs');

test('returns 404 by default and only redirects old HTML page visits to configured homepages', async () => {
  const { retiredRouteFor } = await import(pathToFileURL(modulePath));
  const money = 'https://money.noaul.com/';
  const stars = 'https://stars.noaul.com/';
  const env = { RETIRED_NOMONEY_REDIRECT_URL: money, RETIRED_NOSTAR_REDIRECT_URL: stars };
  const request = (url, method = 'GET', accept = 'text/html') => ({ url, method, headers: { accept } });

  for (const [url, location] of [
    ['/nomoney', money], ['/nomoney/dashboard?token=discard', money],
    ['/yumi/domains/12?edit=1', money], ['/nostar/?view=releases', stars],
  ]) {
    assert.deepEqual(retiredRouteFor(request(url), {}), { status: 404 }, url);
    assert.deepEqual(retiredRouteFor(request(url), env), { status: 302, location }, url);
    assert.deepEqual(retiredRouteFor(request(url, 'HEAD'), env), { status: 302, location }, url);
  }

  for (const url of [
    '/api/nomoney/something', '/api/nostar/repositories', '/api/yumi/status', '/nomoney/api',
    '/NoMoney/API/INTERNAL', '/yumi/%61pi/status', '/nostar//api/foo', '/nomoney%2fapi/status',
    '/nomoney/assets/index.js', '/nostar/fonts/inter.woff2', '/yumi/favicon.ico',
    '/nomoney/internal/auth', '/nomoney/index.html', '/nomoney/../api/nostar',
  ]) {
    assert.deepEqual(retiredRouteFor(request(url), env), { status: 404 }, url);
  }
  assert.deepEqual(retiredRouteFor(request('/nomoney/', 'POST'), env), { status: 404 });
  assert.deepEqual(retiredRouteFor(request('/nomoney/', 'GET', 'application/json'), env), { status: 404 });
  assert.deepEqual(retiredRouteFor(request('/nomoney/'), { RETIRED_NOMONEY_REDIRECT_URL: money + '?token=bad' }), { status: 404 });
  assert.deepEqual(retiredRouteFor(request('/nostar/'), { RETIRED_NOSTAR_REDIRECT_URL: 'http://stars.noaul.com/' }), { status: 404 });
  assert.equal(retiredRouteFor(request('/yumix'), env), null);
  assert.equal(retiredRouteFor(request('/api/nostars'), env), null);
  assert.equal(retiredRouteFor(request('/nodesk/'), env), null);
});

test('keeps Nodesk and Nono routing behavior intact', async () => {
  assert.equal(fs.existsSync(modulePath), true);
  const { targetFor } = await import(pathToFileURL(modulePath));
  const ports = { nono: 3001, nodesk: 2025 };

  assert.deepEqual(targetFor('/nodesk', ports), { name: 'nodesk', port: 2025, path: '/nodesk' });
  assert.deepEqual(targetFor('/images/avatar.png', ports), {
    name: 'nodesk',
    port: 2025,
    path: '/nodesk/images/avatar.png',
  });
  const versionedAvatar = `/images/avatar-${'a'.repeat(64)}.webp`;
  assert.deepEqual(targetFor(versionedAvatar, ports), {
    name: 'nono',
    port: 3001,
    path: versionedAvatar,
  });
  assert.deepEqual(targetFor('/api/navigation/admin', ports), {
    name: 'nono',
    port: 3001,
    path: '/api/navigation/admin',
  });
});

test('identifies internal APIs that must not be routed publicly', async () => {
  const { isPublicInternalPath } = await import(pathToFileURL(modulePath));

  assert.equal(isPublicInternalPath('/api/internal/auth/session'), true);
  assert.equal(isPublicInternalPath('/API/%69nternal/auth/session'), true);
  assert.equal(isPublicInternalPath('/api/internals'), false);
});

test('retires article pages, feeds and legacy URLs while keeping desktop tools', async () => {
  const { isRetiredNodeskPath } = await import(pathToFileURL(modulePath));
  for (const url of ['/blog', '/blog/old?x=1', '/blogs/old/index.md', '/nodesk/blog/post', '/nodesk/%62log/post', '/nodesk/write', '/nodesk/write/old', '/nodesk/rss.xml']) {
    assert.equal(isRetiredNodeskPath(url), true, url);
  }
  for (const url of ['/nodesk', '/nodesk/friends', '/nodesk/projects', '/nodesk/snippets', '/nodesk/images/pictures/photo.webp']) {
    assert.equal(isRetiredNodeskPath(url), false, url);
  }
});

test('sends signed-out page loads of NoNo-only apps to the login page', async () => {
  const { loginRedirectFor } = await import(pathToFileURL(modulePath));
  const page = (url, extra = {}) => ({ method: 'GET', url, headers: { accept: 'text/html,application/xhtml+xml', ...extra } });

  assert.equal(loginRedirectFor(page('/admin/links')), '/login?next=%2Fadmin%2Flinks');
  assert.equal(loginRedirectFor(page('/admin/links', { cookie: 'a=1; nono_session=abc' })), null);
  assert.equal(loginRedirectFor(page('/nomoney/')), null);
  assert.equal(loginRedirectFor(page('/nostar/')), null);
  assert.equal(loginRedirectFor(page('/yumi/')), null);
  assert.equal(loginRedirectFor({ method: 'POST', url: '/admin', headers: { accept: 'text/html' } }), null);
  assert.equal(loginRedirectFor(page('/')), null);
  assert.equal(loginRedirectFor(page('/nodesk/projects')), null);
  assert.equal(loginRedirectFor(page('/login')), null);
  assert.equal(loginRedirectFor(page('/administrator')), null);
});

test('retired article assets no longer route to NoDesk', () => {
  const ports = { nono: 3001, nodesk: 2025 };
  return import('../docker/gateway-routing.mjs').then(({ targetFor }) => {
    assert.equal(targetFor('/blogs/example/index.md', ports).name, 'nono');
  });
});
