import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../src/stores/auth';
import { clearConfirmState, useConfirm } from '../src/composables/useConfirm';
import LoginView from '../src/views/LoginView.vue';
import RegisterView from '../src/views/RegisterView.vue';
import PlatformUsersView from '../src/views/platform/PlatformUsersView.vue';
import PlatformGroupsView from '../src/views/platform/PlatformGroupsView.vue';
import PlatformPlansView from '../src/views/platform/PlatformPlansView.vue';
import PlatformAttributesView from '../src/views/platform/PlatformAttributesView.vue';
import PlatformPermissionsView from '../src/views/platform/PlatformPermissionsView.vue';
import PlatformRegistrationView from '../src/views/platform/PlatformRegistrationView.vue';
import PlatformLoginPolicyView from '../src/views/platform/PlatformLoginPolicyView.vue';
import type { AccessPolicyPayload, ComputedAccess, ManagedUser } from '../src/api/types';

const apiRequest = vi.fn();

vi.mock('@/api/client', () => ({
  apiRequest: (...args: unknown[]) => apiRequest(...args),
  jsonBody: (value: unknown) => JSON.stringify(value),
}));

const samplePolicy: AccessPolicyPayload = {
  platformPermissions: ['users:read', 'users:manage', 'audit:read'],
  businessPermissions: ['bookmarks:read', 'bookmarks:write', 'mcp:access'],
  hardLimits: { spaces: 100, bookmarks: 100_000, folders: 10_000, batch: 10 },
  groups: [
    { id: 'beta', name: 'Beta Testers', businessRules: { 'mcp:access': 'allow' }, quotaOverrides: { spaces: 6 } },
  ],
  attributes: [
    { key: 'dept', label: 'Department', type: 'text' },
    { key: 'tier', label: 'Tier', type: 'enum', options: ['alpha', 'ga'] },
  ],
  plans: {
    standard: { businessRules: { 'bookmarks:read': 'allow', 'bookmarks:write': 'allow' }, quotaOverrides: { spaces: 3, bookmarks: 5000, folders: 1000, batch: 10 } },
    vip: { businessRules: { 'bookmarks:read': 'allow', 'bookmarks:write': 'allow', 'mcp:access': 'allow' }, quotaOverrides: { spaces: 10, bookmarks: 20000, folders: 5000, batch: 10 } },
  },
  disabledBusinessPermissions: [],
};

const ownerUser: ManagedUser = {
  id: 1,
  username: 'nono',
  email: 'nono@example.test',
  displayName: 'Site Owner',
  role: 'admin',
  isOwner: true,
  status: 'active',
  membership: 'vip',
  vipExpiresAt: null,
  platformPermissions: ['users:read', 'users:manage', 'audit:read'],
  assignedMembership: 'vip',
  assignedPlatformPermissions: ['users:read', 'users:manage', 'audit:read'],
  emailVerifiedAt: null,
  groupMemberships: [],
  attributes: {},
  businessRules: {},
  quotaOverrides: {},
};

const memberUser: ManagedUser = {
  id: 2,
  username: 'alice',
  email: 'alice@example.test',
  displayName: 'Alice',
  role: 'user',
  isOwner: false,
  status: 'active',
  membership: 'standard',
  vipExpiresAt: null,
  platformPermissions: [],
  assignedMembership: 'standard',
  assignedPlatformPermissions: [],
  emailVerifiedAt: null,
  groupMemberships: [{ groupId: 'beta', expiresAt: null }],
  attributes: { dept: 'Engineering' },
  businessRules: {},
  quotaOverrides: {},
};

const delegatedAdminUser: ManagedUser = {
  id: 3,
  username: 'bob',
  email: 'bob@example.test',
  displayName: 'Bob',
  role: 'admin',
  isOwner: false,
  status: 'active',
  membership: 'standard',
  vipExpiresAt: null,
  platformPermissions: ['users:read', 'users:manage'],
  assignedMembership: 'standard',
  assignedPlatformPermissions: ['users:manage'],
  emailVerifiedAt: null,
  groupMemberships: [],
  attributes: {},
  businessRules: {},
  quotaOverrides: {},
};

