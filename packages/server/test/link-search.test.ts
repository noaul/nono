import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { MemoryRepository, type LinkHealthStatus } from '../src/services/repository.js';

const sessionSecret = 'test-session-secret-that-is-long-enough';
const encryptionKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

let app: FastifyInstance;
let repo: MemoryRepository;

async function signIn(username: string, admin = false) {
  if (admin) {
    const response = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { username, email: `${username}@nono.test`, password: 'Password2026!' } });
    return String(response.headers['set-cookie']).split(';', 1)[0];
  }
  await repo.updateConfig({ allowRegistration: true } as never);
  await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username, email: `${username}@nono.test`, password: 'Reader2026!' } });
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'Reader2026!' } });
  return String(login.headers['set-cookie']).split(';', 1)[0];
}

async function folder(cookie: string, name: string, parentId?: number) {
  const response = await app.inject({ method: 'POST', url: '/api/admin/folders', headers: { cookie }, payload: { name, parentId } });
  return response.json().data.id as number;
}

async function link(cookie: string, folderId: number, name: string, url: string, description = '', tags: string[] = []) {
  const response = await app.inject({ method: 'POST', url: '/api/admin/links', headers: { cookie }, payload: { folderId, name, url, description, nameMode: 'manual', tags } });
  expect(response.statusCode).toBe(200);
  return response.json().data.id as number;
}

function setHealth(id: number, healthStatus: LinkHealthStatus | null) {
  const record = repo.links.find((item) => item.id === id)!;
  Object.assign(record, { healthStatus, healthCheckedAt: healthStatus ? new Date() : null });
}

const names = (response: { json(): any }) => response.json().data.items.map((item: { name: string }) => item.name);

async function search(cookie: string, query: string) {
  return app.inject({ method: 'GET', url: `/api/admin/links/search?${query}`, headers: { cookie } });
}

