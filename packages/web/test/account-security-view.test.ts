import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useAuthStore } from '../src/stores/auth';
import { useConfirm, clearConfirmState } from '../src/composables/useConfirm';
import AccountView from '../src/views/admin/AccountView.vue';
import { setLocalePreference } from '../src/composables/useI18n';

const apiRequest = vi.fn();
const startRegistration = vi.fn();
const writeText = vi.fn();

vi.mock('@/api/client', () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
  jsonBody: (value: unknown) => JSON.stringify(value),
}));

vi.mock('@simplewebauthn/browser', () => ({
  startRegistration: (...args: unknown[]) => startRegistration(...args),
}));

const security = {
  passkeys: [{
    id: 'credential-1',
    name: 'Windows Hello',
    deviceType: 'multiDevice',
    backedUp: true,
    lastUsedAt: null,
    createdAt: '2026-07-18T01:00:00.000Z',
  }],
  sessions: [{
    id: 'session-1',
    current: true,
    userAgent: 'Chrome on Windows',
    ipAddress: '203.0.113.8',
    lastSeenAt: '2026-07-18T02:00:00.000Z',
    expiresAt: '2026-08-01T02:00:00.000Z',
    createdAt: '2026-07-18T01:30:00.000Z',
  }],
};

function installDefaultApiMock() {
  apiRequest.mockImplementation(async (url: string, options?: { method?: string }) => {
    if (url === '/api/admin/account') return { llmProvider: 'openai', llmModel: 'saved-model', hasLlmApiKey: false };
    if (url === '/api/admin/account/security') return security;
    if (url === '/api/admin/site' && !options?.method) return { guestAccessEnabled: false, guestAccessPasswordSet: false };
    if (url === '/api/admin/tokens' && !options?.method) return [];
    throw new Error(`Unexpected request: ${url}`);
  });
}

async function settle() {
  await flushPromises();
}

