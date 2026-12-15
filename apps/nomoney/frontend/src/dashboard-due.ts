import type { AssetType, DueItem } from './types';

/** URL contract shared with NoNo overview: /nomoney/dashboard?due=overdue|today|week|month. */
export const dueRanges = ['overdue', 'today', 'week', 'month'] as const;
export type DueRange = (typeof dueRanges)[number];
export const dueAssetTypes: AssetType[] = ['phone', 'domain', 'subscription'];

export interface DueFilters {
  range: DueRange | null;
  assetType: AssetType | null;
  query: string;
}

export const emptyDueFilters: DueFilters = { range: null, assetType: null, query: '' };

export function parseDueRange(value: string | null | undefined): DueRange | null {
  return dueRanges.find((range) => range === value) ?? null;
}

/** Buckets follow the server's daysLeft so year boundaries never depend on client dates. */
export function dueRangeOf(daysLeft: number): DueRange | null {
  if (!Number.isFinite(daysLeft)) return null;
  if (daysLeft < 0) return 'overdue';
  if (daysLeft === 0) return 'today';
  if (daysLeft <= 7) return 'week';
  if (daysLeft <= 30) return 'month';
  return null;
}

export function countDueRanges(items: DueItem[]): Record<DueRange, number> {
  const counts: Record<DueRange, number> = { overdue: 0, today: 0, week: 0, month: 0 };
  for (const item of items) {
    const range = dueRangeOf(item.daysLeft);
    if (range) counts[range] += 1;
  }
  return counts;
}

export function countDueAssetTypes(items: DueItem[]): Record<AssetType, number> {
  const counts: Record<AssetType, number> = { phone: 0, domain: 0, subscription: 0 };
  for (const item of items) counts[item.assetType] = (counts[item.assetType] ?? 0) + 1;
  return counts;
}

function normalize(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().trim();
}

export function matchesDueQuery(item: DueItem, query: string): boolean {
  const needle = normalize(query);
  if (!needle) return true;
  return [item.name, item.dueDate].some((field) => normalize(String(field ?? '')).includes(needle));
}

/** Range, asset type and keyword are intersected; the server's daysLeft ordering is preserved. */
export function filterDueItems(items: DueItem[], filters: DueFilters): DueItem[] {
  return items.filter((item) =>
    (!filters.range || dueRangeOf(item.daysLeft) === filters.range)
    && (!filters.assetType || item.assetType === filters.assetType)
    && matchesDueQuery(item, filters.query)
  );
}

export function hasDueFilters(filters: DueFilters): boolean {
  return Boolean(filters.range || filters.assetType || filters.query.trim());
}

/** Rewrites only `due`, keeping any unrelated parameters intact. */
export function dueSearchWith(search: string, range: DueRange | null): string {
  const params = new URLSearchParams(search);
  if (range) params.set('due', range);
  else params.delete('due');
  const next = params.toString();
  return next ? `?${next}` : '';
}
