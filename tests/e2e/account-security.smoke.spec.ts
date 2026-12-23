import { expect, test } from '@playwright/test';

const user = {
  id: 1,
  username: 'admin',
  email: 'admin@nono.test',
  displayName: 'Admin',
  role: 'admin',
};

test.beforeEach(async ({ page }) => {
  await page.route('**/api/auth/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 0, data: { authenticated: true, setupRequired: false, user }, message: '' }),
    });
  });
  // Account loads these alongside security; keep this smoke independent of a running API server.
  await page.route('**/api/admin/site', async (route) => {
    await route.fulfill({ json: { code: 0, data: { guestAccessEnabled: false, guestAccessPasswordSet: false }, message: '' } });
  });
  await page.route('**/api/admin/tokens', async (route) => {
    await route.fulfill({ json: { code: 0, data: [], message: '' } });
  });
  await page.route('**/api/admin/spaces', async (route) => {
    await route.fulfill({
      json: {
        code: 0,
        data: {
          defaultSpaceId: 1,
          items: [{ id: 1, name: '默认空间', slug: '1', visibility: 'private', listed: false, isDefault: true, isHome: true, archived: false }],
        },
        message: '',
      },
    });
  });
  await page.route('**/api/mcp/connections', async (route) => {
    await route.fulfill({ json: { code: 0, data: { resource: 'http://127.0.0.1:5173/mcp', items: [] }, message: '' } });
  });
  await page.route('**/api/admin/account', async (route) => {
    await route.fulfill({ json: { code: 0, data: { ...user, llmProvider: 'openai', llmModel: '', hasLlmApiKey: false }, message: '' } });
  });
  await page.route('**/api/admin/users', async (route) => {
    await route.fulfill({ json: { code: 0, data: [user], message: '' } });
  });
  await page.route('**/api/admin/config', async (route) => {
    await route.fulfill({ json: { code: 0, data: { allowRegistration: false }, message: '' } });
  });
  await page.route('**/api/admin/account/security', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 0,
        data: {
          passkeys: [
            {
              id: 'credential-1',
              name: 'Windows Hello',
              deviceType: 'multiDevice',
              backedUp: true,
              lastUsedAt: '2026-07-18T02:00:00.000Z',
              createdAt: '2026-07-18T01:00:00.000Z',
            },
          ],
          sessions: [
            {
              id: 'session-1',
              current: true,
              userAgent: 'Chrome on Windows',
              ipAddress: '203.0.113.8',
              lastSeenAt: '2026-07-18T02:00:00.000Z',
              expiresAt: '2026-08-01T02:00:00.000Z',
              createdAt: '2026-07-18T01:30:00.000Z',
            },
          ],
        },
        message: '',
      }),
    });
  });
  await page.route('**/api/admin/notifications?*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 0, data: { items: [], unreadCount: 0, generatedAt: '2026-07-18T08:00:00.000Z' }, message: '' }),
    });
  });
});

test('renders account security controls without viewport overflow', async ({ page }) => {
  await page.goto('/admin/account');
  await expect(page).toHaveURL(/\/dashboard\/account$/);

  await expect(page.locator('.workbench-topbar').getByRole('heading', { name: '账户设置' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '通行密钥' })).toBeVisible();
  await expect(page.getByText('Windows Hello')).toBeVisible();
  await expect(page.getByText('Chrome on Windows')).toBeVisible();
  await expect(page.getByText('当前设备')).toBeVisible();
  await expect(page.getByTestId('add-passkey')).toBeDisabled();
  await expect(page.getByRole('alert')).toHaveCount(0);

  const dimensions = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth + 1);
});
