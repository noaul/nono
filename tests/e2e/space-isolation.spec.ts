import { expect, test, type Page } from '@playwright/test';

const ownerUser = {
  id: 1,
  username: 'alice',
  email: 'alice@nono.test',
  displayName: 'Alice',
  role: 'admin',
  isOwner: true,
  status: 'active',
  membership: 'vip',
  vipExpiresAt: null,
  platformPermissions: ['users:read', 'users:manage', 'audit:read'],
};

const regularUser = {
  id: 2,
  username: 'bob',
  email: 'bob@nono.test',
  displayName: 'Bob',
  role: 'user',
  isOwner: false,
  status: 'active',
  membership: 'standard',
  vipExpiresAt: null,
  platformPermissions: [],
};

const spacesPayload = {
  defaultSpaceId: 10,
  items: [
    { id: 10, name: 'Personal', slug: '1', visibility: 'public', listed: true, isDefault: true, isHome: true, archived: false },
    { id: 20, name: 'Work', slug: 'work', visibility: 'public', listed: true, isDefault: false, isHome: false, archived: false },
  ],
};

async function installSpaceMocks(page: Page, user = ownerUser) {
  await page.route('**/api/auth/session', (route) => route.fulfill({
    json: { code: 0, data: { authenticated: true, setupRequired: false, registrationOpen: true, loginMethods: ['password', 'passkey'], user }, message: '' },
  }));
  await page.route('**/api/admin/spaces', (route) => route.fulfill({
    json: { code: 0, data: spacesPayload, message: '' },
  }));
  await page.route('**/api/admin/notifications?*', (route) => route.fulfill({
    json: { code: 0, data: { items: [], unreadCount: 0, generatedAt: '2026-12-23T00:00:00.000Z' }, message: '' },
  }));
  await page.route('**/api/admin/folders', (route) => {
    const spaceId = route.request().headers()['x-space-id'] || '10';
    const data = spaceId === '20'
      ? [{ id: 201, userId: user.id, parentId: null, name: 'Work Tab', sortOrder: 100 }]
      : [{ id: 101, userId: user.id, parentId: null, name: 'Personal Tab', sortOrder: 100 }];
    return route.fulfill({ json: { code: 0, data, message: '' } });
  });
  await page.route('**/api/admin/links', (route) => {
    const spaceId = route.request().headers()['x-space-id'] || '10';
    const data = spaceId === '20'
      ? [{ id: 2001, folderId: 201, name: 'Work Link', url: 'https://work.example/', sortOrder: 100 }]
      : [{ id: 1001, folderId: 101, name: 'Personal Link', url: 'https://personal.example/', sortOrder: 100 }];
    return route.fulfill({ json: { code: 0, data, message: '' } });
  });
  await page.route('**/api/admin/overview', (route) => route.fulfill({
    json: { code: 0, data: { generatedAt: '2026-12-23T00:00:00.000Z', links: { state: 'ok', data: { total: 1, broken: 0 } }, notifications: { state: 'ok', data: { unread: 0, urgent: 0 } }, backup: { state: 'ok', data: { enabled: true } } }, message: '' },
  }));
  await page.route('**/api/admin/users*', (route) => route.fulfill({
    json: { code: 0, data: [{ ...ownerUser, assignedMembership: 'vip', assignedPlatformPermissions: ownerUser.platformPermissions, emailVerifiedAt: null, groupMemberships: [], attributes: {}, businessRules: {}, quotaOverrides: {} }], message: '' },
  }));
  await page.route('**/api/admin/permissions', (route) => route.fulfill({
    json: {
      code: 0,
      data: {
        platformPermissions: ['users:read', 'users:manage', 'audit:read'],
        businessPermissions: ['bookmarks:read', 'bookmarks:write', 'mcp:access'],
        hardLimits: { spaces: 100, bookmarks: 100_000, folders: 10_000, batch: 10 },
        groups: [],
        attributes: [],
        plans: {
          standard: { businessRules: { 'bookmarks:read': 'allow', 'bookmarks:write': 'allow' }, quotaOverrides: { spaces: 3, bookmarks: 5000, folders: 1000, batch: 10 } },
          vip: { businessRules: { 'bookmarks:read': 'allow', 'bookmarks:write': 'allow' }, quotaOverrides: { spaces: 10, bookmarks: 20000, folders: 5000, batch: 10 } },
        },
        disabledBusinessPermissions: [],
      },
      message: '',
    },
  }));
  await page.route('**/api/admin/config', (route) => route.fulfill({
    json: { code: 0, data: { allowRegistration: true, settings: { theme: 'auto' } }, message: '' },
  }));
  await page.route('**/api/admin/audit?*', (route) => route.fulfill({
    json: { code: 0, data: { items: [], total: 0, page: 1, pageSize: 5 }, message: '' },
  }));
}

