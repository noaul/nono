// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Dashboard } from './Dashboard';
import { I18nProvider } from './i18n';
import { api } from './api';
import type { DashboardSummary, DueItem } from './types';

function dueItem(overrides: Partial<DueItem>): DueItem {
  return {
    kind: 'renewal', assetType: 'subscription', assetId: 1, name: 'Item', dueDate: '2026-12-20', daysLeft: 5,
    nextDueDate: '2026-12-20', amountMinorUnits: 1000, currency: 'CNY', billingCycle: 'monthly', autoRenew: false,
    renewalUrl: null, status: 'active', ...overrides
  };
}

const items: DueItem[] = [
  dueItem({ assetId: 1, assetType: 'domain', name: 'late.example', daysLeft: -3, expireDate: '2026-12-12', nextDueDate: null, dueDate: '2026-12-12' }),
  dueItem({ assetId: 2, assetType: 'phone', name: '13800138000', daysLeft: 0, dueDate: '2026-12-15' }),
  dueItem({ assetId: 3, assetType: 'subscription', name: 'Music Plus', daysLeft: 3, dueDate: '2026-12-18', nextDueDate: '2026-12-18' }),
  dueItem({ assetId: 4, assetType: 'domain', name: 'newyear.example', daysLeft: 18, dueDate: '2027-01-02', expireDate: '2027-01-02', nextDueDate: null }),
  dueItem({ assetId: 5, assetType: 'subscription', name: 'Cloud backup', daysLeft: 7, dueDate: '2026-12-22', currency: 'USD', amountMinorUnits: 899 })
];

const summary: DashboardSummary = {
  predictedMonthly: {}, predictedYearly: {}, actualYearly: {}, assetCounts: {}, categoryCosts: {}, expiringCount: items.length, monthlyActual: []
} as unknown as DashboardSummary;

let root: Root;
let host: HTMLDivElement;
let location: ReturnType<typeof memoryLocation> & { history: string[] };
let currentItems: DueItem[];
const scrollIntoView = vi.fn();

