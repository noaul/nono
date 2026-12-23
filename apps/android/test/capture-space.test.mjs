import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../app/src/main/assets/capture-space.js', import.meta.url), 'utf8');

test('a shared bookmark and its folder reads use the chosen space on every retry', async () => {
  const calls = [];
  const window = { fetch: async (...args) => { calls.push(args); } };
  const location = new URL('https://nono.example/mobile/capture');
  const evaluate = (id, space, origin = location.origin) => runInNewContext(
    `${script}(${JSON.stringify(origin)}, ${JSON.stringify(id)}, ${space})`, { window, location, Request, Response, Headers, URL });
  const save = { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Space-Id': '1' }, body: JSON.stringify({ requestId: 'capture-123', folderId: 10 }) };

  assert.equal(evaluate('capture-123', 9, 'https://other.example'), false);
  assert.equal(evaluate('capture-123', 9), true);
  await window.fetch('/api/admin/folders');
  await window.fetch('/api/mobile/bookmarks', save);
  await window.fetch('/api/mobile/bookmarks', save);
  assert.deepEqual(calls.map(([request]) => request.headers.get('X-Space-Id')), ['9', '9', '9']);
  assert.deepEqual(calls.slice(1).map(([request]) => request.redirect), ['error', 'error']);
  assert.deepEqual(await calls[2][0].json(), { requestId: 'capture-123', folderId: 10 });

  await assert.rejects(window.fetch('/api/mobile/bookmarks', { ...save, body: JSON.stringify({ requestId: 'old-request' }) }));
  assert.equal(calls.length, 3);

  await window.fetch('https://other.example/api/admin/folders');
  await window.fetch('/api/admin/links', save);
  assert.deepEqual(calls.slice(3).map(([target]) => target), ['https://other.example/api/admin/folders', '/api/admin/links']);

  location.pathname = '/dashboard/links';
  await window.fetch('/api/admin/folders');
  assert.equal(calls.at(-1)[0], '/api/admin/folders');
});

test('the web editor sees the confirmed space as its sole option', async () => {
  const window = { fetch: async () => Response.json({ code: 0, data: {
    items: [{ id: 1, isDefault: true, archived: false }, { id: 9, isDefault: false, archived: false }],
    defaultSpaceId: 1,
  } }) };
  const location = new URL('https://nono.example/mobile/capture');
  runInNewContext(`${script}("https://nono.example", "capture-123", 9)`, { window, location, Request, Response, Headers, URL });
  const response = await window.fetch('/api/admin/spaces');
  assert.deepEqual((await response.json()).data, { items: [{ id: 9, isDefault: false, archived: false }], defaultSpaceId: 9 });
});