const sampleAccess: ComputedAccess = {
  membership: 'standard',
  vipExpiresAt: null,
  platformPermissions: [],
  permissions: {
    'bookmarks:read': { allowed: true, source: 'plan:standard', expiresAt: null },
    'bookmarks:write': { allowed: true, source: 'plan:standard', expiresAt: null },
    'mcp:access': { allowed: true, source: 'group:beta', expiresAt: null },
  },
  quotas: {
    spaces: { limit: 6, configured: 6, source: 'group:beta', expiresAt: null },
    bookmarks: { limit: 5000, configured: 5000, source: 'plan:standard', expiresAt: null },
    folders: { limit: 1000, configured: 1000, source: 'plan:standard', expiresAt: null },
    batch: { limit: 10, configured: 10, source: 'plan:standard', expiresAt: null },
  },
};

describe('registration and login flows', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    clearConfirmState();
    apiRequest.mockReset();
  });

  it('shows register link on LoginView only when registrationOpen is true', async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.registrationOpen = false;
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/login', component: LoginView },
        { path: '/register', component: RegisterView },
        { path: '/setup', component: { template: '<div />' } },
      ],
    });
    await router.push('/login');
    await router.isReady();

    const wrapper = mount(LoginView, { global: { plugins: [router] } });
    expect(wrapper.find('[data-testid="register-link"]').exists()).toBe(false);

    auth.registrationOpen = true;
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-testid="register-link"]').attributes('href')).toBe('/register');
    wrapper.unmount();
  });

  it('blocks registration UI when closed, previews address, validates reserved names, and submits when open', async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.registrationOpen = false;
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/register', component: RegisterView },
        { path: '/login', component: { template: '<main>Login</main>' } },
      ],
    });
    await router.push('/register');
    await router.isReady();

    const closedWrapper = mount(RegisterView, { global: { plugins: [router] } });
    expect(closedWrapper.find('[data-testid="registration-closed"]').exists()).toBe(true);
    expect(closedWrapper.find('[data-testid="register-submit"]').exists()).toBe(false);
    closedWrapper.unmount();

    auth.registrationOpen = true;
    apiRequest.mockResolvedValueOnce({ user: { id: 9, username: 'alice_01', email: 'alice@example.test', displayName: '爱丽丝', role: 'user' } });
    const openWrapper = mount(RegisterView, { global: { plugins: [router] } });

    await openWrapper.get('[data-testid="register-username"]').setValue('dashboard');
    expect(openWrapper.get('[data-testid="address-error"]').text()).toContain('系统保留路径');
    expect(openWrapper.get('[data-testid="register-submit"]').attributes('disabled')).toBeDefined();

    await openWrapper.get('[data-testid="register-username"]').setValue('Alice');
    expect(openWrapper.find('[data-testid="address-error"]').exists()).toBe(true);

    await openWrapper.get('[data-testid="register-username"]').setValue('alice_01');
    expect(openWrapper.get('[data-testid="address-preview"]').text()).toContain('/alice_01');
    await openWrapper.get('[data-testid="register-email"]').setValue('alice@example.test');
    await openWrapper.get('[data-testid="register-display-name"]').setValue('爱丽丝');
    await openWrapper.get('[data-testid="register-password"]').setValue('StrongPass2026');

    await openWrapper.get('form').trigger('submit');
    await flushPromises();

    expect(apiRequest).toHaveBeenCalledWith('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: 'alice_01', email: 'alice@example.test', displayName: '爱丽丝', password: 'StrongPass2026' }),
    });
    expect(router.currentRoute.value.path).toBe('/login');
    openWrapper.unmount();
  });

  it('supports invite-only and email verification controls on RegisterView', async () => {
    const auth = useAuthStore();
    auth.loaded = true;
    auth.registrationOpen = true;
    auth.registration = { inviteOnly: true, verifyEmail: true };
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/register', component: RegisterView },
        { path: '/login', component: { template: '<main>Login</main>' } },
      ],
    });
    await router.push('/register');
    await router.isReady();

    apiRequest
      .mockResolvedValueOnce({ expiresIn: 600, retryAfter: 60 })
      .mockResolvedValueOnce({ user: { id: 10, username: 'bob_01', email: 'bob@example.test', displayName: 'Bob', role: 'user' } });

    const wrapper = mount(RegisterView, { global: { plugins: [router] } });
    await wrapper.get('[data-testid="register-username"]').setValue('bob_01');
    await wrapper.get('[data-testid="register-email"]').setValue('bob@example.test');
    await wrapper.get('[data-testid="register-password"]').setValue('StrongPass2026');
    await wrapper.get('[data-testid="register-invite"]').setValue('INVITE-XYZ');

    await wrapper.get('[data-testid="send-email-code"]').trigger('click');
    await flushPromises();
    expect(apiRequest).toHaveBeenNthCalledWith(1, '/api/auth/email-code', {
      method: 'POST',
      body: JSON.stringify({ email: 'bob@example.test', inviteCode: 'INVITE-XYZ' }),
    });

    await wrapper.get('[data-testid="register-code"]').setValue('123456');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(apiRequest).toHaveBeenNthCalledWith(2, '/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        username: 'bob_01',
        email: 'bob@example.test',
        password: 'StrongPass2026',
        inviteCode: 'INVITE-XYZ',
        emailCode: '123456',
      }),
    });
    wrapper.unmount();
  });
});