beforeEach(() => {
  localStorage.clear();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  scrollIntoView.mockClear();
  // Recharts warns about zero-size containers in jsdom; the charts are not under test here.
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  currentItems = items;
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path.startsWith('/api/dashboard/summary')) return summary;
    if (path.startsWith('/api/dashboard/expiring')) return { items: currentItems };
    throw new Error(`unexpected ${path}`);
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function render(path: string) {
  location = memoryLocation({ path, record: true }) as typeof location;
  await act(async () => root.render(
    <I18nProvider><Router hook={location.hook} searchHook={location.searchHook}><Dashboard /></Router></I18nProvider>
  ));
}

const manager = () => host.querySelector<HTMLElement>('#due-manager')!;
const desktopNames = () => Array.from(manager().querySelectorAll('table tbody tr td:first-child a')).map((link) => link.textContent);
const count = () => manager().querySelector('[data-testid="due-count"]')!.textContent;
const rangeButton = (range: string) => manager().querySelector<HTMLButtonElement>(`[data-due-range="${range}"]`)!;
const buttonByText = (text: string) => Array.from(manager().querySelectorAll('button')).find((button) => button.textContent?.startsWith(text))!;
const search = () => manager().querySelector<HTMLInputElement>('input[type="search"]')!;

async function type(value: string) {
  const input = search();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('lands on the requested range from ?due= and focuses the list heading', async () => {
  await render('/dashboard?due=week');
  expect(rangeButton('week').getAttribute('aria-pressed')).toBe('true');
  expect(desktopNames()).toEqual(['Music Plus', 'Cloud backup']);
  expect(count()).toBe('显示 2 / 5 项');
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
  expect(document.activeElement?.tagName).toBe('H3');
  expect(document.activeElement?.textContent).toBe('到期管理');
});

it('shows range counts, keeps day boundaries and cross-year items by daysLeft', async () => {
  await render('/dashboard');
  expect(scrollIntoView).not.toHaveBeenCalled();
  expect(['overdue', 'today', 'week', 'month'].map((range) => rangeButton(range).querySelector('span')!.textContent)).toEqual(['1', '1', '2', '1']);
  await act(async () => rangeButton('month').click());
  expect(location.history.at(-1)).toBe('/dashboard?due=month');
  expect(scrollIntoView).not.toHaveBeenCalled();
  expect(desktopNames()).toEqual(['newyear.example']);
  await act(async () => rangeButton('month').click());
  expect(location.history.at(-1)).toBe('/dashboard');
  expect(desktopNames()).toHaveLength(5);
});

it('intersects range, asset type and keyword, then clears everything', async () => {
  await render('/dashboard');
  await act(async () => buttonByText('域名').click());
  expect(desktopNames()).toEqual(['late.example', 'newyear.example']);
  // Facet counts follow the other filters.
  expect(rangeButton('month').querySelector('span')!.textContent).toBe('1');
  expect(rangeButton('today').querySelector('span')!.textContent).toBe('0');
  await type('NEWYEAR');
  expect(desktopNames()).toEqual(['newyear.example']);
  await act(async () => rangeButton('today').click());
  expect(manager().querySelector('table')).toBeNull();
  expect(manager().textContent).toContain('没有符合条件的到期项目');
  const clear = Array.from(manager().querySelectorAll('button')).filter((button) => button.textContent?.includes('清除筛选'));
  expect(clear.length).toBe(2);
  await act(async () => clear[1].click());
  expect(desktopNames()).toHaveLength(5);
  expect(search().value).toBe('');
  expect(location.history.at(-1)).toBe('/dashboard');
  expect(count()).toBe('显示全部 5 项');
  expect(manager().textContent).not.toContain('清除筛选');
  expect(document.activeElement).toBe(search());
});

it('clears the keyword with Escape', async () => {
  await render('/dashboard');
  await type('music');
  expect(desktopNames()).toEqual(['Music Plus']);
  await act(async () => search().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(search().value).toBe('');
  expect(desktopNames()).toHaveLength(5);
});

it('ignores an unknown due value and removes it from the address', async () => {
  await render('/dashboard?due=soon');
  expect(desktopNames()).toHaveLength(5);
  expect(location.history.at(-1)).toBe('/dashboard');
  expect(scrollIntoView).not.toHaveBeenCalled();
});

it('shows the no-data state when nothing is due', async () => {
  currentItems = [];
  await render('/dashboard?due=today');
  expect(manager().textContent).toContain('30 天内没有到期项目');
  expect(manager().textContent).not.toContain('没有符合条件');
});

it('keeps original currencies and renew + undo while filtered', async () => {
  const post = vi.spyOn(api, 'post').mockImplementation(async (path: string) => {
    if (path.endsWith('/renew')) {
      currentItems = items.filter((item) => item.assetId !== 3);
      return { idempotent: false, item: {}, renewal: { id: 9, previousExpireDate: '2026-12-18', renewedExpireDate: '2027-01-18', expenseId: 1, amountMinorUnits: 1000, currency: 'CNY', status: 'active' } };
    }
    currentItems = items;
    return { item: {} };
  });
  await render('/dashboard?due=week');
  const table = manager().querySelector('table')!;
  expect(table.textContent).toContain('$8.99');
  const renew = table.querySelector<HTMLButtonElement>('button[aria-label="标记已付"]')!;
  await act(async () => renew.click());
  expect(post).toHaveBeenCalledWith('/api/subscriptions/3/renew', expect.objectContaining({ expectedDueDate: '2026-12-18' }));
  expect(desktopNames()).toEqual(['Cloud backup']);
  expect(rangeButton('week').getAttribute('aria-pressed')).toBe('true');
  const undo = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === '撤销')!;
  await act(async () => undo.click());
  expect(post).toHaveBeenLastCalledWith('/api/subscriptions/3/renewals/9/undo');
  expect(desktopNames()).toEqual(['Music Plus', 'Cloud backup']);
});