test('isolates space selection across two tabs and switches between /dashboard and /admin', async ({ context }) => {
  const tabA = await context.newPage();
  const tabB = await context.newPage();
  await installSpaceMocks(tabA, ownerUser);
  await installSpaceMocks(tabB, ownerUser);

  await tabA.goto('/dashboard/links');
  await expect(tabA.getByTestId('link-row-1001')).toBeVisible();
  await expect(tabA.getByTestId('link-row-2001')).toHaveCount(0);

  await tabB.goto('/dashboard/links');
  if ((tabB.viewportSize()?.width || 1440) < 768) {
    await tabB.locator('.mobile-nav-toggle').click();
  }
  await tabB.getByTestId('dashboard-space-select').click();
  await tabB.getByTestId('dashboard-space-option-20').click();
  await expect(tabB.getByTestId('link-row-2001')).toBeVisible();
  await expect(tabB.getByTestId('link-row-1001')).toHaveCount(0);

  // Tab A stays on space 10 after reload.
  await tabA.reload();
  await expect(tabA.getByTestId('link-row-1001')).toBeVisible();
  await expect(tabA.getByTestId('link-row-2001')).toHaveCount(0);

  // Owner navigates to platform console /admin/users without horizontal overflow.
  await tabA.goto('/admin/users');
  await expect(tabA.getByTestId('admin-shell')).toBeVisible();
  await expect(tabA.getByTestId('platform-users-page')).toBeVisible();
  expect(await tabA.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test('owner links resolve to the short path on the dashboard, on reload and from old bookmarks', async ({ page }) => {
  await installSpaceMocks(page);
  const items = spacesPayload.items.map(item => ({ ...item, shortPath: '/' + item.slug }));
  await page.route('**/api/admin/spaces', route => route.fulfill({
    json: { code: 0, data: { ...spacesPayload, items } },
  }));
  const work = { ...items[1], path: '/work' };
  await page.route(/\/api\/navigation\/(?:alice\?space=work|work)$/, route => route.fulfill({
    json: { code: 0, data: {
      site: { id: 20, userId: ownerUser.id, name: 'Work', slug: 'alice', settings: {} },
      space: work, spaces: [{ ...items[0], path: '/' }, work], folders: [],
      access: { required: false, unlocked: true },
    } },
  }));
  await page.goto('/dashboard/spaces');
  await expect(page.getByTestId('space-row-20').locator('a').first()).toHaveAttribute('href', '/work');
  await page.goto('/alice/work?view=all#links');
  await expect(page).toHaveURL(/\/work\?view=all#links$/);
  await expect(page.getByTestId('public-space-trigger')).toContainText('Work');
  await page.reload();
  await expect(page.getByTestId('public-space-trigger')).toContainText('Work');
  await page.getByTestId('public-space-trigger').click();
  await expect(page.getByTestId('public-space-option-work')).toHaveAttribute('href', '/work');
});

test('redirects regular users from /admin to /dashboard and switches public spaces by URL', async ({ page }) => {
  await installSpaceMocks(page, regularUser);
  await page.route(/\/api\/navigation\/bob(?:\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    const slug = url.searchParams.get('space') || '1';
    const isWork = slug === 'work';
    return route.fulfill({
      json: {
        code: 0,
        data: {
          site: {
            id: isWork ? 20 : 10,
            userId: 2,
            name: isWork ? 'Bob Work' : 'Bob Personal',
            description: '',
            slug: 'bob',
            backgroundColor: '#090a0f',
            fontColor: '#ffffff',
            searchUrlTemplate: 'https://www.google.com/search?q={query}',
            localSearchFirst: true,
            settings: {},
          },
          space: { id: isWork ? 20 : 10, name: isWork ? 'Work' : 'Personal', slug, visibility: 'public', isDefault: !isWork },
          spaces: [
            { id: 10, name: 'Personal', slug: '1', visibility: 'public', path: '/bob', isDefault: true },
            { id: 20, name: 'Work', slug: 'work', visibility: 'public', path: '/bob/work' },
          ],
          folders: isWork
            ? []
            : [
                { id: 1, userId: 2, parentId: null, name: 'General', sortOrder: 100, locked: false, links: [] },
                { id: 2, userId: 2, parentId: 1, name: 'Home Links', sortOrder: 90, locked: false, links: [{ id: 10, folderId: 2, name: 'NoNo', url: 'https://noaul.com', sortOrder: 100 }] },
              ],
          access: { required: false, unlocked: true },
        },
        message: '',
      },
    });
  });

  await page.goto('/admin/users');
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('dashboard-shell')).toBeVisible();

  await page.goto('/bob/1');
  await expect(page).toHaveURL(/\/bob$/);
  await expect(page.getByTestId('public-space-trigger')).toContainText('Personal');
  await expect(page.getByTestId('public-folder-card-2')).toBeVisible();

  await page.getByTestId('public-space-trigger').click();
  await page.getByTestId('public-space-option-work').click();
  await expect(page).toHaveURL(/\/bob\/work$/);
  await expect(page.getByTestId('public-space-trigger')).toContainText('Work');
  const empty = page.getByTestId('public-space-empty');
  await expect(empty).toBeVisible();
  await expect(empty.locator('a').last()).toHaveAttribute('href', '/dashboard/import?spaceId=20');
  await empty.locator('a').first().click();
  await expect(page.getByTestId('link-row-2001')).toBeVisible();
  await expect(page.getByTestId('link-row-1001')).toHaveCount(0);
  await expect(page.getByTestId('content-space-name')).toHaveText('Work');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});


test('uses a compact single-space sidebar and one retry for a temporarily offline dashboard', async ({ page }) => {
  await installSpaceMocks(page);
  await page.route('**/api/admin/spaces', route => route.fulfill({
    json: { code: 0, data: { defaultSpaceId: 10, items: [spacesPayload.items[0]] } },
  }));
  await page.route('**/api/admin/spaces', route => route.fulfill({
    status: 503, json: { code: 503, message: 'Offline' },
  }), { times: 1 });
  let offline = true;
  await page.route(/\/api\/admin\/(overview|links|folders)$/, route => {
    if (!offline) return route.fallback();
    return route.fulfill({ status: 503, json: { code: 503, message: 'Offline' } });
  });
  await page.goto('/dashboard');
  await page.getByTestId('retry-spaces').click();
  const retry = page.locator('.dashboard-inline-retry');
  await expect(retry).toBeVisible();
  await expect(page.locator('.dashboard-attention-card')).toHaveCount(0);
  offline = false;
  await retry.click();
  await expect(page.locator('.dashboard-attention-card[data-status=ready]')).toHaveCount(3);
  const mobile = (page.viewportSize()?.width ?? 1440) < 768;
  if (mobile) await page.locator('.mobile-nav-toggle').click();
  await expect(page.getByTestId('dashboard-single-space')).toBeVisible();
  await expect(page.getByTestId('dashboard-single-space')).not.toContainText('/1');
  await expect(page.getByTestId('dashboard-space-select')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('adds the first bookmark to the chosen empty space and exports only that space', async ({ page }) => {
  await installSpaceMocks(page, regularUser);
  let saved = false;
  const requests: string[] = [];
  const folder = { id: 201, userId: 2, name: 'Inbox', parentId: null, isInbox: true, visibility: 'private', sortOrder: 0 };
  const link = { id: 2002, name: 'First', url: 'https://first.example/', folderId: folder.id, sortOrder: 1 };
  await page.route(/\/api\/admin\/(folders|links)$/, route => {
    const req = route.request();
    const id = req.headers()['x-space-id'];
    requests.push(id);
    if (id !== '20') return route.fallback();
    if (req.method() === 'POST') {
      expect(req.postDataJSON()).toMatchObject({ name: link.name, url: link.url });
      expect(req.postDataJSON()).not.toHaveProperty('folderId');
      saved = true;
      return route.fulfill({ json: { code: 0, data: link } });
    }
    return route.fulfill({ json: { code: 0, data: saved ? [req.url().endsWith('/folders') ? folder : link] : [] } });
  });
  await page.route('**/api/admin/bookmarks/export', route => {
    requests.push(route.request().headers()['x-space-id']);
    return route.fulfill({ contentType: 'text/html', body: '<a href="https://first.example/">First</a>' });
  });
  await page.goto('/dashboard/spaces');
  await page.getByTestId('manage-content-20').click();
  await expect(page).toHaveURL(/\/dashboard\/links$/);
  await expect(page.getByTestId('empty-space-bookmarks')).toBeVisible();
  await page.getByTestId('new-link-name').fill(link.name);
  await page.getByTestId('new-link-url').fill(link.url);
  await page.getByTestId('save-new-link').click();
  await expect(page.getByTestId('link-row-2002')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('link-row-2002')).toBeVisible();
  await page.locator('.admin-tabs a[href="/dashboard/import"]').click();
  const downloading = page.waitForEvent('download');
  await page.getByTestId('export-bookmarks').click();
  expect((await downloading).suggestedFilename()).toBe('nono-bookmarks.html');
  expect([...new Set(requests)]).toEqual(['20']);
  await page.getByTestId('content-space-select').click();
  await page.getByTestId('content-space-option-10').click();
  await page.locator('.admin-tabs a[href="/dashboard/links"]').click();
  await expect(page.getByTestId('link-row-1001')).toBeVisible();
  await expect(page.getByTestId('link-row-2002')).toHaveCount(0);
});

test('a missing destination cannot open or write the default space', async ({ page }) => {
  await installSpaceMocks(page);
  const reads: string[] = [];
  page.on('request', req => { if (/\/api\/admin\/(folders|links)$/.test(req.url())) reads.push(req.url()); });
  await page.goto('/dashboard/links?spaceId=999');
  await expect(page.getByTestId('space-stale-banner')).toBeVisible();
  await expect(page.getByTestId('bookmark-card')).toHaveCount(0);
  expect(reads).toEqual([]);
});
