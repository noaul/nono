import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { MemoryRepository } from '../src/services/repository.js';

const password = 'SpaceIsolation2026';
const exampleUrl = 'https://bookmarks.example/shared-url';
const sessionSecret = 'test-session-secret-that-is-long-enough';
const encryptionKey = 'ab'.repeat(32);

let app: FastifyInstance;
let repo: MemoryRepository;
let ownerCookie: string;
let aliceCookie: string;
let ownerId: number;
let aliceId: number;

function cookie(response: Awaited<ReturnType<FastifyInstance['inject']>>) {
  return response.cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
}

function headers(session: string, spaceId?: number) {
  return { cookie: session, ...(spaceId === undefined ? {} : { 'x-space-id': String(spaceId) }) };
}

async function makeSpace(session: string, name: string, slug?: string) {
  const response = await app.inject({ method: 'POST', url: '/api/admin/spaces', headers: headers(session), payload: { name, slug } });
  expect(response.statusCode).toBe(200);
  return response.json().data as { id: number; slug: string };
}

function patch(session: string, id: number, payload: Record<string, unknown>) {
  return app.inject({ method: 'PATCH', url: `/api/admin/spaces/${id}`, headers: headers(session), payload });
}

async function makeFolder(session: string, spaceId: number | undefined, payload: Record<string, unknown>) {
  const response = await app.inject({ method: 'POST', url: '/api/admin/folders', headers: headers(session, spaceId), payload });
  expect(response.statusCode).toBe(200);
  return response.json().data.id as number;
}

async function save(session: string, spaceId: number | undefined, payload: Record<string, unknown>) {
  const response = await app.inject({ method: 'POST', url: '/api/admin/links', headers: headers(session, spaceId), payload: { url: exampleUrl, ...payload } });
  expect(response.statusCode).toBe(200);
  return response.json().data as { id: number; folderId: number; existing?: boolean };
}

