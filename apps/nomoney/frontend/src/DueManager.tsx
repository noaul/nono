import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useSearch } from 'wouter';
import clsx from 'clsx';
import { CalendarClock, Search, X } from 'lucide-react';
import type { AssetType, DueItem } from './types';
import { useI18n } from './i18n';
import { DataTable, EmptyState, StateBanner, type DataTableColumn } from './ui';
import {
  countDueAssetTypes,
  countDueRanges,
  dueAssetTypes,
  dueRanges,
  dueSearchWith,
  filterDueItems,
  hasDueFilters,
  parseDueRange,
  type DueRange
} from './dashboard-due';

type Copy = (zh: string, en: string) => string;
export type DueRow = DueItem & { id: string };

export const dueRowId = (item: DueItem) => `${item.kind ?? 'renewal'}-${item.assetType}-${item.assetId}`;

const rangeTone: Record<DueRange, { idle: string; active: string; value: string }> = {
  overdue: {
    idle: 'border-danger-500/20 hover:border-danger-500/40',
    active: 'border-danger-500 bg-danger-500/10 ring-1 ring-danger-500/40',
    value: 'text-danger-600 dark:text-danger-400'
  },
  today: {
    idle: 'border-danger-500/20 hover:border-danger-500/40',
    active: 'border-danger-500 bg-danger-500/10 ring-1 ring-danger-500/40',
    value: 'text-danger-600 dark:text-danger-400'
  },
  week: {
    idle: 'border-warning-500/20 hover:border-warning-500/40',
    active: 'border-warning-500 bg-warning-500/10 ring-1 ring-warning-500/40',
    value: 'text-warning-600 dark:text-warning-400'
  },
  month: {
    idle: 'border-brand-500/20 hover:border-brand-500/40',
    active: 'border-brand-500 bg-brand-500/10 ring-1 ring-brand-500/40',
    value: 'text-brand-600 dark:text-brand-400'
  }
};

const rangeLabels = (copy: Copy): Record<DueRange, { label: string; hint: string }> => ({
  overdue: { label: copy('已逾期', 'Overdue'), hint: copy('已过到期日', 'Past due') },
  today: { label: copy('今日', 'Today'), hint: copy('当天到期', 'Due today') },
  week: { label: copy('7 天内', 'Within 7 days'), hint: copy('1–7 天', '1–7 days') },
  month: { label: copy('8–30 天', '8–30 days'), hint: copy('提前安排', 'Plan ahead') }
});

const assetTypeLabels = (copy: Copy): Record<AssetType, string> => ({
  phone: copy('电话卡', 'SIM cards'),
  domain: copy('域名', 'Domains'),
  subscription: copy('订阅', 'Subscriptions')
});

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Renewal workbench: range distribution, asset type and keyword filters over the 30-day list.
 * `?due=` is the shareable entry point; asset type and keyword stay local to this view.
 */
