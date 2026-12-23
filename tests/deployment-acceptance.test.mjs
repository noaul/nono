import assert from 'node:assert/strict';
import test from 'node:test';
import { acceptDeployment } from '../scripts/accept-deployment.mjs';

test('checks retained public routes and verifies retired requests stay local', async () => {
  const baseUrl = 'http://127.0.0.1:8188';
  const responses = healthyResponses(baseUrl);
  const requested = [];

  const result = await acceptDeployment({
    baseUrl,
    headers: { 'x-nono-maintenance-token': 'test-token' },
    fetchImpl: async (url, options) => {
      assert.equal(options.headers['x-nono-maintenance-token'], 'test-token');
      const key = String(url);
      requested.push(key);
      return responses.get(key) || response('missing', 'text/plain', 404);
    },
    log: () => {},
  });

  assert.deepEqual(result.routes.map(({ path }) => path), ['/readyz', '/', '/login', '/nodesk']);
  assert.deepEqual(result.assets, [{ path: '/nodesk/images/nodesk-ambient-wallpaper.png', status: 200 }]);
  assert.equal(result.retiredRoutes.length, 8);
  assert.ok(result.retiredRoutes.every(({ status }) => status === 404));
  assert.ok(requested.every((url) => url.startsWith(baseUrl)));
  assert.equal(requested.some((url) => url.includes('/clipper/')), false);
});

test('fails acceptance when the Nodesk wallpaper is not an image', async () => {
  await assert.rejects(
    () => acceptDeployment({
      baseUrl: 'http://127.0.0.1:8188',
      fetchImpl: async (url) => {
        const pathname = new URL(String(url)).pathname;
        if (pathname === '/nodesk/images/nodesk-ambient-wallpaper.png') return response('not an image', 'text/html');
        return response('ok');
      },
      log: () => {},
    }),
    /nodesk-ambient-wallpaper\.png returned unexpected content type text\/html/,
  );
});

test('fails acceptance when the Nodesk wallpaper is missing', async () => {
  await assert.rejects(
    () => acceptDeployment({
      baseUrl: 'http://127.0.0.1:8188',
      fetchImpl: async (url) => {
        const pathname = new URL(String(url)).pathname;
        if (pathname === '/nodesk/images/nodesk-ambient-wallpaper.png') return response('missing', 'text/html', 404);
        return response('ok');
      },
      log: () => {},
    }),
    /nodesk-ambient-wallpaper\.png returned HTTP 404/,
  );
});

test('fails acceptance when the Nodesk wallpaper is not a valid PNG', async () => {
  await assert.rejects(
    () => acceptDeployment({
      baseUrl: 'http://127.0.0.1:8188',
      fetchImpl: async (url) => {
        const pathname = new URL(String(url)).pathname;
        if (pathname === '/nodesk/images/nodesk-ambient-wallpaper.png') return response('truncated', 'image/png');
        return response('ok');
      },
      log: () => {},
    }),
    /nodesk-ambient-wallpaper\.png did not contain a valid PNG signature/,
  );
});

test('fails acceptance when a required route is unavailable', async () => {
  await assert.rejects(
    () => acceptDeployment({
      baseUrl: 'http://127.0.0.1:8188',
      fetchImpl: async (url) => response(String(url).endsWith('/readyz') ? 'down' : 'ok', 'text/plain', String(url).endsWith('/readyz') ? 503 : 200),
      log: () => {},
    }),
    /readyz returned HTTP 503/,
  );
});

test('accepts a temporary homepage redirect without following it', async () => {
  const baseUrl = 'http://127.0.0.1:8188';
  const responses = healthyResponses(baseUrl);
  const home = 'https://money.noaul.com/';
  const route = '/nomoney/dashboard?probe=discard';
  responses.set(baseUrl + route, new Response(null, {
    status: 302, headers: { location: home, 'referrer-policy': 'no-referrer' },
  }));
  const result = await acceptDeployment({
    baseUrl,
    fetchImpl: async (url, options) => {
      assert.ok(String(url).startsWith(baseUrl));
      if (url === baseUrl + route) assert.equal(options.redirect, 'manual');
      return responses.get(String(url)) || response('missing', 'text/plain', 404);
    },
    log: () => {},
  });
  assert.equal(result.retiredRoutes[0].location, home);
});

test('fails acceptance when a retired API responds successfully', async () => {
  const baseUrl = 'http://127.0.0.1:8188';
  const responses = healthyResponses(baseUrl);
  responses.set(`${baseUrl}/api/nostar/repositories`, response('{}', 'application/json'));
  await assert.rejects(
    () => acceptDeployment({
      baseUrl,
      fetchImpl: async (url) => responses.get(String(url)) || response('missing', 'text/plain', 404),
      log: () => {},
    }),
    /GET \/api\/nostar\/repositories returned unexpected HTTP 200/,
  );
});

function healthyResponses(baseUrl) {
  return new Map([
    [`${baseUrl}/readyz`, response('{"ok":true}', 'application/json')],
    [`${baseUrl}/`, response('<main>Nono</main>', 'text/html')],
    [`${baseUrl}/login`, response('<main>Login</main>', 'text/html')],
    [`${baseUrl}/nodesk`, response('<main>Nodesk</main>', 'text/html')],
    [`${baseUrl}/nodesk/images/nodesk-ambient-wallpaper.png`, pngResponse()],
  ]);
}

function response(body, contentType = 'text/plain', status = 200) {
  return new Response(body, { status, headers: { 'content-type': contentType } });
}

function pngResponse() {
  return response(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image/png');
}
