import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const user = {
  id: 1,
  username: 'admin',
  email: 'admin@nono.test',
  displayName: 'Admin',
  role: 'admin',
};
const captureDir = process.env.E2E_CAPTURE_DIR || '';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/auth/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 0, data: { authenticated: true, setupRequired: false, user }, message: '' }),
    });
  });
  await page.route('**/api/admin/folders', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 0, data: [{ id: 1, userId: 1, parentId: null, name: 'Tools', sortOrder: 100 }], message: '' }),
    });
  });
  await page.route('**/api/admin/spaces', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 0,
        data: {
          defaultSpaceId: 1,
          items: [{ id: 1, name: '默认空间', slug: '1', visibility: 'private', listed: false, isDefault: true, isHome: true, archived: false }],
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
  await page.route(/\/api\/admin\/links(?:\?.*)?$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 0,
        data: [{
          id: 10,
          folderId: 1,
          name: 'Moved docs',
          url: 'http://old.example/docs',
          sortOrder: 100,
          healthStatus: 'redirected',
          healthStatusCode: 200,
          healthFinalUrl: 'https://new.example/docs',
          healthCheckedAt: '2026-07-18T08:00:00.000Z',
        }],
        message: '',
      }),
    });
  });
});

test('renders persisted health in the bookmark table without viewport overflow', async ({ page }, testInfo) => {
  await page.goto('/admin/links');

  await expect(page.getByRole('heading', { name: '健康检查' })).toHaveCount(0);
  await expect(page.getByTestId('check-link-health')).toBeVisible();
  await expect(page.getByTestId('link-health-10')).toContainText('重定向');
  await expect(page.locator('.admin-table-head')).toContainText('NoTab');
  await expect(page.locator('.admin-table-head')).toContainText('状态');
  await expect(page.getByTestId('dashboard-shell')).toBeVisible();
  await expect(page.getByTestId('dashboard-sidebar')).toHaveCount(1);

  const dimensions = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth + 1);

  if ((page.viewportSize()?.width || 0) <= 720) {
    const rowColumns = await page.getByTestId('link-row-10').evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);
    // Phone rows use a compact checkbox | content | status/actions layout.
    expect(rowColumns).toBe(3);
  }

  if (captureDir) {
    fs.mkdirSync(captureDir, { recursive: true });
    await page.screenshot({ fullPage: true, path: path.join(captureDir, `admin-links-${testInfo.project.name}.png`) });
  }
});

for (const mode of ['light', 'dark'] as const) {
  test(`filters across folders and resets to the original folder in ${mode} mode`, async ({ page }, testInfo) => {
    await page.addInitScript((theme) => {
      localStorage.setItem('nono:color-mode', theme);
      localStorage.setItem('nono:locale', 'zh');
    }, mode);
    if (testInfo.project.name === 'mobile-chromium') {
      await page.setViewportSize({ width: 360, height: 800 });
    }
    const folders = [
      { id: 1, userId: 1, parentId: null, name: '常用', sortOrder: 100 },
      { id: 2, userId: 1, parentId: null, name: '文档', sortOrder: 90 },
    ];
    const links = [
      { id: 10, folderId: 1, name: 'Docs', url: 'https://example.test/', sortOrder: 100, healthStatus: 'ok', tags: ['work'] },
      { id: 11, folderId: 2, name: 'Old docs', url: 'https://example.test/old', sortOrder: 80, healthStatus: 'broken', tags: ['work'] },
      { id: 12, folderId: 2, name: 'Other docs', url: 'https://example.test/other', sortOrder: 70, healthStatus: 'broken', tags: ['study'] },
    ];
    await page.route('**/api/admin/folders', route => route.fulfill({ json: { code: 0, data: folders } }));
    await page.route('**/api/admin/links', route => route.fulfill({ json: { code: 0, data: links } }));
    await page.route('**/api/admin/links/search?*', route => route.fulfill({ json: { code: 0, data: { items: [links[1]] } } }));
    const checks: number[][] = [];
    await page.route('**/api/admin/links/health-check', route => {
      checks.push(route.request().postDataJSON().ids);
      const recovered = { ...links[1], status: 'ok', statusCode: 200, checkedAt: '2026-12-14T08:00:00.000Z' };
      return route.fulfill({ json: { code: 0, data: { summary: { total: 1, ok: 1 }, results: [recovered] } } });
    });
    await page.goto('/admin/links');
    await expect(page.locator('html')).toHaveAttribute('data-color-mode', mode);
    const health = page.getByTestId('link-health-filter');
    const search = page.getByTestId('link-search');
    const clear = page.getByTestId('clear-link-filters');
    await page.getByTestId('select-link-10').check();
    await expect(health).toHaveAccessibleName(/.+/);
    const quick = page.getByTestId('health-quick-broken');
    await expect(quick).toContainText('2');
    await quick.press('Enter');
    await expect(health).toHaveValue('broken');
    await expect(quick).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('link-row-10')).toHaveCount(0);
    await expect(page.getByTestId('link-row-12')).toBeVisible();
    await expect(page.getByTestId('bulk-delete')).toBeDisabled();
    await page.getByTestId('tag-filter-work').click();
    await expect(page.getByTestId('link-row-12')).toHaveCount(0);
    const requested = page.waitForRequest('**/api/admin/links/search?*');
    await search.fill('docs');
    const params = new URL((await requested).url()).searchParams;
    expect(Object.fromEntries(params)).toMatchObject({ q: 'docs', tag: 'work', health: 'broken' });
    await expect(page.getByTestId('link-row-11')).toBeVisible();
    await expect(clear).toBeVisible();
    const textInset = await search.evaluate(input => {
      const icon = input.parentElement!.querySelector('svg')!;
      return input.getBoundingClientRect().left + parseFloat(getComputedStyle(input).paddingLeft) - icon.getBoundingClientRect().right;
    });
    expect(textInset).toBeGreaterThanOrEqual(4);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (captureDir) {
      fs.mkdirSync(captureDir, { recursive: true });
      await page.screenshot({ fullPage: true, path: path.join(captureDir, `filters-${mode}-${testInfo.project.name}.png`) });
    }
    expect(checks).toEqual([]);
    await page.getByTestId('check-link-health').click();
    await expect.poll(() => checks).toEqual([[11]]);
    await expect(page.getByTestId('link-row-11')).toHaveCount(0);
    await expect(page.getByTestId('check-link-health')).toBeDisabled();
    await health.focus();
    await health.press('Home');
    await expect(health).toHaveValue('');
    await clear.press('Enter');
    await expect(search).toHaveValue('');
    await expect(page.getByTestId('tag-filter-work')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('link-row-10')).toBeVisible();
    await expect(page.getByTestId('link-row-11')).toHaveCount(0);
    await expect(page.getByTestId('select-link-10')).not.toBeChecked();
  });
}

