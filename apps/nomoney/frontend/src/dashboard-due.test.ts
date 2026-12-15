import { describe, expect, it } from 'vitest';
import type { DueItem } from './types';
import {
  countDueAssetTypes,
  countDueRanges,
  dueRangeOf,
  dueSearchWith,
  emptyDueFilters,
  filterDueItems,
  hasDueFilters,
  parseDueRange
} from './dashboard-due';

function dueItem(overrides: Partial<DueItem>): DueItem {
  return {
    kind: 'renewal', assetType: 'subscription', assetId: 1, name: 'Item', dueDate: '2026-12-20', daysLeft: 5,
    amountMinorUnits: 1000, currency: 'CNY', billingCycle: 'monthly', autoRenew: false, renewalUrl: null, status: 'active',
    ...overrides
  };
}

describe('due ranges', () => {
  it('buckets daysLeft at each boundary', () => {
    expect([-1, 0, 1, 7, 8, 30, 31].map(dueRangeOf)).toEqual(['overdue', 'today', 'week', 'week', 'month', 'month', null]);
    expect(dueRangeOf(-400)).toBe('overdue');
    expect(dueRangeOf(Number.NaN)).toBeNull();
  });

  it('accepts only the documented due values', () => {
    expect(parseDueRange('overdue')).toBe('overdue');
    expect(parseDueRange('month')).toBe('month');
    expect(parseDueRange('Week')).toBeNull();
    expect(parseDueRange('all')).toBeNull();
    expect(parseDueRange(null)).toBeNull();
  });

  it('uses daysLeft rather than calendar dates across the year boundary', () => {
    const items = [
      dueItem({ assetId: 1, dueDate: '2027-01-02', daysLeft: 3 }),
      dueItem({ assetId: 2, dueDate: '2026-12-31', daysLeft: -1 }),
      dueItem({ assetId: 3, dueDate: '2027-01-10', daysLeft: 11 })
    ];
    expect(countDueRanges(items)).toEqual({ overdue: 1, today: 0, week: 1, month: 1 });
    expect(filterDueItems(items, { ...emptyDueFilters, range: 'week' }).map((item) => item.assetId)).toEqual([1]);
  });
});

describe('filterDueItems', () => {
  const items = [
    dueItem({ assetId: 1, assetType: 'domain', name: 'example.com', daysLeft: -2 }),
    dueItem({ assetId: 2, assetType: 'phone', name: '13800138000', daysLeft: 0, kind: 'keepalive' }),
    dueItem({ assetId: 3, assetType: 'subscription', name: 'Music Plus', daysLeft: 4 }),
    dueItem({ assetId: 4, assetType: 'domain', name: 'Example.org', daysLeft: 6, kind: 'certificate' }),
    dueItem({ assetId: 5, assetType: 'subscription', name: 'Cloud backup', daysLeft: 20, currency: 'USD' })
  ];
  const ids = (list: DueItem[]) => list.map((item) => item.assetId);

  it('intersects range, asset type and keyword while keeping order', () => {
    expect(ids(filterDueItems(items, { range: 'week', assetType: 'domain', query: '' }))).toEqual([4]);
    expect(ids(filterDueItems(items, { range: null, assetType: 'domain', query: 'EXAMPLE' }))).toEqual([1, 4]);
    expect(ids(filterDueItems(items, { range: 'week', assetType: null, query: '  music ' }))).toEqual([3]);
    expect(ids(filterDueItems(items, { range: 'overdue', assetType: 'phone', query: '' }))).toEqual([]);
  });

  it('returns everything for cleared filters and reports filter state', () => {
    expect(ids(filterDueItems(items, emptyDueFilters))).toEqual([1, 2, 3, 4, 5]);
    expect(hasDueFilters(emptyDueFilters)).toBe(false);
    expect(hasDueFilters({ ...emptyDueFilters, query: '   ' })).toBe(false);
    expect(hasDueFilters({ ...emptyDueFilters, assetType: 'phone' })).toBe(true);
  });

  it('keeps original currencies untouched', () => {
    expect(filterDueItems(items, { ...emptyDueFilters, range: 'month' })[0]).toMatchObject({ currency: 'USD', amountMinorUnits: 1000 });
  });

  it('counts asset types for the chips', () => {
    expect(countDueAssetTypes(items)).toEqual({ phone: 1, domain: 2, subscription: 2 });
  });
});

describe('dueSearchWith', () => {
  it('sets or removes due and preserves other parameters', () => {
    expect(dueSearchWith('', 'today')).toBe('?due=today');
    expect(dueSearchWith('?due=week&x=1', null)).toBe('?x=1');
    expect(dueSearchWith('due=bogus', 'month')).toBe('?due=month');
    expect(dueSearchWith('?due=week', null)).toBe('');
  });
});