describe('AccountView security controls', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    clearConfirmState();
    apiRequest.mockReset();
    startRegistration.mockReset();
    writeText.mockReset();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    installDefaultApiMock();
  });

  it('formats account timestamps in the selected language while keeping Shanghai time', async () => {
    setLocalePreference('en');
    const wrapper = mount(AccountView);
    onTestFinished(() => { wrapper.unmount(); setLocalePreference('site'); });
    await settle();
    const passkey = wrapper.findAll('.security-row').find(row => row.text().includes('Windows Hello'))!;
    expect(passkey.text()).toContain('Jul 18, 2026');
    expect(passkey.text()).toContain('9:00 AM');
    setLocalePreference('zh');
    await settle();
    expect(passkey.text()).toContain('2026年7月18日');
    expect(passkey.text()).toContain('09:00');
  });

  it('shows personal identity and membership tier without embedding platform user management', async () => {
    useAuthStore().user = {
      id: 1,
      username: 'alice',
      displayName: 'Alice',
      email: 'alice@example.com',
      role: 'admin',
      isOwner: true,
      membership: 'vip',
      vipExpiresAt: null,
    };
    const wrapper = mount(AccountView);
    await settle();

    expect(wrapper.findAll('[role="tab"]').map((tab) => tab.text())).toEqual(['登录与安全', '开屏密码', 'MCP', '浏览器插件']);
    expect(wrapper.find('[data-testid="registration-form"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="account-profile-summary"]').text()).toContain('/alice');
    expect(wrapper.get('[data-testid="account-profile-summary"]').text()).toContain('VIP');
    expect(apiRequest.mock.calls.some(([url]) => url === '/api/admin/users' || url === '/api/admin/config')).toBe(false);
  });

  it('shows when each API token was last used', async () => {
    installDefaultApiMock();
    const fallback = apiRequest.getMockImplementation()!;
    apiRequest.mockImplementation(async (url: string, options?: { method?: string }) => {
      if (url === '/api/admin/tokens' && !options?.method) {
        return [
          { id: 1, name: 'Used', token: 'nono_a...', scopes: ['bookmarks:read'], expiresAt: null, lastUsedAt: '2026-10-01T02:00:00.000Z', createdAt: '2026-09-01T00:00:00.000Z' },
          { id: 2, name: 'Idle', token: 'nono_b...', scopes: ['bookmarks:read'], expiresAt: null, lastUsedAt: null, createdAt: '2026-09-01T00:00:00.000Z' },
        ];
      }
      return fallback(url, options);
    });
    const wrapper = mount(AccountView);
    await settle();

    const labels = wrapper.findAll('[data-testid="token-last-used"]').map((item) => item.text());
    expect(labels[0]).toContain('最后使用');
    expect(labels[1]).toBe('从未使用');
  });

  it('shows passkeys and keeps login devices at the bottom of the sign-in security card', async () => {
    const wrapper = mount(AccountView);
    await settle();

    expect(wrapper.text()).toContain('Windows Hello');
    expect(wrapper.text()).toContain('Chrome on Windows');
    expect(wrapper.text()).toContain('当前设备');
    const securitySections = wrapper.get('[data-testid="account-security-card"]').findAll('.admin-section');
    expect(securitySections.at(-1)?.attributes('data-testid')).toBe('login-devices-section');
    expect(wrapper.get('[data-testid="account-access-card"]').find('[data-testid="api-token-section"]').exists()).toBe(true);
  });

  it('splits the account page into personal security and access tabs and opens access from #api-tokens links', async () => {
    useAuthStore().user = { id: 1, username: 'admin', displayName: 'Admin', email: 'admin@example.com', role: 'admin' };
    window.location.hash = '#api-tokens';
    onTestFinished(() => { window.location.hash = ''; });
    const wrapper = mount(AccountView);
    await settle();

    expect(wrapper.findAll('[role="tab"]').map((tab) => tab.text())).toEqual(['登录与安全', '开屏密码', 'MCP', '浏览器插件']);
    expect(wrapper.get('[data-testid="admin-tab-extension"]').attributes('aria-selected')).toBe('true');
    expect(wrapper.get<HTMLElement>('[data-testid="account-access-card"]').element.style.display).toBe('');
    expect(wrapper.get<HTMLElement>('[data-testid="account-security-card"]').element.style.display).toBe('none');

    await wrapper.get('[data-testid="admin-tab-security"]').trigger('click');
    expect(wrapper.get<HTMLElement>('[data-testid="account-security-card"]').element.style.display).toBe('');
    expect(wrapper.get<HTMLElement>('[data-testid="account-access-card"]').element.style.display).toBe('none');
  });

  it('keeps the same two personal tabs for regular members', async () => {
    const wrapper = mount(AccountView);
    await settle();

    expect(wrapper.findAll('[role="tab"]').map((tab) => tab.text())).toEqual(['登录与安全', '开屏密码', 'MCP', '浏览器插件']);
    expect(wrapper.get<HTMLElement>('[data-testid="account-security-card"]').element.style.display).toBe('');
  });

  it('registers a passkey with the browser and adds it to the list', async () => {
    apiRequest.mockImplementation(async (url: string, options?: { method?: string }) => {
      if (url === '/api/admin/account') return { llmProvider: 'openai', llmModel: 'saved-model', hasLlmApiKey: false };
      if (url === '/api/admin/account/security') return { passkeys: [], sessions: [] };
      if (url === '/api/admin/site' && !options?.method) return { guestAccessEnabled: false, guestAccessPasswordSet: false };
      if (url === '/api/admin/tokens' && !options?.method) return [];
      if (url === '/api/admin/account/passkeys/options') return { options: { challenge: 'register-challenge' }, challengeId: 'challenge-1' };
      if (url === '/api/admin/account/passkeys') return { ...security.passkeys[0], name: 'My phone' };
      throw new Error(`Unexpected request: ${url}`);
    });
    startRegistration.mockResolvedValue({ id: 'credential-1', response: {} });
    const wrapper = mount(AccountView);
    await settle();

    await wrapper.get('[data-testid="passkey-name"]').setValue('My phone');
    await wrapper.get('[data-testid="add-passkey"]').trigger('click');
    await settle();

    expect(startRegistration).toHaveBeenCalledWith({ optionsJSON: { challenge: 'register-challenge' } });
    expect(apiRequest).toHaveBeenCalledWith('/api/admin/account/passkeys', {
      method: 'POST',
      body: JSON.stringify({ challengeId: 'challenge-1', name: 'My phone', response: { id: 'credential-1', response: {} } }),
    });
    expect(wrapper.text()).toContain('My phone');
  });

  it('reloads login devices after a password change signs out the other sessions', async () => {
    const otherSession = { ...security.sessions[0], id: 'session-2', current: false, userAgent: 'Safari on iPhone' };
    let sessions = [...security.sessions, otherSession];
    apiRequest.mockImplementation(async (url: string, options?: { method?: string }) => {
      if (url === '/api/admin/account/security') return { passkeys: [], sessions };
      if (url === '/api/admin/site') return { guestAccessEnabled: false, guestAccessPasswordSet: false };
      if (url === '/api/admin/tokens') return [];
      if (url === '/api/admin/account/password' && options?.method === 'PUT') {
        sessions = sessions.filter((session) => session.current);
        return { ok: true };
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const wrapper = mount(AccountView);
    await settle();
    expect(wrapper.text()).toContain('Safari on iPhone');

    await wrapper.get('#account-password-form').trigger('submit');
    await settle();

    expect(apiRequest).toHaveBeenCalledWith('/api/admin/account/password', expect.objectContaining({ method: 'PUT' }));
    expect(wrapper.text()).not.toContain('Safari on iPhone');
    expect(wrapper.text()).toContain('Chrome on Windows');
  });

  it('edits all splash settings from one tab', async () => {
    apiRequest.mockImplementation(async (url: string, options?: { method?: string }) => {
      if (url === '/api/admin/account') return { llmProvider: 'openai', llmModel: 'saved-model', hasLlmApiKey: false };
      if (url === '/api/admin/account/security') return { passkeys: [], sessions: [] };
      if (url === '/api/admin/tokens') return [];
      if (url === '/api/admin/site' && options?.method === 'PUT') return { guestAccessEnabled: true, guestAccessPasswordSet: true };
      if (url === '/api/admin/site') return { guestAccessEnabled: false, guestAccessPasswordSet: false };
      throw new Error(`Unexpected request: ${url}`);
    });
    const original = apiRequest.getMockImplementation()!;
    apiRequest.mockImplementation(async (url, options) => url === '/api/admin/spaces/access' ? { items: [
      { id: 1, name: 'Home', isDefault: true, splashEnabled: true, guestAccessEnabled: true, guestAccessPasswordSet: true },
      { id: 20, name: 'Work', slug: 'work', splashEnabled: false, guestAccessEnabled: false },
    ] } : original(url, options));
    const wrapper = mount(AccountView);
    await wrapper.get('#splash-tab').trigger('click');
    await settle();
    const [home, work] = wrapper.findAll('.guest-access-section');
    expect(home.get('input').element.checked).toBe(true);
    expect(work.get('[data-testid="guest-access-enabled"]').attributes('disabled')).toBeDefined();
    await work.get('[data-testid="splash-enabled"]').setValue(true);
    await work.get('[data-testid="guest-access-enabled"]').setValue(true);
    await work.get('[data-testid="guest-access-password"]').setValue('nono');
    await work.trigger('submit');
    await settle();
    expect(apiRequest).toHaveBeenCalledWith('/api/admin/site', {
      method: 'PUT',
      headers: { 'x-space-id': '20' },
      body: JSON.stringify({ splashEnabled: true, guestAccessEnabled: true, guestAccessPassword: 'nono' }),
    });
  });

  it('separates model settings from MCP and supports per-device scopes and one-time header copy', async () => {
    const hash = window.location.hash;
    onTestFinished(() => { window.location.hash = hash; });
    window.location.hash = '#mcp';
    apiRequest.mockImplementation(async (url: string, options?: { method?: string; body: string }) => {
      if (url === '/api/admin/account/security') return security;
      if (url === '/api/admin/tokens') return [];
      if (url === '/api/mcp/connections') return { items: [] };
      if (url === '/api/mcp/tokens' && options?.method === 'POST') {
        return { item: { id: 'phone', suffix: 'test', ...JSON.parse(options.body) }, token: 'nono_mcp_once_test' };
      }
      if (url === '/api/mcp/tokens') return { items: [] };
      if (url === '/api/mcp/tokens/phone') return { ok: true };
      throw new Error('Unexpected request ' + url);
    });
    const wrapper = mount(AccountView);
    await settle();
    expect(apiRequest).not.toHaveBeenCalledWith('/api/admin/account');
    const inputs = wrapper.findAll<HTMLInputElement>('.scope-options input');
    expect(inputs.map(input => input.element.checked)).toEqual([true, true, true]);
    expect(inputs[0].element.disabled).toBe(true);
    await inputs[2].setValue(false);
    await wrapper.get('#mcp-device').setValue('Phone');
    await wrapper.get('.device-form').trigger('submit');
    await settle();
    expect(apiRequest).toHaveBeenCalledWith('/api/mcp/tokens', {
      method: 'POST', body: JSON.stringify({ name: 'Phone', days: 90, scopes: ['bookmarks:read', 'bookmarks:write'] }),
    });
    expect(inputs[2].element.checked).toBe(true);
    const dialog = wrapper.get('[data-testid="created-mcp-token-modal"]');
    await dialog.get('[data-testid="copy-mcp-header"]').trigger('click');
    expect(writeText).toHaveBeenCalledWith('Authorization: Bearer nono_mcp_once_test');
    await dialog.get('header button').trigger('click');
    expect(wrapper.html()).not.toContain('nono_mcp_once_test');
    expect(wrapper.get('.mcp-tokens article').text()).toContain('••••test');
    const revoke = wrapper.get('.mcp-tokens article button');
    await revoke.trigger('click');
    await revoke.trigger('click');
    await settle();
    expect(apiRequest).toHaveBeenCalledWith('/api/mcp/tokens/phone', { method: 'DELETE' });
    expect(wrapper.find('.mcp-tokens article').exists()).toBe(false);
    wrapper.unmount();
    installDefaultApiMock();
    window.location.hash = '#llm';
    const plugin = mount(AccountView);
    await settle();
    expect(plugin.find('#extension [data-testid="llm-base-url"]').exists()).toBe(true);
    expect(plugin.find('.mcp-tokens').exists()).toBe(false);
    plugin.unmount();
  });

  it('requires confirmation to enable all spaces on the linked legacy extension token', async () => {
    const original = location.href;
    history.replaceState({}, '', '?extensionToken=8#extension');
    onTestFinished(() => history.replaceState({}, '', original));
    const legacy = { name: 'Laptop', token: 'prefix...', id: 8, spaceId: 1, scopes: ['bookmarks:read'] };
    apiRequest.mockImplementation(async url => {
      if (url === '/api/admin/account/security') return security;
      if (url === '/api/admin/tokens') return [{ ...legacy, id: 9, name: 'Other' }, legacy];
      if (url === '/api/admin/tokens/8') return { ...legacy, allSpaces: true };
      return {};
    });
    const wrapper = mount(AccountView);
    await settle();
    const row = wrapper.get('.token-row.highlighted');
    expect(row.text()).toContain('Laptop');
    await row.get('.enable-spaces').trigger('click');
    expect(apiRequest).not.toHaveBeenCalledWith('/api/admin/tokens/8', expect.anything());
    useConfirm().accept();
    await settle();
    expect(apiRequest).toHaveBeenCalledWith('/api/admin/tokens/8', { method: 'PATCH', body: JSON.stringify({ allSpaces: true }) });
    expect(row.find('.enable-spaces').exists()).toBe(false);
    expect(wrapper.findAll('.enable-spaces')).toHaveLength(1);
    wrapper.unmount();
  });

  it('creates a compact API token and opens a one-time copy dialog', async () => {
    apiRequest.mockImplementation(async (url: string, options?: { method?: string }) => {
      if (url === '/api/admin/account') return { llmProvider: 'openai', llmModel: 'saved-model', hasLlmApiKey: false };
      if (url === '/api/admin/account/security') return { passkeys: [], sessions: [] };
      if (url === '/api/admin/site') return { guestAccessEnabled: false, guestAccessPasswordSet: false };
      if (url === '/api/admin/tokens' && options?.method === 'POST') {
        return { id: 7, name: 'Chrome', token: 'nono_once_secret', scopes: ['bookmarks:read'], expiresAt: null };
      }
      if (url === '/api/admin/tokens') return [];
      throw new Error(`Unexpected request: ${url}`);
    });
    const wrapper = mount(AccountView);
    await settle();

    expect(wrapper.find('.token-summary-grid').exists()).toBe(false);
    await wrapper.get('[data-testid="token-name"]').setValue('Chrome');
    await wrapper.vm.$nextTick();
    await wrapper.get('[data-testid="create-api-token"]').trigger('click');
    await settle();

    expect(apiRequest).toHaveBeenCalledWith('/api/admin/tokens', expect.objectContaining({ method: 'POST' }));
    expect(wrapper.get('[data-testid="created-api-token-modal"]').text()).toContain('nono_once_secret');
    await wrapper.get('[data-testid="copy-created-api-token"]').trigger('click');
    await settle();
    expect(writeText).toHaveBeenCalledWith('nono_once_secret');
  });
});
