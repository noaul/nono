import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAVED_BADGE_KEY, SAVED_LOOKUP_STALE_MESSAGE } from '../shared/saved-badge.js';
import { CONNECTION_DRAFT_KEY, LAST_QUICK_SAVE_KEY } from '../shared/settings-draft.js';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

const ok = (data) => ({ ok: true, status: 200, json: async () => ({ code: 0, data, message: '' }) });

describe('popup save', () => {
  it('saves pages it cannot script by URL and title, and marks only that tab', async () => {
    document.documentElement.innerHTML = await readFile(path.resolve('popup/popup.html'), 'utf8');
    const storeTab = { id: 5, url: 'https://chromewebstore.google.com/detail/nono/abc', title: 'NoNo - Chrome Web Store' };
    const chrome = {
      runtime: { getManifest: () => ({ version: '0.6.0' }), sendMessage: vi.fn(async () => undefined) },
      storage: { local: { get: async () => ({ serverUrl: 'https://nono.example', token: 'nono_token', spaceId: 7, lastFolderId: '1' }), set: async () => {}, remove: async () => {} } },
      permissions: { contains: async () => true },
      tabs: {
        query: async () => [storeTab],
        sendMessage: vi.fn(async () => { throw new Error('Could not establish connection'); }),
      },
      scripting: { executeScript: vi.fn(async () => { throw new Error('The extensions gallery cannot be scripted.'); }) },
      action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
      i18n: { getUILanguage: () => 'en' },
    };
    const fetch = vi.fn(async (url, init = {}) => {
      if (url.endsWith('/api/auth/session')) return ok({ user: { username: 'me' } });
      if (url.endsWith('/api/admin/tokens/current')) return ok({ id: 37, expiresAt: null, spaceId: 7 });
      if (url.endsWith('/api/admin/folders')) return ok([{ id: 1, name: 'Inbox' }]);
      if (url.endsWith('/api/admin/links') && init.method === 'GET') return ok([]);
      if (url.endsWith('/api/admin/links')) return ok({ id: 9, name: 'NoNo', url: storeTab.url });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('chrome', chrome);
    vi.stubGlobal('fetch', fetch);

    await import('../popup/popup.js');
    await vi.waitFor(() => expect(document.querySelector('#folderSelect').value).toBe('1'));
    expect(document.querySelector('#boundSpace').textContent).toBe('Bound space #7');
    expect(document.querySelector('#spaceField').classList.contains('hidden')).toBe(false);
    expect(document.querySelector('#enableSpaces').href).toBe('https://nono.example/dashboard/account?extensionToken=37#extension');
    expect(chrome.scripting.executeScript).toHaveBeenCalled();

    document.querySelector('#saveBookmark').click();
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenCalled());

    const post = fetch.mock.calls.find(([url, init]) => url.endsWith('/api/admin/links') && init.method === 'POST');
    expect(JSON.parse(post[1].body)).toMatchObject({ url: storeTab.url, folderId: 1 });
    expect(post[1].headers['x-space-id']).toBe('7');
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ text: 'OK', tabId: 5 });
    expect(chrome.action.setBadgeText.mock.calls.every(([details]) => details.tabId === 5)).toBe(true);
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: SAVED_LOOKUP_STALE_MESSAGE, url: storeTab.url });
  });

  it('selects a destination, clears stale duplicates and saves to a new empty space', async () => {
    document.documentElement.innerHTML = await readFile(path.resolve('popup/popup.html'), 'utf8');
    const tab = { id: 5, url: 'https://page.example/a', title: 'Article' };
    const stored = { serverUrl: 'https://nono.example', token: 'fixture', spaceId: 1, lastFolderId: '11' };
    const chrome = {
      runtime: { getManifest: () => ({ version: '0.7.0' }), sendMessage: vi.fn(async () => undefined) },
      storage: { local: { get: async () => ({ ...stored }), set: async values => Object.assign(stored, values), remove: async () => {} } },
      permissions: { contains: async () => true },
      tabs: { query: async () => [tab], sendMessage: async () => ({ title: tab.title }) },
      action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
      i18n: { getUILanguage: () => 'en' },
    };
    const fetch = vi.fn(async (url, init) => {
      const home = init.headers['x-space-id'] === '1';
      if (url.endsWith('/api/auth/session')) return ok({ user: { username: 'fixture' } });
      if (url.endsWith('/api/admin/tokens/current')) return ok({ spaceId: 1, allSpaces: true,
        spaces: [{ id: 1, name: 'Home', isDefault: true }, { id: 2, name: 'Work', slug: 'work' }] });
      if (url.endsWith('/api/admin/folders')) return ok(home ? [{ id: 11, name: 'Reading' }] : []);
      if (init.method === 'POST') return ok({ id: 22, folderId: 32, url: tab.url, name: 'Saved' });
      return ok(home ? [{ id: 9, name: 'Previous', url: tab.url }] : []);
    });
    vi.stubGlobal('chrome', chrome);
    vi.stubGlobal('fetch', fetch);
    await import('../popup/popup.js');
    await vi.waitFor(() => expect(document.querySelector('#duplicateMessage').textContent).toContain('Previous'));
    const picker = document.querySelector('#spaceSelect');
    expect(picker.options).toHaveLength(2);
    document.querySelector('#settingsButton').click();
    expect(picker.closest('.hidden')).toBeNull();
    expect(document.querySelector('#enableSpaces').hasAttribute('href')).toBe(false);
    document.querySelector('#closeSettings').click();
    picker.value = '2';
    picker.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(document.querySelector('#folderSelect').value).toBe('inbox'));
    expect(document.querySelector('#duplicateMessage').textContent).toBe('');
    expect(stored.lastFolderId).toBeNull();
    document.querySelector('#saveBookmark').click();
    await vi.waitFor(() => expect(stored.lastFolderId).toBe('32'));
    const post = fetch.mock.calls.find(([, init]) => init.method === 'POST');
    expect(post[1].headers['x-space-id']).toBe('2');
    expect(JSON.parse(post[1].body)).not.toHaveProperty('folderId');
  });

  it('keeps the active connection while testing a new token and loads only the new space after saving', async () => {
    document.documentElement.innerHTML = await readFile(path.resolve('popup/popup.html'), 'utf8');
    const tab = { id: 5, url: 'https://page.example/a', title: 'Article' };
    const stored = { serverUrl: 'https://nono.example', token: 'old-fixture', spaceId: 1, lastFolderId: '11' };
    const chrome = {
      runtime: { getManifest: () => ({ version: '0.6.0' }), sendMessage: vi.fn(async () => undefined) },
      storage: { local: {
        get: async keys => Object.fromEntries(keys.map(key => [key, stored[key]])),
        set: async values => Object.assign(stored, values),
        remove: async key => { delete stored[key]; },
      } },
      permissions: { contains: async () => true, request: async () => true },
      tabs: { query: async () => [tab], sendMessage: async () => ({ title: 'Article' }) },
      action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
      i18n: { getUILanguage: () => 'en' },
    };
    const fetch = vi.fn(async (url, init) => {
      const old = init.headers.authorization === 'Bearer old-fixture';
      if (url.endsWith('/api/auth/session')) return ok({ user: { username: 'fixture' } });
      if (url.endsWith('/api/admin/tokens/current')) return ok({ expiresAt: null, spaceId: old ? 1 : 2 });
      if (url.endsWith('/api/admin/folders')) return ok([{ id: old ? 11 : 22, name: old ? 'Home' : 'Work' }]);
      if (url.endsWith('/api/admin/links')) return ok(old ? [{ id: 2, name: 'Previously saved', url: tab.url }] : []);
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('chrome', chrome);
    vi.stubGlobal('fetch', fetch);

    await import('../popup/popup.js');
    await vi.waitFor(() => expect(document.querySelector('#duplicateMessage').textContent).toContain('Previously saved'));
    stored[LAST_QUICK_SAVE_KEY] = { status: 'saved' };
    document.querySelector('#settingsButton').click();
    document.querySelector('#token').value = 'new-fixture';
    document.querySelector('#testConnection').click();
    await vi.waitFor(() => expect(document.querySelector('#tokenStatus').textContent).toContain('Bound space #2'));
    expect(stored).toMatchObject({ token: 'old-fixture', spaceId: 1, lastFolderId: '11', [CONNECTION_DRAFT_KEY]: { token: 'new-fixture' } });
    expect(document.querySelector('#boundSpace').textContent).toBe('Bound space #1');

    document.querySelector('#saveSettings').click();
    await vi.waitFor(() => expect(document.querySelector('#folderSelect').value).toBe('22'));
    expect(stored).toMatchObject({ token: 'new-fixture', spaceId: 2, lastFolderId: null, [LAST_QUICK_SAVE_KEY]: null });
    expect(document.querySelector('#boundSpace').textContent).toBe('Bound space #2');
    expect(document.querySelector('#duplicateMessage').textContent).toBe('');
  });
});

