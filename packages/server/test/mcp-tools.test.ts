import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerBookmarkTools } from '../src/services/mcp/tools.js';
import { MemoryRepository } from '../src/services/repository.js';
import type { AppServices } from '../src/types.js';

const scopes = ['bookmarks:read', 'bookmarks:write', 'bookmarks:organize'];
type Scope = { userId: number; spaceId: number };
type View = { id: number; folderId: number; path: string[]; name: string; tags: string[] };
type Result = {
  spaceId: number;
  error?: { code: string; message: string };
  bookmark?: View;
  folder?: View;
  items?: View[];
  results?: Array<{ status: string; bookmark?: View; error?: { code: string } }>;
  groups?: Array<{ bookmarks: View[] }>;
  previewToken?: string;
  moved?: number;
  alreadyApplied?: boolean;
  nextOffset?: number;
  bookmarks?: { used: number; limit: number };
  status?: string;
};

describe('NoNo MCP bookmark tools', () => {
  let repo: MemoryRepository;
  let alice: Scope;
  let alternate: Scope;
  let bob: Scope;
  const connections: Client[] = [];

  beforeEach(async () => {
    repo = new MemoryRepository(false);
    async function account(username: string, quotaOverrides = {}) {
      const user = await repo.createUser({
        username, email: `${username}@example.test`, displayName: username,
        passwordHash: 'unused', role: 'user', quotaOverrides,
      });
      return { userId: user.id, spaceId: (await repo.getInitialSpace(user.id))!.id };
    }
    alice = await account('alice', { bookmarks: 8, folders: 14 });
    bob = await account('bob');
    alternate = { userId: alice.userId, spaceId: (await repo.createSpace(alice.userId, { name: 'Work' })).id };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(connections.splice(0).map((client) => client.close()));
  });

  async function connect(context = alice, granted = scopes, id = 'grant-alice', report?: (name: string, success: boolean) => void, deploymentTarget?: AppServices['deploymentTarget']) {
    const services = { repo, sessionSecret: 'local-mcp-test-signing-secret', deploymentTarget } as AppServices;
    const server = new McpServer({ name: 'NoNo', version: '1.0.0' });
    registerBookmarkTools(server, services, { ...context, scopes: granted, id }, report);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'Test', version: '1.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    connections.push(client);
    return client;
  }

  async function call(client: Client, tool: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name: `nono_${tool}`, arguments: args });
    return { ...result, view: result.structuredContent as Result };
  }

  async function folder(context: Scope, name: string, parentId: number | null = null, fields = {}) {
    return repo.createFolder({ ...context, name, parentId, sortOrder: 0, ...fields });
  }

  async function bookmark(folderId: number, name: string, url = 'https://example.test/', tags = [name]) {
    return repo.createLink({ folderId, name, url, tags, sortOrder: 0 });
  }

  it('leaves checks disabled for Cloudflare MCP saves', async () => {
    const client = await connect(alice, scopes, 'grant-cf', undefined, 'cloudflare');
    const result = await call(client, 'create_bookmark', { url: 'https://example.test/' });
    expect(result.view.status).toBe('created');
    expect((await repo.listLinks(alice))[0].healthCheckEnabled).toBe(false);
  });

  it('registers exactly twelve tools and requires the independent grant scopes', async () => {
    const report = vi.fn();
    const client = await connect(alice, ['bookmarks:read'], 'readonly', report);
    const listed = (await client.listTools()).tools;
    expect(listed.map((tool) => tool.name).sort()).toEqual([
      'batch_create_bookmarks', 'create_bookmark', 'create_folder', 'find_duplicates', 'get_quota', 'list_bookmarks',
      'list_folders', 'list_tags', 'lookup_bookmark', 'move_bookmarks', 'search_bookmarks', 'update_bookmark',
    ].map((name) => `nono_${name}`));
    expect(listed.find((tool) => tool.name === 'nono_move_bookmarks')!.inputSchema.properties).toHaveProperty('previewToken');
    const result = await call(client, 'create_bookmark', { url: 'https://example.test/' });
    expect(result.isError).toBe(true);
    expect(result.view).toMatchObject({ spaceId: alice.spaceId, error: { code: 'SCOPE_REQUIRED' } });
    expect(report.mock.calls).toEqual([['nono_create_bookmark', false]]);
    await call(client, 'get_quota');
    expect(report.mock.calls.at(-1)).toEqual(['nono_get_quota', true]);
    expect(await repo.listFolders(alice)).toEqual([]);
    const write = await connect(alice, ['bookmarks:write']);
    expect((await call(write, 'create_folder', { name: 'Never created' })).isError).toBe(true);
  });

  it('limits views to the grant space, excludes locked subtrees, and distinguishes same-named folder paths', async () => {
    const one = await folder(alice, '项目');
    const two = await folder(alice, '个人');
    const oneDocs = await folder(alice, '资料', one.id);
    const twoDocs = await folder(alice, '资料', two.id);
    const hidden = await folder(alice, 'Hidden parent', null, { passwordHash: 'hash', passwordHint: 'sensitive hint' });
    const child = await folder(alice, 'Hidden child', hidden.id);
    const work = await folder(alternate, 'Work folder');
    const personalBob = await folder(bob, 'Bob only');
    await bookmark(oneDocs.id, '中文搜索', 'https://example.test/docs', ['tech']);
    await bookmark(twoDocs.id, '中文其他', 'https://example.test/other', ['other']);
    await bookmark(child.id, '中文隐藏', 'https://example.test/locked', ['secret']);
    await bookmark(work.id, '中文工作', 'https://example.test/work');
    await bookmark(personalBob.id, '中文Bob', 'https://example.test/bob');
    const client = await connect();
    expect((await call(client, 'get_quota')).view).toMatchObject({ spaceId: alice.spaceId, bookmarks: { used: 3, limit: 8 } });
    const folders = (await call(client, 'list_folders')).view.items!;
    expect(folders.filter((item) => item.name === '资料').map((item) => item.path)).toEqual([['项目', '资料'], ['个人', '资料']]);
    expect(folders.map(({ id }) => id)).not.toContain(child.id);
    expect(JSON.stringify(folders)).not.toContain('sensitive');
    const browse = (await call(client, 'list_bookmarks', { limit: 1 })).view;
    expect(browse.items).toHaveLength(1);
    expect(browse.nextOffset).toBe(1);
    expect((await call(client, 'list_bookmarks', { limit: 1, offset: 1 })).view.items![0]).not.toEqual(browse.items![0]);
    expect((await call(client, 'search_bookmarks', { query: '中文', folderId: one.id, tag: 'tech' })).view.items?.map((item) => item.name)).toEqual(['中文搜索']);
    expect((await call(client, 'list_tags')).view.items?.map((item) => item.name).sort()).toEqual(['other', 'tech']);
    for (const url of ['locked', 'work', 'bob']) {
      expect((await call(client, 'lookup_bookmark', { url: `https://example.test/${url}` })).view.items).toEqual([]);
    }
    for (const folderId of [child.id, work.id, personalBob.id]) {
      expect((await call(client, 'list_bookmarks', { folderId })).view.error?.code).toBe('FOLDER_NOT_FOUND');
    }
    expect((await call(client, 'list_bookmarks', { spaceId: bob.spaceId })).isError).toBe(true);
    expect((await call(await connect({ userId: alice.userId, spaceId: bob.spaceId }), 'list_folders')).view.error?.code).toBe('SPACE_NOT_FOUND');
    await repo.updateSpace(alternate, { makeDefault: true });
    expect((await call(client, 'list_folders')).view.items).toEqual(folders);
    await repo.updateSpace(alice, { makeDefault: true });
    await repo.updateSpace(alternate, { archived: true });
    expect((await call(await connect(alternate), 'list_folders')).view.error?.code).toBe('SPACE_NOT_FOUND');
  });

  it('saves once on retries and reports invalid URLs, duplicates, and quota failures item by item', async () => {
    const report = vi.fn();
    const client = await connect(alice, scopes, 'grant-alice', report);
    await repo.updateUser(alice.userId, { quotaOverrides: { bookmarks: 2 } });
    expect((await call(client, 'create_bookmark', { url: 'javascript:alert(1)' })).view.error?.code).toBe('INVALID_URL');
    expect((await call(client, 'create_bookmark', { url: 'https://username:secret@example.test/path' })).view.error?.code).toBe('INVALID_URL');
    expect(await repo.listFolders(alice)).toEqual([]);
    const entries = { bookmarks: [
      { url: 'HTTPS://example.test/One' }, { url: 'bad URL' }, { url: 'https://example.test/One', name: 'Ignore on retry' },
      { url: 'https://example.test/one' }, { url: 'https://example.test/three' }, { url: 17 },
    ] };
    const results = (await call(client, 'batch_create_bookmarks', entries)).view.results!;
    expect(results.map((item) => item.status)).toEqual(['created', 'failed', 'existing', 'created', 'failed', 'failed']);
    expect(results[1].error?.code).toBe('INVALID_URL');
    expect(results[4].error?.code).toBe('QUOTA_EXCEEDED');
    expect(results[5].error?.code).toBe('INVALID_BOOKMARK');
    expect(results[0].bookmark?.id).toBe(results[2].bookmark?.id);
    expect(report.mock.calls.at(-1)).toEqual(['nono_batch_create_bookmarks', false]);
    expect((await call(client, 'batch_create_bookmarks', entries)).view.results?.map((item) => item.status)).toEqual([
      'existing', 'failed', 'existing', 'existing', 'failed', 'failed',
    ]);
    expect(await repo.listFolders(alice)).toMatchObject([{ isInbox: true, visibility: 'private' }]);
    expect(await repo.listFolders(alternate)).toEqual([]);
    expect((await call(client, 'batch_create_bookmarks', { bookmarks: Array.from({ length: 11 }, () => ({ url: 'https://example.test/' })) })).isError).toBe(true);
    await repo.updateUser(alice.userId, { quotaOverrides: { batch: 1 } });
    expect((await call(client, 'batch_create_bookmarks', { bookmarks: entries.bookmarks.slice(0, 2) })).view.error?.code).toBe('QUOTA_EXCEEDED');
  });

  it('does not write into public, shared, or password-protected folders', async () => {
    const publiclyVisible = await folder(alice, 'Public', null, { visibility: 'public' });
    const shared = await folder(alice, 'Shared');
    const nested = await folder(alice, 'Inherited', shared.id);
    await repo.createFolderShare({ ...alice, folderId: shared.id, tokenHash: 'local hash', tokenEncrypted: 'local test', expiresAt: new Date(Date.now() + 60000) });
    const locked = await folder(alice, 'Locked', null, { passwordHash: 'hash' });
    const hiddenBookmark = await bookmark(locked.id, 'Hidden original', 'https://example.test/hidden');
    const client = await connect();
    for (const folderId of [publiclyVisible.id, shared.id, nested.id, locked.id]) {
      expect((await call(client, 'create_bookmark', { folderId, url: 'https://example.test/' })).isError).toBe(true);
      expect((await call(client, 'create_folder', { parentId: folderId, name: 'Child' })).isError).toBe(true);
    }
    expect((await call(client, 'update_bookmark', { bookmarkId: hiddenBookmark.id, name: 'Edited' })).view.error?.code).toBe('BOOKMARK_NOT_FOUND');
    const saved = (await call(client, 'create_bookmark', { url: hiddenBookmark.url })).view;
    expect(saved.status).toBe('created');
    expect(saved.bookmark!.id).not.toBe(hiddenBookmark.id);
    expect((await call(client, 'create_bookmark', { url: hiddenBookmark.url })).view).toMatchObject({
      status: 'existing', bookmark: { id: saved.bookmark!.id },
    });
    const write = await connect(alice, ['bookmarks:write']);
    expect((await call(write, 'create_bookmark', { url: hiddenBookmark.url })).view).toEqual({
      spaceId: alice.spaceId, status: 'existing',
    });
    expect(await repo.listLinks(alice)).toHaveLength(2);
  });

  it('requires a bound, live move preview and allows a safe replay after a successful move', async () => {
    const source = await folder(alice, 'Old');
    const target = await folder(alice, 'New');
    const link = await bookmark(source.id, 'Move me');
    const other = await folder(alternate, 'Other space');
    const foreign = await bookmark(other.id, 'Other bookmark');
    const client = await connect();
    const preview = async () => (await call(client, 'move_bookmarks', { action: 'preview', bookmarkIds: [link.id], targetFolderId: target.id })).view.previewToken!;
    const commit = (token: string, from = client) => call(from, 'move_bookmarks', { action: 'commit', previewToken: token });
    expect((await call(client, 'move_bookmarks', { action: 'preview', bookmarkIds: [link.id, foreign.id], targetFolderId: target.id })).view.error?.code).toBe('BOOKMARK_NOT_FOUND');
    expect((await call(client, 'move_bookmarks', { action: 'preview', bookmarkIds: [link.id], targetFolderId: other.id })).view.error?.code).toBe('FOLDER_NOT_FOUND');
    const token = await preview();
    expect((await repo.getLink(alice, link.id))!.folderId).toBe(source.id);
    expect((await commit(token + 'x')).view.error?.code).toBe('INVALID_PREVIEW');
    expect((await commit(token, await connect(alice, scopes, 'another-grant'))).view.error?.code).toBe('INVALID_PREVIEW');
    expect((await commit(token, await connect(bob, scopes, 'grant-alice'))).view.error?.code).toBe('INVALID_PREVIEW');
    expect((await commit(token, await connect(alternate, scopes, 'grant-alice'))).view.error?.code).toBe('INVALID_PREVIEW');
    await call(client, 'update_bookmark', { bookmarkId: link.id, name: 'Changed', tags: ['Tag', ' tag '] });
    expect((await commit(token)).view.error?.code).toBe('STALE_PREVIEW');
    expect((await repo.getLink(alice, link.id))!.folderId).toBe(source.id);
    const valid = await preview();
    const replacementConnection = await connect();
    expect((await commit(valid, replacementConnection)).view.moved).toBe(1);
    expect((await commit(valid)).view).toMatchObject({ moved: 1, alreadyApplied: true });
    expect((await repo.getLink(alice, link.id))!).toMatchObject({ folderId: target.id, name: 'Changed', tags: ['Tag'] });
  });

  it('rejects expired previews and folders made public after preview', async () => {
    const source = await folder(alice, 'Old');
    const target = await folder(alice, 'New');
    const link = await bookmark(source.id, 'Move me');
    const client = await connect();
    const preview = await call(client, 'move_bookmarks', { action: 'preview', bookmarkIds: [link.id], targetFolderId: target.id });
    const commit = () => call(client, 'move_bookmarks', { action: 'commit', previewToken: preview.view.previewToken });
    const now = Date.now();
    const time = vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 60 * 1000);
    expect((await commit()).view.error?.code).toBe('INVALID_PREVIEW');
    time.mockRestore();
    await repo.updateFolder(alice, target.id, { visibility: 'public' });
    expect((await commit()).view.error?.code).toBe('FOLDER_NOT_WRITABLE');
    expect((await repo.getLink(alice, link.id))!.folderId).toBe(source.id);
  });

  it('lists duplicate groups without merging or deleting bookmarks and makes folder creation repeatable', async () => {
    const client = await connect();
    const first = (await call(client, 'create_folder', { name: 'Repeat' })).view.folder!;
    const second = (await call(client, 'create_folder', { name: 'Repeat' })).view;
    expect(second).toMatchObject({ folder: { id: first.id }, status: 'existing' });
    const publicFolder = await folder(alice, 'Also here');
    const locked = await folder(alice, 'Locked', null, { passwordHash: 'hash' });
    const a = await bookmark(first.id, 'Original');
    const b = await bookmark(publicFolder.id, 'Duplicate');
    await bookmark(locked.id, 'Hidden duplicate');
    const groups = (await call(client, 'find_duplicates')).view.groups!;
    expect(groups.map((group) => group.bookmarks.map(({ id }) => id))).toEqual([[a.id, b.id]]);
    expect(await repo.listLinks(alice)).toHaveLength(3);
    const sameName = await folder(alice, 'Repeat');
    expect((await call(client, 'create_folder', { name: 'Repeat' })).view.error).toMatchObject({
      code: 'AMBIGUOUS_FOLDER', choices: [{ id: sameName.id, path: ['Repeat'] }, { id: first.id, path: ['Repeat'] }],
    });
  });
});