export function DueManager({ items, columns, actionError }: { items: DueItem[]; columns: DataTableColumn<DueRow>[]; actionError?: string }) {
  const { copy } = useI18n();
  const search = useSearch();
  const [location, navigate] = useLocation();
  const rawDue = new URLSearchParams(search).get('due');
  const range = parseDueRange(rawDue);
  const [assetType, setAssetType] = useState<AssetType | null>(null);
  const [query, setQuery] = useState('');
  const sectionRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const landed = useRef(false);
  const ids = useId();
  const labels = rangeLabels(copy);
  const typeLabels = assetTypeLabels(copy);

  const setRange = (next: DueRange | null) => {
    navigate(`${location}${dueSearchWith(search, next)}`, { replace: true });
  };

  // An unknown `due` value shows everything; drop it so the address matches the view.
  useEffect(() => {
    if (rawDue !== null && !range) navigate(`${location}${dueSearchWith(search, null)}`, { replace: true });
  }, [rawDue, range, location, search, navigate]);

  // Direct links land on the list once, with focus on its heading for keyboard and screen-reader users.
  useEffect(() => {
    if (landed.current) return;
    landed.current = true;
    if (!range) return;
    sectionRef.current?.scrollIntoView?.({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    headingRef.current?.focus({ preventScroll: true });
  }, [range]);

  const filters = { range, assetType, query };
  const visible = useMemo(() => filterDueItems(items, filters), [items, range, assetType, query]);
  // Facet counts reflect the other active filters, so each number is what a click would show.
  const rangeCounts = useMemo(() => countDueRanges(filterDueItems(items, { range: null, assetType, query })), [items, assetType, query]);
  const typeCounts = useMemo(() => countDueAssetTypes(filterDueItems(items, { range, assetType: null, query })), [items, range, query]);
  const typeTotal = dueAssetTypes.reduce((sum, type) => sum + typeCounts[type], 0);
  const filtered = hasDueFilters(filters);
  const rows: DueRow[] = visible.map((item) => ({ ...item, id: dueRowId(item) }));

  const clearAll = () => {
    setAssetType(null);
    setQuery('');
    if (range) setRange(null);
    searchRef.current?.focus();
  };

  return (
    <section ref={sectionRef} id="due-manager" aria-labelledby={`${ids}-title`} className="card scroll-mt-20 min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-danger-500/20 bg-danger-500/10 text-danger-500">
            <CalendarClock size={17} />
          </div>
          <div className="min-w-0">
            <h3 ref={headingRef} id={`${ids}-title`} tabIndex={-1} className="text-sm font-semibold text-slate-950 outline-none dark:text-white">
              {copy('到期管理', 'Renewals due')}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {copy(`逾期及未来 30 天共 ${items.length} 项，按剩余天数排序`, `${items.length} overdue or due within 30 days, soonest first`)}
            </p>
          </div>
        </div>
        {filtered && (
          <button type="button" onClick={clearAll} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-brand-500 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.06] dark:hover:text-white">
            <X size={13} />
            {copy('清除筛选', 'Clear filters')}
          </button>
        )}
      </div>

      <div role="group" aria-label={copy('到期区间', 'Due range')} className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {dueRanges.map((key) => {
          const active = range === key;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              data-due-range={key}
              onClick={() => setRange(active ? null : key)}
              className={clsx(
                'min-w-0 rounded-lg border p-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 sm:p-3',
                active ? rangeTone[key].active : clsx('bg-transparent', rangeTone[key].idle),
                rangeCounts[key] === 0 && !active && 'opacity-60'
              )}
            >
              <span className={clsx('block font-mono text-xl font-semibold sm:text-2xl', rangeTone[key].value)}>{rangeCounts[key]}</span>
              <span className="mt-0.5 block truncate text-xs font-medium text-slate-700 dark:text-slate-200">{labels[key].label}</span>
              <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">{labels[key].hint}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-3 flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
        <div role="group" aria-label={copy('资产类型', 'Asset type')} className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 md:pb-0">
          <Chip active={assetType === null} onClick={() => setAssetType(null)} count={typeTotal}>{copy('全部类型', 'All types')}</Chip>
          {dueAssetTypes.map((type) => (
            <Chip key={type} active={assetType === type} onClick={() => setAssetType(assetType === type ? null : type)} count={typeCounts[type]}>
              {typeLabels[type]}
            </Chip>
          ))}
        </div>
        <label className="relative block md:w-64">
          <span className="sr-only">{copy('搜索到期项目', 'Search due items')}</span>
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.preventDefault();
                event.stopPropagation();
                setQuery('');
              }
            }}
            placeholder={copy('名称或日期', 'Name or date')}
            className="h-9 w-full rounded-lg border border-slate-200 bg-transparent pl-8 pr-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 dark:border-white/10 dark:text-white"
          />
        </label>
      </div>

      <p aria-live="polite" className="mt-3 text-xs text-slate-500 dark:text-slate-400" data-testid="due-count">
        {filtered
          ? copy(`显示 ${visible.length} / ${items.length} 项`, `Showing ${visible.length} of ${items.length}`)
          : copy(`显示全部 ${items.length} 项`, `Showing all ${items.length}`)}
      </p>

      {actionError && <div className="mt-3"><StateBanner tone="danger">{actionError}</StateBanner></div>}

      <div className="mt-3">
        {items.length === 0 ? (
          <EmptyState title={copy('30 天内没有到期项目', 'Nothing due in the next 30 days')} description={copy('续费日、保号期限与证书到期都会在这里出现。', 'Renewals, keep-alive deadlines and certificate expiries show up here.')} />
        ) : rows.length === 0 ? (
          <EmptyState
            title={copy('没有符合条件的到期项目', 'No due items match these filters')}
            description={copy('换一个区间、资产类型或关键词试试。', 'Try another range, asset type or keyword.')}
            action={<button type="button" onClick={clearAll} className="text-sm font-medium text-brand-600 hover:underline dark:text-brand-300">{copy('清除筛选', 'Clear filters')}</button>}
          />
        ) : (
          <>
            <ul className="space-y-2 sm:hidden" aria-label={copy('到期项目', 'Due items')}>
              {rows.map((row) => <MobileDueCard key={row.id} row={row} columns={columns} />)}
            </ul>
            <div className="hidden sm:block">
              <DataTable columns={columns} data={rows} />
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function Chip({ active, onClick, count, children }: { active: boolean; onClick: () => void; count: number; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={clsx(
        'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-brand-500',
        active
          ? 'border-brand-500 bg-brand-500/10 text-brand-700 dark:text-brand-300'
          : 'border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.06]'
      )}
    >
      {children}
      <span className="font-mono text-[11px] opacity-70">{count}</span>
    </button>
  );
}

/** Narrow screens reuse the table's cell renderers in a stacked card. */
function MobileDueCard({ row, columns }: { row: DueRow; columns: DataTableColumn<DueRow>[] }) {
  const cell = (key: string) => columns.find((column) => column.key === key)?.render(row) ?? null;
  return (
    <li className="rounded-lg border border-slate-200 p-3 dark:border-white/10">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 break-words">
          {cell('name')}
          <div className="mt-0.5">{cell('type')}</div>
        </div>
        <div className="shrink-0 text-right text-sm">{cell('days')}</div>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-sm">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {cell('amount')}
          {cell('date')}
          {cell('status')}
        </div>
        {cell('actions')}
      </div>
    </li>
  );
}