describe('GET /api/admin/links/search', () => {
  beforeEach(async () => {
    repo = new MemoryRepository(false);
    app = await buildApp({ repo, sessionSecret, encryptionKey });
  });

  afterEach(async () => {
    await app.close();
  });

  it('matches every term across name, URL and description and returns the folder path', async () => {
    const cookie = await signIn('admin', true);
    const dev = await folder(cookie, '开发');
    const tools = await folder(cookie, '工具', dev);
    await link(cookie, tools, 'GitHub', 'https://github.com/', '代码托管');
    await link(cookie, tools, 'GitLab', 'https://gitlab.com/', '自建代码托管');
    await link(cookie, dev, 'MDN', 'https://developer.mozilla.org/', 'Web 文档');

    const both = await search(cookie, 'q=git+代码');
    expect(both.statusCode).toBe(200);
    expect(both.json().data.items.map((item: { name: string }) => item.name)).toEqual(['GitHub', 'GitLab']);
    expect(both.json().data.items[0].folderPath).toEqual(['开发', '工具']);

    const shortTerm = await search(cookie, 'q=文档');
    expect(shortTerm.json().data.items.map((item: { name: string }) => item.name)).toEqual(['MDN']);

    const byHost = await search(cookie, 'q=MOZILLA');
    expect(byHost.json().data.items).toHaveLength(1);
  });

  it('ranks names that start with the query first and honours the limit', async () => {
    const cookie = await signIn('admin', true);
    const root = await folder(cookie, 'Root');
    await link(cookie, root, 'Awesome lists', 'https://example.com/notion-awesome');
    await link(cookie, root, 'Notion', 'https://notion.so/');

    const response = await search(cookie, 'q=notion&limit=1');
    expect(response.json().data.items.map((item: { name: string }) => item.name)).toEqual(['Notion']);
  });

  it('restricts results to a folder and its descendants', async () => {
    const cookie = await signIn('admin', true);
    const work = await folder(cookie, 'Work');
    const nested = await folder(cookie, 'Nested', work);
    const home = await folder(cookie, 'Home');
    await link(cookie, nested, 'Docs work', 'https://docs.work.test/');
    await link(cookie, home, 'Docs home', 'https://docs.home.test/');

    const response = await search(cookie, `q=docs&folderId=${work}`);
    expect(response.json().data.items.map((item: { name: string }) => item.name)).toEqual(['Docs work']);
    expect((await search(cookie, 'q=docs&folderId=9999')).statusCode).toBe(404);
  });

  it('never returns another user\'s bookmarks', async () => {
    const admin = await signIn('admin', true);
    await link(admin, await folder(admin, 'Private'), 'Secret plan', 'https://secret.test/');
    const reader = await signIn('reader');
    await link(reader, await folder(reader, 'Mine'), 'Reader notes', 'https://notes.test/');

    expect((await search(reader, 'q=secret')).json().data.items).toEqual([]);
    expect((await search(reader, 'q=notes')).json().data.items).toHaveLength(1);
  });

  it('rejects an empty query and requires sign-in', async () => {
    const cookie = await signIn('admin', true);
    expect((await search(cookie, 'q=%20')).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/admin/links/search?q=x' })).statusCode).toBe(401);
  });

  describe('tag and health filters', () => {
    it('filters before the limit so a low-ranked match still comes back', async () => {
      const cookie = await signIn('admin', true);
      const root = await folder(cookie, 'Root');
      const decoyOk = await link(cookie, root, 'Docs portal', 'https://docs.portal.test/', '', ['work']);
      const decoyTag = await link(cookie, root, 'Docs home', 'https://docs.home.test/', '', ['home']);
      const target = await link(cookie, root, 'Read the docs', 'https://read.test/', '', ['work']);
      setHealth(decoyOk, 'ok');
      setHealth(decoyTag, 'broken');
      setHealth(target, 'broken');

      const response = await search(cookie, 'q=docs&tag=work&health=broken&limit=1');
      expect(response.statusCode).toBe(200);
      expect(response.json().data.query).toBe('docs');
      expect(names(response)).toEqual(['Read the docs']);
      expect(response.json().data.items[0].folderPath).toEqual(['Root']);
      expect(names(await search(cookie, 'q=docs&limit=1'))).toEqual(['Docs portal']);
    });

    it('matches tags exactly', async () => {
      const cookie = await signIn('admin', true);
      const root = await folder(cookie, 'Root');
      await link(cookie, root, 'Docs a', 'https://a.test/', '', ['Work']);
      await link(cookie, root, 'Docs b', 'https://b.test/', '', ['workshop']);
      await link(cookie, root, 'Docs c', 'https://c.test/', '', ['work']);

      expect(names(await search(cookie, 'q=docs&tag=work'))).toEqual(['Docs c']);
      expect(names(await search(cookie, 'q=docs&tag=Work'))).toEqual(['Docs a']);
      expect(names(await search(cookie, 'q=docs&tag=wor'))).toEqual([]);
      expect(names(await search(cookie, `q=docs&tag=${encodeURIComponent("work' OR '1'='1")}`))).toEqual([]);
    });

    it('treats unchecked as an empty health status and keeps it apart from failures', async () => {
      const cookie = await signIn('admin', true);
      const root = await folder(cookie, 'Root');
      const fresh = await link(cookie, root, 'Docs fresh', 'https://fresh.test/');
      const timedOut = await link(cookie, root, 'Docs slow', 'https://slow.test/');
      const fine = await link(cookie, root, 'Docs fine', 'https://fine.test/');
      setHealth(fresh, null);
      setHealth(timedOut, 'timeout');
      setHealth(fine, 'ok');

      expect(names(await search(cookie, 'q=docs&health=unchecked'))).toEqual(['Docs fresh']);
      expect(names(await search(cookie, 'q=docs&health=timeout'))).toEqual(['Docs slow']);
      expect(names(await search(cookie, 'q=docs&health=ok'))).toEqual(['Docs fine']);
      expect(names(await search(cookie, 'q=docs&health=broken'))).toEqual([]);
      expect(names(await search(cookie, 'q=docs')).sort()).toEqual(['Docs fine', 'Docs fresh', 'Docs slow']);
    });

    it('returns only enabled issues, while an exact status still shows muted bookmarks', async () => {
      const cookie = await signIn('admin', true);
      const root = await folder(cookie, 'Docs');
      for (const status of ['broken', 'invalid', 'timeout', 'ok', 'restricted', 'redirected', null] as const) {
        setHealth(await link(cookie, root, `Docs ${status}`, `https://${status}.test/`), status);
      }
      const muted = await link(cookie, root, 'Docs muted', 'https://muted.test/');
      await repo.updateLink(1, muted, { healthStatus: 'broken', healthCheckEnabled: false });
      const issues = await search(cookie, 'q=docs&health=issues');
      expect(issues.statusCode).toBe(200);
      expect(names(issues).sort()).toEqual(['Docs broken', 'Docs invalid', 'Docs timeout']);
      expect(names(await search(cookie, 'q=docs&health=broken'))).toContain('Docs muted');
      await repo.updateLink(1, muted, { healthStatus: null });
      await repo.updateLinkHealth(1, [{ id: muted, url: 'https://muted.test/', status: 'timeout', checkedAt: new Date() }]);
      expect((await repo.getLink(1, muted))?.healthStatus).toBeNull();
      expect(names(await search(cookie, 'q=docs&health=ignored'))).toEqual(['Docs muted']);
      expect(names(await search(cookie, 'q=docs&health=unchecked'))).toEqual(['Docs null']);
    });

    it('combines filters with the folder scope', async () => {
      const cookie = await signIn('admin', true);
      const work = await folder(cookie, 'Work');
      const nested = await folder(cookie, 'Nested', work);
      const home = await folder(cookie, 'Home');
      setHealth(await link(cookie, nested, 'Docs nested', 'https://nested.test/', '', ['ref']), 'broken');
      setHealth(await link(cookie, home, 'Docs home', 'https://home.test/', '', ['ref']), 'broken');

      const response = await search(cookie, `q=docs&tag=ref&health=broken&folderId=${work}`);
      expect(names(response)).toEqual(['Docs nested']);
      expect(response.json().data.items[0].folderPath).toEqual(['Work', 'Nested']);
      expect(names(await search(cookie, 'q=docs&tag=ref&health=broken')).sort()).toEqual(['Docs home', 'Docs nested']);
    });

    it('never returns another user\'s bookmarks through the filters', async () => {
      const admin = await signIn('admin', true);
      setHealth(await link(admin, await folder(admin, 'Private'), 'Docs secret', 'https://secret.test/', '', ['shared']), 'broken');
      const reader = await signIn('reader');
      setHealth(await link(reader, await folder(reader, 'Mine'), 'Docs mine', 'https://mine.test/', '', ['shared']), 'broken');

      expect(names(await search(reader, 'q=docs&tag=shared&health=broken'))).toEqual(['Docs mine']);
      expect(names(await search(admin, 'q=docs&tag=shared&health=broken'))).toEqual(['Docs secret']);
    });

    it('rejects invalid filter values', async () => {
      const cookie = await signIn('admin', true);
      await folder(cookie, 'Root');
      for (const query of [
        'q=docs&health=dead',
        'q=docs&health=',
        'q=docs&health=OK',
        'q=docs&health=ok&health=broken',
        'q=docs&tag=',
        'q=docs&tag=%20',
        `q=docs&tag=${'x'.repeat(201)}`,
        'q=docs&tag=a&tag=b',
      ]) {
        expect((await search(cookie, query)).statusCode, query).toBe(400);
      }
    });
  });
});