describe('dual-console routing and role guards', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.resetModules();
    apiRequest.mockReset();
  });

  it('redirects regular users from /admin to /dashboard and forwards legacy /admin/links to /dashboard/links', async () => {
    apiRequest.mockResolvedValue({
      authenticated: true,
      setupRequired: false,
      registrationOpen: true,
      user: memberUser,
    });
    const { router } = await import('../src/router/index');

    await router.push('/admin/users');
    expect(router.currentRoute.value.path).toBe('/dashboard');

    await router.push('/admin/links?health=issues#bookmark-tools');
    expect(router.currentRoute.value.fullPath).toBe('/dashboard/links?health=issues#bookmark-tools');
  });

  it('restricts delegated users:read admin from owner-only and audit routes', async () => {
    apiRequest.mockResolvedValue({
      authenticated: true,
      setupRequired: false,
      user: { ...delegatedAdminUser, platformPermissions: ['users:read'] },
    });
    const { router } = await import('../src/router/index');

    await router.push('/admin/users');
    expect(router.currentRoute.value.path).toBe('/admin/users');

    await router.push('/admin/registration');
    expect(router.currentRoute.value.path).toBe('/admin');

    await router.push('/admin/audit');
    expect(router.currentRoute.value.path).toBe('/admin');
  });
});