for (const role of ['admin', 'user'] as const) {
  test(`dashboard opens only actionable bookmark issues for ${role}`, async ({ page }, testInfo) => {
    if (testInfo.project.name === 'mobile-chromium') await page.setViewportSize({ width: 360, height: 800 });
    await page.addInitScript(theme => localStorage.setItem('nono:color-mode', theme), role === 'admin' ? 'dark' : 'light');
    await page.route('**/api/auth/session', route => route.fulfill({
      json: { code: 0, data: { authenticated: true, setupRequired: false, user: { ...user, role, isOwner: role === 'admin' } } },
    }));
    const links = ['broken', 'timeout', 'invalid', 'redirected', 'restricted', null, 'broken'].map((healthStatus, i) => ({
      id: i + 1, folderId: 1, name: 'Bookmark ' + i, url: 'https://example.test/' + i,
      sortOrder: i, healthStatus, healthCheckEnabled: i !== 6,
    }));
    await page.route('**/api/admin/links', route => route.fulfill({ json: { code: 0, data: links } }));
    let requests = 0;
    await page.route('**/api/admin/overview', route => {
      requests++;
      return route.fulfill({ json: { code: 0, data: {
        generatedAt: '2026-12-15T02:00:00Z',
        links: { state: 'ok', data: { total: 7, broken: 3 } },
        notifications: { state: 'ok', data: { unread: 3, urgent: 1 } },
        backup: { state: 'unavailable' },
      } } });
    });
    await page.goto('/dashboard');
    const issues = page.locator('a[href="/dashboard/links?health=issues#bookmark-tools"]');
    await expect(issues).toBeVisible();
    expect(requests).toBe(role === 'admin' ? 1 : 0);
    await expect(page.locator('a[href="/nomoney/dashboard?due=overdue"]')).toHaveCount(0);
    await expect(page.locator('a[href="/nostar/?view=releases&show=unread"]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (captureDir) await page.screenshot({ fullPage: true, path: path.join(captureDir, `overview-${role}-${testInfo.project.name}.png`) });
    await issues.click();
    await expect(page.getByTestId('link-health-filter')).toHaveValue('issues');
    await expect(page.getByTestId(/^link-row-/)).toHaveCount(3);
    for (const id of [1, 2, 3]) await expect(page.getByTestId('link-row-' + id)).toBeVisible();
    await page.route('**/api/admin/links/1', route => {
      expect(route.request().method()).toBe('PUT');
      expect(route.request().postDataJSON()).toEqual({ healthCheckEnabled: false });
      return route.fulfill({ json: { code: 0, data: { ...links[0], healthCheckEnabled: false, healthStatus: null } } });
    });
    await page.getByTestId('toggle-health-1').click();
    await expect(page.getByTestId(/^link-row-/)).toHaveCount(2);
    await page.getByTestId('clear-link-filters').click();
    await expect(page).toHaveURL(/\/dashboard\/links#bookmark-tools$/);
    await expect(page.getByTestId(/^link-row-/)).toHaveCount(7);
    await expect(page.getByTestId('link-health-1')).toHaveText('已忽略');
    await expect(page.getByTestId('toggle-health-1')).toHaveText('恢复');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
}