describe('space isolation', () => {
  beforeEach(async () => {
    repo = new MemoryRepository(false);
    app = await buildApp({ repo, sessionSecret, encryptionKey });
    const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { username: 'nono', password } });
    ownerCookie = cookie(setup);
    ownerId = setup.json().data.user.id;
    await repo.updateConfig({ allowRegistration: true });
    const registered = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'alice', email: 'alice@example.test', password } });
    aliceId = registered.json().data.user.id;
    aliceCookie = cookie(await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'alice', password } }));
  });
  afterEach(async () => { await app.close(); });

  it('uses private blank spaces, distinct stable addresses and independent homepage and default bindings', async () => {
    const initial = (await repo.getSpace(ownerId))!;
    const aliceInitial = (await repo.getSpace(aliceId))!;
    expect(aliceInitial).toMatchObject({ slug: '1', isDefault: true, visibility: 'private' });
    const created = await makeSpace(ownerCookie, 'Other space');
    const aliceCreated = await makeSpace(aliceCookie, 'Alice’s space');
    expect(created.slug).toBe('2');
    expect(aliceCreated.slug).toBe('2');
    expect(created.id).not.toBe(aliceCreated.id);
    const oldFolder = await makeFolder(ownerCookie, initial.id, { name: 'Original' });
    await repo.updateSite(ownerId, { slug: 'Nono' });

    const privateUrls = ['/api/navigation/alice', '/api/navigation/alice?space=2', '/api/navigation/nono?space=2',
      '/api/navigation/nono/background?space=2', '/api/v1/allsiteandlinks/alice'];
    for (const url of privateUrls) {
      expect((await app.inject({ url })).statusCode).toBe(404);
      expect((await app.inject({ url: url.replace('/alice', '/nono'), headers: headers(aliceCookie) })).body).not.toContain('Other space');
    }
    expect((await app.inject({ url: '/api/navigation/nono?space=2', headers: headers(ownerCookie) })).json().data.folders).toEqual([]);
    expect((await patch(ownerCookie, created.id, { makeDefault: true, name: 'Renamed' })).json().data).toMatchObject({ name: 'Renamed', slug: '2' });
    expect((await app.inject({ url: '/api/admin/spaces', headers: headers(ownerCookie) })).json().data.defaultSpaceId).toBe(created.id);
    expect((await app.inject({ url: '/api/admin/folders', headers: headers(ownerCookie) })).json().data).toEqual([]);
    expect((await repo.listFolders(ownerId)).map((folder) => folder.id)).toEqual([oldFolder]);
    expect((await app.inject({ url: '/api/navigation/nono' })).statusCode).toBe(404);

    for (const url of ['/api/navigation/admin', '/api/navigation/Nono', '/api/navigation/nono?space=1']) {
      const original = await app.inject({ url });
      expect(original.json().data.folders.map((item: { id: number }) => item.id)).toEqual([oldFolder]);
    }
    expect((await app.inject({ url: '/api/v1/allsiteandlinks/nono?space=2' })).json().data.folder_with_links).toHaveLength(1);
    expect((await patch(aliceCookie, aliceCreated.id, { makeHome: true })).statusCode).toBe(403);
    expect((await patch(ownerCookie, created.id, { archived: true })).statusCode).toBe(409);

    await patch(ownerCookie, initial.id, { makeDefault: true });
    await patch(ownerCookie, created.id, { makeHome: true });
    expect((await app.inject({ url: '/api/navigation/admin' })).statusCode).toBe(404);
    expect((await patch(ownerCookie, created.id, { archived: true })).statusCode).toBe(409);
    await patch(ownerCookie, initial.id, { makeHome: true });
    expect((await patch(ownerCookie, created.id, { archived: true })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/admin/links', headers: headers(ownerCookie, created.id) })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/admin/links', headers: headers(ownerCookie, aliceCreated.id) })).statusCode).toBe(404);
    expect((await makeSpace(ownerCookie, 'Later')).slug).toBe('3');
  });

  it('resolves owner short links without changing account addresses or visibility', async () => {
    const work = await makeSpace(ownerCookie, 'Work', 'work');
    const other = await makeSpace(aliceCookie, 'Other Work', 'work');
    const nav = (address: string, session?: string) => app.inject({
      url: '/api/navigation/' + address, headers: session ? headers(session) : {},
    });
    expect(work).toMatchObject({ shortPath: '/work' });
    expect((await nav('work')).statusCode).toBe(404);
    expect((await nav('work', aliceCookie)).statusCode).toBe(404);
    expect((await nav('work', ownerCookie)).json().data.space.id).toBe(work.id);
    await patch(ownerCookie, work.id, { visibility: 'public', makeDefault: true });
    await patch(aliceCookie, other.id, { visibility: 'public', listed: true });
    for (const url of ['work', 'nono?space=work', 'nono']) {
      const data = (await nav(url)).json().data;
      expect(data.space).toMatchObject({ id: work.id, path: '/work' });
      expect(data.spaces).toEqual([]); // direct access does not opt an unlisted space into the menu
    }
    expect((await nav('alice?space=work')).json().data.spaces).toMatchObject([{ id: other.id, path: '/alice/work' }]);
    expect((await nav('work?space=1')).statusCode).toBe(404);
    expect((await nav('admin')).json().data.space.path).toBe('/');
    await patch(ownerCookie, (await repo.getInitialSpace(ownerId))!.id, { makeDefault: true });
    await patch(ownerCookie, work.id, { archived: true });
    expect((await nav('work', ownerCookie)).statusCode).toBe(404);
  });

  it('reserves owner short names in both directions and keeps system routes available', async () => {
    await repo.updateSite(aliceId, { slug: 'Alias' });
    for (const slug of ['login', 'nodesk', 'blog', 'alice', 'alias', 'nono']) {
      await expect(repo.createSpace(ownerId, { name: 'Taken', slug })).rejects.toMatchObject({ statusCode: 409 });
    }
    await makeSpace(ownerCookie, 'Work', 'work');
    await expect(repo.updateSite(aliceId, { slug: 'work' })).rejects.toMatchObject({ statusCode: 409 });
    const registration = await app.inject({ method: 'POST', url: '/api/auth/register',
      payload: { username: 'work', email: 'work@example.test', password } });
    expect(registration.statusCode).toBe(409);
    expect((await makeSpace(aliceCookie, 'Work', 'work')).slug).toBe('work');
  });

  it('keeps reads, writes, mixed batches, idempotency, AI, and legacy bearer tokens in the selected space', async () => {
    const second = await makeSpace(ownerCookie, 'Work', 'work');
    const original = await makeFolder(ownerCookie, undefined, { name: 'Original' });
    const work = await makeFolder(ownerCookie, second.id, { name: 'Private work' });
    const firstLink = await save(ownerCookie, undefined, { folderId: original, name: 'Shared Personal', tags: ['personal'] });
    const workLink = await save(ownerCookie, second.id, { folderId: work, name: 'Shared Work', tags: ['work'] });
    expect(firstLink.id).not.toBe(workLink.id);
    expect(JSON.stringify(repo.auditLogs)).not.toContain('Shared Work');
    expect((await save(ownerCookie, second.id, { folderId: work })).id).toBe(workLink.id);
    const token = await app.inject({ method: 'POST', url: '/api/admin/tokens', headers: headers(ownerCookie), payload: { name: 'Original token' } });
    const bearer = { authorization: `Bearer ${token.json().data.token}` };

    const inWork = headers(ownerCookie, second.id);
    expect((await app.inject({ url: '/api/admin/links/search?q=shared', headers: inWork })).json().data.items.map((item: { id: number }) => item.id)).toEqual([workLink.id]);
    expect((await app.inject({ url: '/api/admin/tags', headers: inWork })).json().data).toEqual([{ name: 'work', count: 1 }]);
    expect((await app.inject({ url: '/api/admin/bookmarks/export', headers: inWork })).body).toContain('Shared Work');
    expect((await app.inject({ url: '/api/admin/bookmarks/export', headers: inWork })).body).not.toContain('Shared Personal');

    const ai = await app.inject({ method: 'POST', url: '/api/ai/analyze', headers: inWork, payload: { url: exampleUrl } });
    expect(ai.json().data.suggestedFolderId).toBe(work);
    expect((await app.inject({ method: 'POST', url: '/api/ai/save', headers: inWork, payload: { url: exampleUrl, folderId: original } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/admin/folders', headers: inWork, payload: { name: 'Foreign child', parentId: original } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: `/api/admin/links/${workLink.id}`, headers: inWork, payload: { folderId: original } })).statusCode).toBe(404);
    for (const command of ['bulk-move', 'bulk-delete']) {
      const request = await app.inject({ method: 'POST', url: `/api/admin/links/${command}`, headers: inWork, payload: { ids: [workLink.id, firstLink.id], folderId: work } });
      expect(request.statusCode).toBe(404);
    }
    expect((await app.inject({ method: 'POST', url: '/api/admin/folders/bulk-delete', headers: inWork, payload: { ids: [work, original] } })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/admin/links', headers: inWork })).json().data).toHaveLength(1);

    const mobile = { requestId: 'same-request-id', url: 'https://bookmarks.example/mobile' };
    const mobileSave = (space?: number) => app.inject({ method: 'POST', url: '/api/mobile/bookmarks', headers: headers(ownerCookie, space), payload: mobile });
    const mobileFirst = await mobileSave();
    const mobileSecond = await mobileSave(second.id);
    expect(mobileFirst.statusCode).toBe(200);
    expect(mobileSecond.statusCode).toBe(200);
    expect(mobileFirst.json().data.id).not.toBe(mobileSecond.json().data.id);
    expect((await mobileSave(second.id)).json().data.id).toBe(mobileSecond.json().data.id);

    await app.inject({ method: 'DELETE', url: `/api/admin/links/${workLink.id}`, headers: inWork });
    const workTrash = (await app.inject({ url: '/api/admin/trash', headers: inWork })).json().data.items[0];
    expect((await app.inject({ url: '/api/admin/trash', headers: headers(ownerCookie) })).json().data.total).toBe(0);
    expect((await app.inject({ method: 'POST', url: `/api/admin/trash/${workTrash.id}/restore`, headers: headers(ownerCookie) })).statusCode).toBe(404);

    expect((await patch(ownerCookie, second.id, { makeDefault: true })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/admin/links', headers: bearer })).json().data.map((item: { id: number }) => item.id)).toContain(firstLink.id);
    expect((await app.inject({ url: '/api/admin/links', headers: { ...bearer, 'x-space-id': String(second.id) } })).statusCode).toBe(404);
  });

  it('publishes only selected folders, hides private subtrees from shares, and scopes unlock cookies', async () => {
    const initial = (await repo.getSpace(ownerId))!;
    const work = await makeSpace(ownerCookie, 'Published work', 'work');
    const hidden = await makeSpace(ownerCookie, 'Unlisted work', 'hidden');
    const publicFolder = await makeFolder(ownerCookie, work.id, { name: 'Visible directory', visibility: 'public' });
    const inherited = await makeFolder(ownerCookie, work.id, { name: 'Inherited', parentId: publicFolder });
    const publicChild = await makeFolder(ownerCookie, work.id, { name: 'Public child', visibility: 'public', parentId: publicFolder });
    const privateFolder = await makeFolder(ownerCookie, work.id, { name: 'Private directory', visibility: 'private', parentId: publicFolder });
    const hiddenChild = await makeFolder(ownerCookie, work.id, { name: 'Hidden child', visibility: 'public', parentId: privateFolder });
    await save(ownerCookie, work.id, { folderId: publicFolder, name: 'Public bookmark' });
    const hiddenLink = await save(ownerCookie, work.id, { folderId: hiddenChild, url: 'https://hidden.example/' });
    const inheritedLink = await save(ownerCookie, work.id, { folderId: inherited, url: 'https://inherited.example/' });
    await save(ownerCookie, work.id, { url: 'https://inbox.example/' });

    await patch(ownerCookie, work.id, { visibility: 'public', listed: true });
    await patch(ownerCookie, hidden.id, { visibility: 'public' });
    const navigation = await app.inject({ url: '/api/navigation/nono?space=work' });
    expect(navigation.statusCode).toBe(200);
    expect(navigation.json().data.folders.map((entry: { id: number }) => entry.id).sort((a: number, b: number) => a - b)).toEqual([publicFolder, publicChild]);
    expect(navigation.json().data.spaces.map((entry: { id: number }) => entry.id)).toEqual([work.id]);
    expect((await app.inject({ method: 'POST', url: `/api/navigation/nono/links/${hiddenLink.id}/click?space=work` })).statusCode).toBe(404);

    const created = await app.inject({ method: 'POST', url: `/api/admin/folders/${publicFolder}/shares`, headers: headers(ownerCookie, work.id) });
    expect(created.statusCode).toBe(200);
    const shareUrl = created.json().data.path.replace('/s/', '/api/share/');
    const share = await app.inject({ url: shareUrl });
    expect(share.json().data.folders.map((entry: { id: number }) => entry.id)).toEqual([publicFolder, publicChild]);
    expect((await app.inject({ method: 'POST', url: `/api/admin/folders/${hiddenChild}/shares`, headers: headers(ownerCookie, work.id) })).statusCode).toBe(403);

    for (const spaceId of [initial.id, work.id]) {
      expect((await app.inject({
        method: 'PUT', url: '/api/admin/site', headers: headers(ownerCookie, spaceId),
        payload: { guestAccessEnabled: true, guestAccessPassword: password },
      })).statusCode).toBe(200);
    }
    expect((await app.inject({ url: '/api/navigation/work' })).json().data).toMatchObject({
      space: { path: '/work' }, access: { required: true, unlocked: false }, folders: [],
    });
    const permitted = await app.inject({ method: 'POST', url: '/api/navigation/work/unlock', payload: { password } });
    expect(permitted.json().data.unlocked).toBe(true);
    const accessCookie = cookie(permitted);
    expect((await app.inject({ url: '/api/navigation/nono?space=work', headers: headers(accessCookie) })).json().data.access.unlocked).toBe(true);
    const opened = await app.inject({ url: '/api/navigation/nono?space=work', headers: headers(accessCookie) });
    expect(opened.body).toContain('https://inherited.example/');
    expect(opened.body).not.toContain('https://inbox.example/');
    expect(opened.body).not.toContain('https://hidden.example/');
    expect((await app.inject({ method: 'POST', url: '/api/navigation/nono/links/' + inheritedLink.id + '/click?space=work', headers: headers(accessCookie) })).statusCode).toBe(204);
    expect(permitted.cookies[0].maxAge).toBeUndefined();
    const locked = await app.inject({ method: 'POST', url: '/api/navigation/nono/lock?space=work', headers: headers(accessCookie) });
    expect(locked.cookies.map(c => c.name)).toEqual([permitted.cookies[0].name]);
    expect(locked.cookies[0].value).toBe('');
    expect((await app.inject({ url: '/api/navigation/admin', headers: headers(accessCookie) })).json().data.access.unlocked).toBe(false);
    expect((await app.inject({ url: '/api/navigation/nono/background?space=work' })).statusCode).toBe(404);
  });

  it('keeps splash preferences independent and preserves the original password and folder locks', async () => {
    const initial = (await repo.getSpace(ownerId))!;
    const work = await makeSpace(ownerCookie, 'Work', 'work');
    const put = (id: number, payload: object) => app.inject({ method: 'PUT', url: '/api/admin/site', headers: headers(ownerCookie, id), payload });
    const get = (url: string, session = '') => app.inject({ url, headers: headers(session) });
    await patch(ownerCookie, initial.id, { visibility: 'public' });
    await patch(ownerCookie, work.id, { visibility: 'public' });
    const root = await makeFolder(ownerCookie, initial.id, { name: 'Root', visibility: 'inherited' });
    const protectedId = await makeFolder(ownerCookie, initial.id, { name: 'Locked', parentId: root, password: 'inner-only' });
    await save(ownerCookie, initial.id, { folderId: protectedId });
    await save(ownerCookie, initial.id, { folderId: root, url: 'https://home.example/' });
    expect((await put(initial.id, { guestAccessEnabled: true })).statusCode).toBe(400);
    expect((await put(initial.id, { guestAccessEnabled: true, guestAccessPassword: password })).json().data.splashEnabled).toBe(true);
    expect((await put(work.id, { splashEnabled: false, guestAccessEnabled: true, guestAccessPassword: password })).statusCode).toBe(400);
    expect((await put(work.id, { splashEnabled: true, guestAccessEnabled: false })).statusCode).toBe(200);
    const settings = await get('/api/admin/spaces/access', ownerCookie);
    expect(settings.json().data.items).toMatchObject([
      { id: initial.id, splashEnabled: true, guestAccessEnabled: true, guestAccessPasswordSet: true },
      { id: work.id, splashEnabled: true, guestAccessEnabled: false, guestAccessPasswordSet: false },
    ]);
    expect(settings.body).not.toContain('Hash');
    expect((await get('/api/navigation/admin')).json().data.folders).toEqual([]);
    expect((await get('/api/navigation/nono?space=work')).json().data).toMatchObject({ site: { splashEnabled: true }, access: { required: false, unlocked: true } });
    const access = cookie(await app.inject({ method: 'POST', url: '/api/navigation/admin/unlock', payload: { password } }));
    for (const url of ['/api/navigation/admin', '/api/navigation/nono', '/api/v1/allsiteandlinks/nono']) {
      const nav = await get(url, access);
      expect(nav.body).toContain('https://home.example/');
      expect(nav.body).not.toContain(exampleUrl);
    }
    expect((await put(initial.id, { splashEnabled: false, guestAccessEnabled: false })).json().data.guestAccessPasswordSet).toBe(true);
    expect((await get('/api/navigation/admin', access)).json().data.folders).toEqual([]);
    await put(initial.id, { splashEnabled: true, guestAccessEnabled: true, guestAccessPassword: 'new-password' });
    expect((await get('/api/navigation/admin', access)).json().data.access.unlocked).toBe(false);
  });

  it('lets only the owner enable all spaces on an existing extension token without changing its scopes', async () => {
    const work = await makeSpace(ownerCookie, 'Work');
    const { id, token } = (await app.inject({ method: 'POST', url: '/api/admin/tokens', headers: headers(ownerCookie),
      payload: { name: 'Legacy', scopes: ['bookmarks:read'] } })).json().data;
    const authorization = 'Bearer ' + token;
    const enable = (auth: Record<string, string>) => app.inject({ method: 'PATCH', url: '/api/admin/tokens/' + id,
      headers: auth, payload: { allSpaces: true } });
    const read = () => app.inject({ url: '/api/admin/links', headers: { authorization, 'x-space-id': String(work.id) } });
    expect((await enable({ authorization })).statusCode).toBe(403);
    expect((await enable(headers(aliceCookie))).statusCode).toBe(404);
    expect((await read()).statusCode).toBe(404);
    const updated = await enable(headers(ownerCookie));
    expect(updated.json().data).toMatchObject({ id, allSpaces: true, scopes: ['bookmarks:read'] });
    expect(updated.body).not.toContain(token);
    expect((await read()).statusCode).toBe(200);
    const current = await app.inject({ url: '/api/admin/tokens/current', headers: { authorization } });
    expect(current.json().data.spaces).toHaveLength(2);
  });

  it('allows a new extension token to target active spaces of its account only', async () => {
    const work = await makeSpace(ownerCookie, 'Work');
    const initial = (await repo.getSpace(ownerId))!;
    const created = await app.inject({ method: 'POST', url: '/api/admin/tokens', headers: headers(ownerCookie), payload: { name: 'Extension', allSpaces: true } });
    const authorization = 'Bearer ' + created.json().data.token;
    const current = async () => (await app.inject({ url: '/api/admin/tokens/current', headers: { authorization } })).json().data;
    expect((await current()).spaces.map((s: { id: number }) => s.id)).toEqual([initial.id, work.id]);
    const write = (id: number) => app.inject({ method: 'POST', url: '/api/admin/links', headers: { authorization, 'x-space-id': String(id) }, payload: { url: exampleUrl } });
    expect((await write(work.id)).statusCode).toBe(200);
    expect(await repo.listLinks({ userId: ownerId, spaceId: initial.id })).toHaveLength(0);
    expect((await write((await repo.getSpace(aliceId))!.id)).statusCode).toBe(404);
    await patch(ownerCookie, work.id, { archived: true });
    expect((await current()).spaces).toHaveLength(1);
    expect((await write(work.id)).statusCode).toBe(404);
  });

  it('enforces capacity on writes and restores while allowing duplicate retries and cleanup', async () => {
    const initial = (await repo.getSpace(aliceId))!;
    await repo.updateUser(aliceId, { quotaOverrides: { spaces: 2, folders: 1, bookmarks: 1 } });
    const second = await makeSpace(aliceCookie, 'Second');
    expect((await app.inject({ method: 'POST', url: '/api/admin/spaces', headers: headers(aliceCookie), payload: { name: 'Over quota' } })).statusCode).toBe(409);
    const saved = await save(aliceCookie, second.id, {});
    const secondHeaders = headers(aliceCookie, second.id);
    expect((await app.inject({ url: '/api/admin/folders', headers: secondHeaders })).json().data).toMatchObject([{ name: '收件箱', isInbox: true, visibility: 'private' }]);
    expect((await save(aliceCookie, second.id, {})).existing).toBe(true);
    expect((await app.inject({ method: 'POST', url: '/api/admin/links', headers: secondHeaders, payload: { url: 'https://another.example/' } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/api/admin/folders', headers: secondHeaders, payload: { name: 'Over quota' } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: `/api/admin/links/${saved.id}`, headers: secondHeaders })).statusCode).toBe(200);
    const trash = (await app.inject({ url: '/api/admin/trash', headers: secondHeaders })).json().data.items[0];
    await save(aliceCookie, second.id, { url: 'https://replacement.example/' });
    expect((await app.inject({ method: 'POST', url: `/api/admin/trash/${trash.id}/restore`, headers: secondHeaders })).statusCode).toBe(409);
    expect((await app.inject({ url: '/api/admin/trash', headers: secondHeaders })).json().data.total).toBe(1);
    expect((await app.inject({ url: '/api/admin/folders', headers: headers(aliceCookie, initial.id) })).json().data).toEqual([]);
  });
});