describe('platform administration views', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    clearConfirmState();
    apiRequest.mockReset();
  });

  it('PlatformUsersView inspects effective access, updates member VIP/groups as owner, and scopes delegated admin edits', async () => {
    useAuthStore().user = ownerUser;
    apiRequest.mockImplementation(async (url: string, options?: { method?: string; body?: string }) => {
      if (url === '/api/admin/users') return [ownerUser, memberUser, delegatedAdminUser];
      if (url === '/api/admin/permissions') return samplePolicy;
      if (url === '/api/admin/users/2/access') return sampleAccess;
      if (url === '/api/admin/users/2' && options?.method === 'PUT') {
        const body = JSON.parse(options.body || '{}');
        return { ...memberUser, ...body, assignedMembership: body.membership ?? memberUser.assignedMembership };
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    const wrapper = mount(PlatformUsersView);
    await flushPromises();

    await wrapper.get('[data-testid="inspect-user-2"]').trigger('click');
    await flushPromises();

    expect(wrapper.get('[data-testid="detail-effective-access"]').text()).toContain('group:beta');
    await wrapper.get('[data-testid="detail-membership"]').setValue('vip');
    await wrapper.get('[data-testid="detail-biz-rule-bookmarks:write"]').setValue('deny');
    await wrapper.get('[data-testid="save-user-detail"]').trigger('click');
    await flushPromises();

    const saveCall = apiRequest.mock.calls.find(([url, opts]) => url === '/api/admin/users/2' && opts?.method === 'PUT');
    expect(saveCall).toBeTruthy();
    expect(JSON.parse(saveCall![1].body)).toMatchObject({
      membership: 'vip',
      businessRules: { 'bookmarks:write': 'deny' },
    });

    // Batch preview skips protected owner when disabling selected accounts.
    await wrapper.get('[data-testid="select-user-1"]').setValue(true);
    await wrapper.get('[data-testid="select-user-2"]').setValue(true);
    await wrapper.get('[data-testid="batch-action-select"]').setValue('disable');
    await wrapper.get('[data-testid="batch-preview-btn"]').trigger('click');
    expect(wrapper.get('[data-testid="batch-preview-summary"]').text()).toContain('1');
    wrapper.unmount();

    // Delegated users:manage admin only sends allowed fields (no role/membership/groupMemberships).
    apiRequest.mockClear();
    useAuthStore().user = delegatedAdminUser;
    const delegatedWrapper = mount(PlatformUsersView);
    await flushPromises();
    await delegatedWrapper.get('[data-testid="inspect-user-2"]').trigger('click');
    await flushPromises();
    await delegatedWrapper.get('[data-testid="detail-display-name"]').setValue('Alice Updated');
    await delegatedWrapper.get('[data-testid="save-user-detail"]').trigger('click');
    await flushPromises();

    const delegatedSave = apiRequest.mock.calls.find(([url, opts]) => url === '/api/admin/users/2' && opts?.method === 'PUT');
    expect(delegatedSave).toBeTruthy();
    const delegatedPayload = JSON.parse(delegatedSave![1].body);
    expect(delegatedPayload).toMatchObject({ displayName: 'Alice Updated', email: 'alice@example.test', status: 'active' });
    expect(delegatedPayload).not.toHaveProperty('membership');
    expect(delegatedPayload).not.toHaveProperty('role');
    expect(delegatedPayload).not.toHaveProperty('groupMemberships');
    delegatedWrapper.unmount();
  });

  it('PlatformGroupsView creates and deletes user groups via /api/admin/permissions/groups/:id', async () => {
    useAuthStore().user = ownerUser;
    apiRequest.mockImplementation(async (url: string, options?: { method?: string; body?: string }) => {
      if (url === '/api/admin/permissions') return samplePolicy;
      if (url === '/api/admin/users') return [ownerUser, memberUser];
      if (url === '/api/admin/permissions/groups/ops' && options?.method === 'PUT') {
        return { id: 'ops', ...JSON.parse(options.body || '{}') };
      }
      if (url === '/api/admin/permissions/groups/beta' && options?.method === 'DELETE') return { ok: true };
      throw new Error(`Unexpected request: ${url}`);
    });

    const wrapper = mount(PlatformGroupsView);
    await flushPromises();

    await wrapper.get('[data-testid="group-id"]').setValue('ops');
    await wrapper.get('[data-testid="group-name"]').setValue('Operations');
    await wrapper.get('[data-testid="group-rule-mcp:access"]').setValue('allow');
    await wrapper.get('[data-testid="group-quota-mode-spaces"]').setValue('custom');
    await wrapper.get('[data-testid="group-quota-value-spaces"]').setValue(12);
    await wrapper.get('[data-testid="group-form"]').trigger('submit');
    await flushPromises();

    expect(apiRequest).toHaveBeenCalledWith('/api/admin/permissions/groups/ops', {
      method: 'PUT',
      body: JSON.stringify({ name: 'Operations', businessRules: { 'mcp:access': 'allow' }, quotaOverrides: { spaces: 12 } }),
    });
    expect(wrapper.find('[data-testid="group-row-ops"]').exists()).toBe(true);

    await wrapper.get('[data-testid="delete-group-beta"]').trigger('click');
    useConfirm().accept();
    await flushPromises();
    expect(apiRequest).toHaveBeenCalledWith('/api/admin/permissions/groups/beta', { method: 'DELETE' });
    wrapper.unmount();
  });

  it('PlatformPlansView saves VIP plan quotas and lists VIP members', async () => {
    useAuthStore().user = ownerUser;
    apiRequest.mockImplementation(async (url: string, options?: { method?: string; body?: string }) => {
      if (url === '/api/admin/permissions') return samplePolicy;
      if (url === '/api/admin/users') return [ownerUser, memberUser];
      if (url === '/api/admin/permissions/plans/vip' && options?.method === 'PUT') return JSON.parse(options.body || '{}');
      throw new Error(`Unexpected request: ${url}`);
    });

    const wrapper = mount(PlatformPlansView, { global: { stubs: { RouterLink: true } } });
    await flushPromises();

    expect(wrapper.text()).toContain('Site Owner');
    await wrapper.get('[data-testid="plan-vip-quota-value-spaces"]').setValue(25);
    await wrapper.get('[data-testid="plan-form-vip"]').trigger('submit');
    await flushPromises();

    expect(apiRequest).toHaveBeenCalledWith('/api/admin/permissions/plans/vip', expect.objectContaining({
      method: 'PUT',
      body: expect.stringContaining('"spaces":25'),
    }));
    wrapper.unmount();
  });

  it('PlatformAttributesView creates an enum attribute and deletes an attribute', async () => {
    useAuthStore().user = ownerUser;
    apiRequest.mockImplementation(async (url: string, options?: { method?: string; body?: string }) => {
      if (url === '/api/admin/permissions') return samplePolicy;
      if (url === '/api/admin/permissions/attributes/source' && options?.method === 'PUT') {
        return { key: 'source', ...JSON.parse(options.body || '{}') };
      }
      if (url === '/api/admin/permissions/attributes/dept' && options?.method === 'DELETE') return { ok: true };
      throw new Error(`Unexpected request: ${url}`);
    });

    const wrapper = mount(PlatformAttributesView);
    await flushPromises();

    await wrapper.get('[data-testid="attribute-key"]').setValue('source');
    await wrapper.get('[data-testid="attribute-label"]').setValue('Invite Source');
    await wrapper.get('[data-testid="attribute-type"]').setValue('enum');
    await wrapper.get('[data-testid="attribute-options"]').setValue('invite, direct');
    await wrapper.get('[data-testid="attribute-form"]').trigger('submit');
    await flushPromises();

    expect(apiRequest).toHaveBeenCalledWith('/api/admin/permissions/attributes/source', {
      method: 'PUT',
      body: JSON.stringify({ label: 'Invite Source', type: 'enum', options: ['invite', 'direct'] }),
    });
    expect(wrapper.find('[data-testid="attribute-row-source"]').exists()).toBe(true);

    await wrapper.get('[data-testid="delete-attribute-dept"]').trigger('click');
    useConfirm().accept();
    await flushPromises();
    expect(apiRequest).toHaveBeenCalledWith('/api/admin/permissions/attributes/dept', { method: 'DELETE' });
    wrapper.unmount();
  });

  it('PlatformPermissionsView saves global feature switches and inspects effective access', async () => {
    useAuthStore().user = ownerUser;
    apiRequest.mockImplementation(async (url: string, options?: { method?: string; body?: string }) => {
      if (url === '/api/admin/permissions') return samplePolicy;
      if (url === '/api/admin/users') return [ownerUser, memberUser, delegatedAdminUser];
      if (url.endsWith('/access')) return sampleAccess;
      if (url === '/api/admin/permissions/features' && options?.method === 'PUT') return JSON.parse(options.body || '{}');
      throw new Error(`Unexpected request: ${url}`);
    });

    const wrapper = mount(PlatformPermissionsView);
    await flushPromises();

    await wrapper.get('[data-testid="feature-enabled-mcp:access"]').setValue(false);
    await wrapper.get('[data-testid="save-features"]').trigger('click');
    await flushPromises();

    expect(apiRequest).toHaveBeenCalledWith('/api/admin/permissions/features', {
      method: 'PUT',
      body: JSON.stringify({ disabledBusinessPermissions: ['mcp:access'] }),
    });
    expect(wrapper.get('[data-testid="effective-inspector-result"]').text()).toContain('group:beta');
    wrapper.unmount();
  });

  it('PlatformRegistrationView and PlatformLoginPolicyView update /api/admin/config and revoke sessions', async () => {
    const auth = useAuthStore();
    auth.user = ownerUser;
    auth.setupRequired = false;
    apiRequest.mockImplementation(async (url: string, options?: { method?: string; body?: string }) => {
      if (url === '/api/admin/config' && !options?.method) return { allowRegistration: false, settings: { theme: 'auto' } };
      if (url === '/api/admin/config' && options?.method === 'PUT') return JSON.parse(options.body || '{}');
      if (url === '/api/admin/login-policy' && !options?.method) return { loginMethods: ['password', 'passkey'], ownerPasswordAvailable: true, ownerPasskeyAvailable: true };
      if (url === '/api/admin/login-policy' && options?.method === 'PUT') return { ...JSON.parse(options.body || '{}'), ownerPasswordAvailable: true, ownerPasskeyAvailable: true };
      if (url === '/api/admin/users') return [ownerUser, memberUser];
      if (url === '/api/admin/users/2/revoke-sessions' && options?.method === 'POST') return { ok: true };
      throw new Error(`Unexpected request: ${url}`);
    });

    const regWrapper = mount(PlatformRegistrationView);
    await flushPromises();
    await regWrapper.get('[data-testid="allow-registration"]').setValue(true);
    await regWrapper.get('[data-testid="registration-form"]').trigger('submit');
    await flushPromises();

    expect(apiRequest).toHaveBeenCalledWith('/api/admin/config', {
      method: 'PUT',
      body: JSON.stringify({ allowRegistration: true }),
    });
    expect(auth.registrationOpen).toBe(true);
    regWrapper.unmount();

    const loginWrapper = mount(PlatformLoginPolicyView);
    await flushPromises();
    await loginWrapper.get('[data-testid="login-method-passkey"]').setValue(false);
    await loginWrapper.get('[data-testid="save-login-methods"]').trigger('click');
    await flushPromises();
    expect(apiRequest).toHaveBeenCalledWith('/api/admin/login-policy', {
      method: 'PUT',
      body: JSON.stringify({ loginMethods: ['password'] }),
    });
    expect(auth.loginMethods).toEqual(['password']);

    await loginWrapper.get('[data-testid="login-policy-theme"]').setValue('dark');
    await loginWrapper.get('form').trigger('submit');
    await flushPromises();

    expect(apiRequest).toHaveBeenCalledWith('/api/admin/config', {
      method: 'PUT',
      body: JSON.stringify({ settings: { theme: 'dark' } }),
    });

    await loginWrapper.get('[data-testid="revoke-user-select"]').setValue(2);
    await loginWrapper.get('[data-testid="revoke-user-sessions-btn"]').trigger('click');
    useConfirm().accept();
    await flushPromises();
    expect(apiRequest).toHaveBeenCalledWith('/api/admin/users/2/revoke-sessions', { method: 'POST' });
    loginWrapper.unmount();
  });

  it('PlatformRegistrationView configures protection policy and manages registration invites', async () => {
    const auth = useAuthStore();
    auth.user = ownerUser;
    auth.setupRequired = false;
    const invites = [
      { id: 1, email: null, createdAt: '2026-12-23T00:00:00.000Z', expiresAt: '2099-12-30T00:00:00.000Z', usedAt: null, revokedAt: null },
    ];
    apiRequest.mockImplementation(async (url: string, options?: { method?: string; body?: string }) => {
      if (url === '/api/admin/config' && !options?.method) {
        return {
          allowRegistration: true,
          registrationPolicy: {
            inviteOnly: false,
            verifyEmail: false,
            turnstile: false,
            smtpConfigured: false,
            relayConfigured: true,
            relayFrom: 'noreply@example.test',
            widgetConfigured: false,
          },
          settings: { theme: 'auto' },
        };
      }
      if (url === '/api/admin/config' && options?.method === 'PUT') {
        const body = JSON.parse(options.body || '{}');
        return {
          allowRegistration: body.allowRegistration,
          registrationPolicy: {
            ...body.registrationPolicy,
            smtpConfigured: false,
            relayConfigured: true,
            relayFrom: 'noreply@example.test',
            widgetConfigured: false,
          },
          settings: { theme: 'auto' },
        };
      }
      if (url === '/api/admin/registration-invites' && !options?.method) return invites;
      if (url === '/api/admin/registration-invites' && options?.method === 'POST') {
        const body = JSON.parse(options.body || '{}');
        return {
          id: 2,
          email: body.email ?? null,
          createdAt: '2026-12-23T01:00:00.000Z',
          expiresAt: '2099-12-30T01:00:00.000Z',
          usedAt: null,
          revokedAt: null,
          code: 'NEW-INVITE-CODE-123',
        };
      }
      if (url === '/api/admin/registration-invites/1' && options?.method === 'DELETE') return { ok: true };
      throw new Error(`Unexpected request: ${url}`);
    });

    const wrapper = mount(PlatformRegistrationView);
    await flushPromises();

    expect(wrapper.get('[data-testid="mail-delivery-panel"]').text()).toContain('noreply@example.test');

    await wrapper.get('[data-testid="policy-invite-only"]').setValue(true);
    await wrapper.get('[data-testid="policy-verify-email"]').setValue(true);
    await wrapper.get('[data-testid="registration-form"]').trigger('submit');
    await flushPromises();

    const putCall = apiRequest.mock.calls.find(([url, opts]) => url === '/api/admin/config' && opts?.method === 'PUT');
    expect(putCall).toBeTruthy();
    expect(JSON.parse(putCall![1].body)).toEqual({
      allowRegistration: true,
      registrationPolicy: { inviteOnly: true, verifyEmail: true, turnstile: false },
    });

    await wrapper.get('[data-testid="invite-email-input"]').setValue('friend@example.test');
    await wrapper.get('[data-testid="create-invite-form"]').trigger('submit');
    await flushPromises();
    expect(wrapper.get('[data-testid="created-invite-code"]').text()).toBe('NEW-INVITE-CODE-123');

    await wrapper.get('[data-testid="revoke-invite-1"]').trigger('click');
    useConfirm().accept();
    await flushPromises();
    expect(apiRequest).toHaveBeenCalledWith('/api/admin/registration-invites/1', { method: 'DELETE' });
    wrapper.unmount();
  });
});