describe('background saved badge', () => {
  async function loadBackground({ tabs = [], lastFolderId } = {}) {
    const listeners = {};
    const on = (name) => ({ addListener: (fn) => { listeners[name] = fn; } });
    const stored = { serverUrl: 'https://nono.example', token: 'nono_token', [SAVED_BADGE_KEY]: true, lastFolderId };
    const badges = new Map(tabs.map((tab) => [tab.id, tab.badge]));
    const chrome = {
      runtime: { onInstalled: on('installed'), onStartup: on('startup'), onMessage: on('message') },
      storage: { local: { get: async (keys) => Object.fromEntries(keys.map((key) => [key, stored[key]])) }, onChanged: on('storage') },
      permissions: { contains: async () => true },
      contextMenus: { onClicked: on('menu') },
      commands: { onCommand: on('command') },
      tabs: { onActivated: on('activated'), onUpdated: on('updated'), get: async (tabId) => tabs.find((tab) => tab.id === tabId), query: async () => tabs },
      action: {
        setBadgeBackgroundColor: vi.fn(),
        setBadgeText: vi.fn(({ text, tabId }) => badges.set(tabId, text)),
        getBadgeText: async ({ tabId }) => badges.get(tabId) ?? '',
        setTitle: vi.fn(),
      },
      i18n: { getUILanguage: () => 'en' },
    };
    const fetch = vi.fn(async () => ok({ saved: false }));
    vi.stubGlobal('chrome', chrome);
    vi.stubGlobal('fetch', fetch);
    await import('../background.js');
    return { listeners, chrome, fetch, badges };
  }

  it('saves only the clicked URL without accessing the conversation or injecting scripts', async () => {
    const { listeners, fetch } = await loadBackground({ lastFolderId: '12' });
    const linkUrl = 'https://docs.example.org/article?q=1#notes';
    const tab = { id: 7, get url() { throw Error('read conversation URL'); }, get title() { throw Error('read conversation title'); } };
    await listeners.menu({ menuItemId: 'nono-save-link', linkUrl, selectionText: 'private' }, tab);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [endpoint, init] = fetch.mock.calls[0];
    expect(endpoint).toBe('https://nono.example/api/admin/links');
    expect(JSON.parse(init.body)).toEqual({ name: 'docs.example.org', nameMode: 'auto', folderId: 12, url: linkUrl, description: '' });
  });

  it('never falls back to saving the current page for invalid links or missing setup', async () => {
    const tab = { id: 7, url: 'https://chatgpt.com/c/private' };
    const { listeners, fetch, badges } = await loadBackground();
    for (const linkUrl of [undefined, 'javascript:alert(1)', 'https://user:pass@example.com/', 'not a URL', 'https://docs.example.org/']) {
      await listeners.menu({ menuItemId: 'nono-save-link', linkUrl }, tab);
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(badges.get(7)).toBe('!');
  });

  it('looks a page up again once the popup has saved it', async () => {
    const tab = { id: 3, url: 'https://example.com/a', active: true };
    const { listeners, fetch } = await loadBackground({ tabs: [tab] });
    await listeners.activated({ tabId: 3 });
    await listeners.activated({ tabId: 3 });
    expect(fetch).toHaveBeenCalledTimes(1);

    listeners.message({ type: SAVED_LOOKUP_STALE_MESSAGE, url: tab.url });
    await listeners.activated({ tabId: 3 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('takes the marks down when the setting is switched off', async () => {
    const { listeners, chrome, badges } = await loadBackground({ tabs: [{ id: 1, badge: '✓' }, { id: 2, badge: '!' }] });
    listeners.storage({ [SAVED_BADGE_KEY]: { oldValue: true, newValue: false } }, 'local');
    await vi.waitFor(() => expect(badges.get(1)).toBe(''));
    expect(badges.get(2)).toBe('!');
    expect(chrome.action.setBadgeText).toHaveBeenCalledTimes(1);
  });
});
