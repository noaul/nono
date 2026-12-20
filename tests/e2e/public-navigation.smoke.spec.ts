import { expect, test } from '@playwright/test';

const navigationPayload = {
  code: 0,
  data: {
    site: {
      id: 1,
      userId: 1,
      name: 'NoNo Baseline',
      description: 'Deterministic browser smoke fixture',
      slug: 'admin',
      backgroundImage: null,
      backgroundColor: '#090a0f',
      fontColor: '#ffffff',
      searchUrlTemplate: 'https://www.google.com/search?q={query}',
      localSearchFirst: true,
      settings: {},
    },
    folders: [
      {
        id: 1,
        userId: 1,
        parentId: null,
        name: 'Baseline Notab',
        sortOrder: 100,
        locked: false,
        links: [],
      },
      {
        id: 2,
        userId: 1,
        parentId: 1,
        name: 'Baseline Folder',
        sortOrder: 100,
        locked: false,
        links: [],
      },
    ],
  },
  message: '',
};

test.beforeEach(async ({ page }) => {
  await page.route('**/api/navigation/admin', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(navigationPayload) });
  });
  await page.route('**/api/auth/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ code: 0, data: { authenticated: false, setupRequired: false, user: null }, message: '' }),
    });
  });
});

test('opens NoNo and lets the owner switch tabs while organizing', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/auth/session', route => route.fulfill({
    json: { code: 0, data: { authenticated: true, setupRequired: false, user: { id: 1, username: 'admin', role: 'admin' } } },
  }));
  const { folders } = navigationPayload.data;
  await page.route('**/api/navigation/admin', route => route.fulfill({
    json: { code: 0, data: { ...navigationPayload.data, folders: [...folders, { ...folders[0], id: 3, name: 'nono', sortOrder: 1 }] } },
  }));
  await page.goto('/');
  const nono = page.getByTestId('category-tab-3');
  const first = page.getByTestId('category-tab-1');
  await expect(nono).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('category-tab-all').click({ delay: 1100 });
  await expect(page.getByTestId('finish-organizing')).toBeVisible();
  if (testInfo.project.use.hasTouch) await first.tap();
  else await first.click();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('public-folder-card-2')).toHaveClass(/is-organizing/);
  await nono.click();
  await expect(page.getByTestId('public-folder-card-2')).toHaveCount(0);
  await expect(page.getByTestId('finish-organizing')).toBeVisible();
});

test('renders the public navigation shell without overflow and records timing', async ({ page }, testInfo) => {
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: '登录 NoNo' })).toBeVisible();

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'NoNo Baseline' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'notab' })).toBeVisible();
  await expect(page.getByTestId('public-folder-card-2')).toBeVisible();

  const viewport = page.viewportSize();
  const baseline = await page.evaluate(() => {
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const firstContentfulPaint = performance
      .getEntriesByType('paint')
      .find((entry) => entry.name === 'first-contentful-paint')?.startTime;

    return {
      domContentLoadedMs: navigation?.domContentLoadedEventEnd ?? null,
      loadEventMs: navigation?.loadEventEnd ?? null,
      firstContentfulPaintMs: firstContentfulPaint ?? null,
      bodyScrollWidth: document.body.scrollWidth,
      documentScrollWidth: document.documentElement.scrollWidth,
      viewportWidth: document.documentElement.clientWidth,
    };
  });

  expect(baseline.domContentLoadedMs).not.toBeNull();
  expect(baseline.domContentLoadedMs ?? 0).toBeLessThan(10_000);
  expect(baseline.documentScrollWidth).toBeLessThanOrEqual(baseline.viewportWidth + 1);
  expect(baseline.bodyScrollWidth).toBeLessThanOrEqual(baseline.viewportWidth + 1);

  const result = { project: testInfo.project.name, viewport, ...baseline };
  console.info(`UI_BASELINE ${JSON.stringify(result)}`);
  await testInfo.attach('ui-performance-baseline.json', {
    body: JSON.stringify(result, null, 2),
    contentType: 'application/json',
  });
});
