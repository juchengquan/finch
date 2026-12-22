'use client';

import { Fragment, useDeferredValue, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { CatBar } from '@/components/ui/cat-bar';
import { Amount } from '@/components/ui/amount';
import { PageSkeleton } from '@/components/ui/skeleton';
import { Bookmark, Check, Clock, Doc, Filter, Search, X } from '@/components/icons';
import { MobilePage } from '@/components/mobile-page';
import { ScreenHeader } from '@/components/ui/screen-header';
import { PillGroup } from '@/components/ui/pill-group';
import { SearchButton } from '@/components/command-palette';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useLookups } from '@/components/use-lookups';
import { useAppLocale } from '@/components/i18n-provider';
import { useMediaQuery } from '@/components/use-media-query';
import { useFinanceStore } from '@/lib/store';
import { useSavedSearches, type SavedSearch } from '@/lib/use-saved-searches';
import { useLedger } from '@/components/ledger-provider';
import { useTransactionDialog } from '@/components/transaction-dialog';
import { useRowLinkLabel } from '@/components/use-row-link';
import { RefundBadge } from '@/components/ui/refund-badge';
import { AnomalyBadge } from '@/components/anomaly-badge';
import { EmptyState } from '@/components/empty-state';
import { useHydrated } from '@/components/use-hydrated';
import { useToday } from '@/components/use-today';
import { amountKindClass, amountKindFor } from '@/lib/amount';
import { merchantStats, anomalyScore, txMatchesQuery, kindOf, rowCategoryLabel, timeLabel, whenLabel, dayHeading, activityFeed } from '@/lib/select';
import type { Tx } from '@/lib/store';
import { cn } from '@/lib/utils';

const FILTER_IDS = ['all', 'out', 'in'] as const;

type Filter = (typeof FILTER_IDS)[number];

export default function ActivityPage() {
  const { catById, acctById } = useLookups();
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [minAmt, setMinAmt] = useState('');
  const [maxAmt, setMaxAmt] = useState('');
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  // Review-triage filter: when on, the list narrows to unreviewed confirmed
  // rows so Activity becomes a "what still needs a look" queue.
  const [reviewOnly, setReviewOnly] = useState(false);
  const t = useTranslations('activity');
  const tCommon = useTranslations('common');
  // The pending sections reuse the badge's own words for the two kinds, so a
  // row reads "Upcoming" in its section exactly as its badge would.
  const tBadges = useTranslations('badges');
  const allTxns = useFinanceStore((s) => s.transactions);
  const allTags = useFinanceStore((s) => s.tags);
  const allCategories = useFinanceStore((s) => s.categories);
  const bulkRecategorize = useFinanceStore((s) => s.bulkRecategorize);
  const markAllReviewed = useFinanceStore((s) => s.markAllReviewed);
  const { searches: savedSearches, save: saveSearch, remove: deleteSavedSearch } = useSavedSearches();
  const { activeId } = useLedger();
  const { openTransaction } = useTransactionDialog();
  const rowLinkLabel = useRowLinkLabel();
  const ledgerTags = allTags.filter((t) => t.ledgerId === activeId);
  const { locale } = useAppLocale();
  const ledgerCategories = allCategories.filter((c) => c.ledgerId === activeId);

  // Bulk-recategorize mode: a row tap toggles selection instead of opening the
  // detail sheet, and a floating action bar appears with a category picker.
  // Cleared whenever the user exits the page or switches ledger (Set rebuilds).
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds(new Set());
  };
  const applyBulkCategory = (categoryId: string) => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    bulkRecategorize(ids, categoryId);
    const cat = ledgerCategories.find((c) => c.id === categoryId);
    toast.success(t('selectMode.appliedToast', { category: cat?.name ?? t('row.uncategorized'), count: ids.length }));
    exitSelectMode();
  };
  // Per-merchant stats for the anomaly badge. One pass over the transaction
  // list per render; lookup per row is O(1). Memoized on the txn list + ledger
  // so we don't recompute on every render.
  const stats = useMemo(() => merchantStats(allTxns, activeId), [allTxns, activeId]);

  // Search matches what a row displays (merchant, category title, tags), not
  // just the merchant text — id→name lookups for txMatchesQuery.
  const searchNames = useMemo(
    () => ({
      categories: Object.fromEntries(allCategories.map((c) => [c.id, c.name])),
      tags: Object.fromEntries(allTags.map((t) => [t.id, t.name])),
    }),
    [allCategories, allTags],
  );

  const minA = minAmt.trim() === '' ? null : Number(minAmt);
  const maxA = maxAmt.trim() === '' ? null : Number(maxAmt);
  const activeRangeCount =
    (fromDate ? 1 : 0) + (toDate ? 1 : 0) + (minA != null && Number.isFinite(minA) ? 1 : 0) + (maxA != null && Number.isFinite(maxA) ? 1 : 0);

  // A saved search can name a tag that no longer exists: the id would filter the
  // list with no chip to unset it, so only a tag the ledger still has counts.
  const activeTagFilter = tagFilter && ledgerTags.some((tg) => tg.id === tagFilter) ? tagFilter : null;

  // The list follows a deferred copy of the search text, so typing stays
  // responsive however many transactions there are; it catches up a beat later.
  const deferredQuery = useDeferredValue(query);
  // Filtered, then sorted newest-first (date, then time). Sorting before
  // grouping matters: the consecutive-run grouping assumes same-date rows are
  // adjacent, but the store's order isn't guaranteed date-contiguous
  // (pre-hydration seed order, optimistic prepends), and one date in several
  // groups gives duplicate `key={group.date}` warnings. Memoised: it used to run
  // on every render, including every keystroke.
  const txns = useMemo(() => allTxns
    .filter((t) => {
      if ((t.ledgerId ?? 'personal') !== activeId) return false;
      if (filter === 'in' && t.amount <= 0) return false;
      if (filter === 'out' && t.amount >= 0) return false;
      if (deferredQuery && !txMatchesQuery(t, deferredQuery, searchNames)) return false;
      if (activeTagFilter && !(t.tags ?? []).includes(activeTagFilter)) return false;
      if (fromDate && t.date < fromDate) return false;
      if (toDate && t.date > toDate) return false;
      if (minA != null && Number.isFinite(minA) && Math.abs(t.amount) < minA) return false;
      if (maxA != null && Number.isFinite(maxA) && Math.abs(t.amount) > maxA) return false;
      if (reviewOnly && (t.pending || t.reviewedAt)) return false;
      return true;
    })
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      const at = a.time ?? '';
      const bt = b.time ?? '';
      return at < bt ? 1 : at > bt ? -1 : 0;
    }), [allTxns, activeId, filter, deferredQuery, searchNames, activeTagFilter, fromDate, toDate, minA, maxA, reviewOnly]);

  const today = useToday();
  // Paging: the first PAGE dated rows, more on request. Rendering every row
  // (twice, once per layout) is what made a long history slow. Pending rows are
  // inherently few, so they are never paged: their sections stay whole and
  // "Show more" only appends dated rows. A new filter starts from the first page.
  const PAGE = 200;
  const filterKey = [activeId, filter, deferredQuery, tagFilter, fromDate, toDate, minAmt, maxAmt, reviewOnly].join('|');
  const [paging, setPaging] = useState({ key: filterKey, limit: PAGE });
  const limit = paging.key === filterKey ? paging.limit : PAGE;
  const { sections, remaining } = activityFeed(txns, limit, today);
  // Render the layout that applies (both, CSS-switched, until the viewport is known).
  const isDesktop = useMediaQuery('(min-width: 768px)');

  // Count of unreviewed confirmed rows in the active ledger — drives the
  // "Needs review" toggle badge + the empty-queue celebration.
  const unreviewedCount = allTxns.reduce(
    (n, t) => n + ((t.ledgerId ?? 'personal') === activeId && !t.pending && !t.reviewedAt ? 1 : 0),
    0,
  );

  const clearRangeFilters = () => {
    setFromDate('');
    setToDate('');
    setMinAmt('');
    setMaxAmt('');
  };

  // Saved searches (client-only, localStorage) scoped to the active ledger. Any
  // non-default filter makes the current view "saveable"; the chips re-apply a
  // stored set in one tap.
  const ledgerSearches = savedSearches.filter((s) => s.ledgerId === activeId);
  const hasActiveFilters = query.trim() !== '' || filter !== 'all' || tagFilter !== null || activeRangeCount > 0;

  const applySavedSearch = (s: SavedSearch) => {
    setQuery(s.query);
    setFilter(s.direction);
    setTagFilter(s.tagId);
    setFromDate(s.fromDate);
    setToDate(s.toDate);
    setMinAmt(s.minAmount != null ? String(s.minAmount) : '');
    setMaxAmt(s.maxAmount != null ? String(s.maxAmount) : '');
    if (s.fromDate || s.toDate || s.minAmount != null || s.maxAmount != null) setFiltersOpen(true);
  };

  const confirmSaveSearch = () => {
    const name = saveName.trim();
    if (!name) return;
    saveSearch({
      ledgerId: activeId,
      name,
      query: query.trim(),
      direction: filter,
      tagId: tagFilter,
      fromDate,
      toDate,
      minAmount: minA != null && Number.isFinite(minA) ? minA : null,
      maxAmount: maxA != null && Number.isFinite(maxA) ? maxA : null,
    });
    toast.success(t('saveDialog.savedToast', { name }));
    setSaveName('');
    setSaveOpen(false);
  };

  const hydrated = useHydrated();

  // Pending rows come out of the date flow into one section per kind, due or upcoming
  // (the pure grouping is tested in lib/select.test.ts); the rest keep their
  // day groups. The sort above already ordered each section newest-first.
  const sectionKey = (s: (typeof sections)[number]) =>
    s.kind === 'pending' ? `pending-${s.pendingKind}` : s.date;
  const sectionLabel = (s: (typeof sections)[number]) =>
    s.kind === 'pending'
      ? s.pendingKind === 'upcoming' ? tBadges('upcoming') : tBadges('pending')
      : dayHeading(s.date, today, locale);

  // What the row calls its category slot. A transfer or an adjustment has no
  // category by nature, and "Uncategorized" there was simply wrong (native
  // falls through to the kind's own word too). The pure rule is tested in
  // lib/select.test.ts; only the words come from the catalog here.
  const kindWords = { transfer: t('row.kind.transfer'), adjustment: t('row.kind.adjustment') };
  const categoryLabel = (tx: Tx) =>
    rowCategoryLabel(tx, catById(tx.category).name, kindWords);

  if (!hydrated) {
    return (
      <MobilePage header={<ScreenHeader title={t('title')} trailing={<SearchButton />} />}>
        <PageSkeleton rows={4} />
      </MobilePage>
    );
  }

  return (
    <MobilePage
      header={<ScreenHeader title={t('title')} trailing={<SearchButton />} />}
    >
      <div className="px-5 pb-[120px]">
        <div className="bg-secondary mb-3 flex h-9 items-center gap-2 rounded-full px-3.5">
          <Search size={14} className="text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t('searchAria')} placeholder={t('searchPlaceholder')}
            className="placeholder:text-muted-foreground focus-ring w-full bg-transparent text-[13px] outline-none"
          />
        </div>

        <div className="mb-4 flex flex-wrap items-center gap-1.5">
          <PillGroup
            items={FILTER_IDS.map((f) => ({ id: f, label: t(`filters.${f}`) }))}
            value={filter}
            onChange={setFilter}
            semantics="buttons"
            className="gap-1 p-1"
            itemClassName="h-7 px-2 text-xs font-medium"
          />
          <button
            type="button"
            onClick={() => setFiltersOpen((o) => !o)}
            aria-label={t('toggleFilters')}
            aria-expanded={filtersOpen}
            className={cn(
              'border-border flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border text-[11px] font-medium whitespace-nowrap',
              activeRangeCount > 0
                ? 'border-primary text-primary px-2.5'
                : 'text-muted-foreground px-2.5 max-[379px]:w-9 max-[379px]:justify-center max-[379px]:px-0',
            )}
          >
            <Filter size={13} className="shrink-0" />
            <span className={activeRangeCount > 0 ? 'inline' : 'max-[379px]:hidden'}>
              {t('filtersLabel')}{activeRangeCount > 0 ? ` · ${activeRangeCount}` : ''}
            </span>
          </button>
          {hasActiveFilters && !selectMode && (
            <button
              type="button"
              onClick={() => setSaveOpen(true)}
              aria-label={t('saveSearchAria')}
              className="border-border text-muted-foreground hover:text-foreground flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[11px] font-medium"
            >
              <Bookmark size={13} className="shrink-0" />
              {t('saveSearch')}
            </button>
          )}
          <button
            type="button"
            onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
            aria-label={selectMode ? t('selectMode.exitAria') : t('selectMode.enterAria')}
            aria-pressed={selectMode}
            className={cn(
              'border-border flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border text-[11px] font-medium whitespace-nowrap',
              selectMode
                ? 'border-primary text-primary px-2.5'
                : 'text-muted-foreground px-2.5 max-[379px]:w-9 max-[379px]:justify-center max-[379px]:px-0',
            )}
          >
            {selectMode ? <X size={13} className="shrink-0" /> : <Check size={13} className="shrink-0" />}
            <span className={selectMode ? 'inline' : 'max-[379px]:hidden'}>
              {selectMode ? t('selectMode.exit') : t('selectMode.enter')}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setReviewOnly((v) => !v)}
            aria-label={t('reviewToggleAria')}
            aria-pressed={reviewOnly}
            className={cn(
              'border-border flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[11px] font-medium',
              reviewOnly ? 'border-primary text-primary' : 'text-muted-foreground',
            )}
          >
            <Doc size={13} className="shrink-0" />
            {/* Phones: icon + count, so the row keeps Filters/Select's labels
                even at 360px; the word joins the count from sm up. */}
            <span className="hidden sm:inline">
              {t('reviewToggleShort')}{unreviewedCount > 0 ? ' · ' : ''}
            </span>
            {unreviewedCount > 0 && <span>{unreviewedCount}</span>}
          </button>
        </div>

        {reviewOnly && unreviewedCount > 0 && (
          <div className="mb-4 flex items-center justify-between gap-2">
            <span className="text-muted-foreground text-[11px]">
              {t('reviewCount', { count: unreviewedCount })}
            </span>
            <button
              type="button"
              onClick={() => {
                markAllReviewed(activeId);
                toast.success(t('markedReviewedToast', { count: unreviewedCount }));
              }}
              className="text-primary text-[11px] font-medium underline-offset-2 hover:underline"
            >
              {t('markAllReviewed')}
            </button>
          </div>
        )}
        {reviewOnly && unreviewedCount === 0 && (
          <div className="text-muted-foreground mb-4 flex items-center gap-1.5 text-[12px]">
            <Check size={13} className="text-success" />
            {t('reviewEmpty')}
          </div>
        )}

        {ledgerSearches.length > 0 && (
          <div className="mb-4 flex flex-wrap gap-1.5">
            {ledgerSearches.map((s) => (
              <span
                key={s.id}
                className="bg-secondary text-secondary-foreground flex items-center gap-1 rounded-lg py-1 pr-1 pl-2.5 text-[11px]"
              >
                <button
                  type="button"
                  onClick={() => applySavedSearch(s)}
                  className="hover:text-foreground flex items-center gap-1"
                >
                  <Bookmark size={11} />
                  {s.name}
                </button>
                <button
                  type="button"
                  onClick={() => deleteSavedSearch(s.id)}
                  aria-label={t('deleteSavedSearchAria', { name: s.name })}
                  className="hover:text-foreground text-muted-foreground flex size-4 items-center justify-center rounded-full"
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}

        {filtersOpen && (
          <div className="bg-card border-border mb-4 flex flex-col gap-3 rounded-xl border p-3.5">
            <div className="grid grid-cols-2 gap-3">
              <Field className="flex flex-col gap-1">
                <Label htmlFor="filter-from" className="text-muted-foreground text-[11px]">{t('filterPanel.from')}</Label>
                <Input id="filter-from" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="h-8 text-[12px]" />
              </Field>
              <Field className="flex flex-col gap-1">
                <Label htmlFor="filter-to" className="text-muted-foreground text-[11px]">{t('filterPanel.to')}</Label>
                <Input id="filter-to" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="h-8 text-[12px]" />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field className="flex flex-col gap-1">
                <Label htmlFor="filter-min" className="text-muted-foreground text-[11px]">{t('filterPanel.minAmount')}</Label>
                <Input
                  id="filter-min"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  placeholder="0"
                  value={minAmt}
                  onChange={(e) => setMinAmt(e.target.value)}
                  className="h-8 text-right font-mono text-[12px]"
                />
              </Field>
              <Field className="flex flex-col gap-1">
                <Label htmlFor="filter-max" className="text-muted-foreground text-[11px]">{t('filterPanel.maxAmount')}</Label>
                <Input
                  id="filter-max"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  placeholder="∞"
                  value={maxAmt}
                  onChange={(e) => setMaxAmt(e.target.value)}
                  className="h-8 text-right font-mono text-[12px]"
                />
              </Field>
            </div>
            {(activeRangeCount > 0 || tagFilter) && (
              <div className="flex justify-end">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    clearRangeFilters();
                    setTagFilter(null);
                  }}
                >
                  {t('filterPanel.clear')}
                </Button>
              </div>
            )}
          </div>
        )}

        {tagFilter && !activeTagFilter && (
          <div className="mb-4 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setTagFilter(null)}
              className="bg-foreground text-background flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px]"
            >
              {t('deletedTagChip')}
              <X size={10} />
            </button>
          </div>
        )}

        {ledgerTags.length > 0 && (
          <div className="mb-4 flex flex-wrap gap-1.5">
            {ledgerTags.map((tg) => (
              <button
                key={tg.id}
                type="button"
                onClick={() => setTagFilter((prev) => (prev === tg.id ? null : tg.id))}
                className={cn(
                  'rounded-lg px-2.5 py-1 text-[11px] transition-colors',
                  tagFilter === tg.id
                    ? 'bg-foreground text-background'
                    : 'bg-secondary text-secondary-foreground',
                )}
              >
                {tg.name}
              </button>
            ))}
          </div>
        )}

        {txns.length === 0 && (
          <EmptyState
            icon="search"
            title={t('empty.title')}
            description={
              query || tagFilter || activeRangeCount > 0
                ? t('empty.filteredDescription')
                : t('empty.freshDescription')
            }
          />
        )}

        {/* Mobile: grouped feed */}
        {isDesktop !== true && <div className="md:hidden">
          {sections.map((section) => (
            <div key={sectionKey(section)} className="mb-4">
              <h2 className={cn(
                'mb-1 px-1 font-mono text-[10px] tracking-wider uppercase',
                section.kind === 'pending' ? 'text-warning' : 'text-muted-foreground',
              )}>
                {sectionLabel(section)}
              </h2>
              <div className="bg-card border-border overflow-hidden rounded-xl border">
                {section.items.map((tx, i) => {
                  const cat = catById(tx.category);
                  const inc = tx.amount > 0;
                  const selected = selectedIds.has(tx.id);
                  const linkLabel = rowLinkLabel(tx);
                  const tone = amountKindFor(kindOf(tx), tx.amount);
                  // The section header already names the day, so the row's
                  // second line starts at the time (when set) and gives the rest
                  // of the width to category, note and account. It wraps to two
                  // lines instead of truncating the note away on a phone.
                  const meta = [
                    timeLabel(tx.time),
                    categoryLabel(tx),
                    tx.note?.trim(),
                    acctById(tx.account).name,
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <button
                      key={tx.id}
                      type="button"
                      onClick={() => (selectMode ? toggleSelected(tx.id) : openTransaction(tx.id))}
                      aria-pressed={selectMode ? selected : undefined}
                      className={cn(
                        'flex w-full items-start gap-3 p-3.5 text-left',
                        i && 'border-border border-t',
                        selectMode && selected && 'bg-primary/5',
                      )}
                    >
                      {selectMode ? (
                        <span
                          className={cn(
                            'flex size-4 shrink-0 items-center justify-center rounded-full border',
                            selected ? 'bg-primary border-primary text-primary-foreground' : 'border-border',
                          )}
                          aria-hidden
                        >
                              {selected && <Check size={10} />}
                        </span>
                      ) : (
                        <CatBar color={cat.color} />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          {!selectMode && !tx.pending && !tx.reviewedAt && (
                            <span
                              className="bg-primary/70 size-1.5 shrink-0 rounded-full"
                              aria-label={t('row.needsReview')}
                              title={t('row.needsReview')}
                            />
                          )}
                          <span className="truncate text-sm font-medium">{tx.merchant}</span>
                          {tx.pending && (
                            <Clock
                              size={11}
                              className="text-warning shrink-0"
                              aria-label={t('row.pending')}
                            />
                          )}
                          {tx.kind === 'refund' && <RefundBadge />}
                          {(() => {
                            const a = anomalyScore(tx, stats);
                            return a?.isAnomaly ? <AnomalyBadge zScore={a.zScore} mean={a.mean} currency={tx.nativeAmount != null ? tx.currency : undefined} /> : null;
                          })()}
                        </div>
                        <div className="text-muted-foreground mt-0.5 line-clamp-2 text-[11px] break-words">
                          {meta}
                        </div>
                        {linkLabel && (
                          <div className="text-muted-foreground mt-0.5 truncate text-[11px]">{linkLabel}</div>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2 self-start">
                        <Amount
                          value={tx.amount}
                          kind={tone}
                          signed={inc}
                          className="text-sm font-medium"
                        />
                        {/* Kind stripe, native-style: the amount's own colour as a
                            marker, so a transfer leg reads blue in both directions. */}
                        <span
                          aria-hidden
                          className={cn('h-8 w-[3px] rounded-full bg-current', amountKindClass(tone))}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>}

        {/* Desktop: table */}
        {isDesktop !== false && txns.length > 0 && (
          <div className="bg-card border-border hidden overflow-hidden rounded-xl border md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-muted-foreground border-border border-b text-left text-[11px] tracking-wide uppercase">
                  <th className="px-4 py-2.5 font-medium">{t('table.date')}</th>
                  <th className="px-4 py-2.5 font-medium">{t('table.merchant')}</th>
                  <th className="px-4 py-2.5 font-medium">{t('table.category')}</th>
                  <th className="px-4 py-2.5 font-medium">{t('table.account')}</th>
                  <th className="px-4 py-2.5 font-medium">{t('table.status')}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{t('table.amount')}</th>
                </tr>
              </thead>
              <tbody>
                {sections.map((section, si) => (
                  <Fragment key={sectionKey(section)}>
                    {section.kind === 'pending' && (
                      <tr className="bg-secondary/40">
                        <th scope="colgroup" colSpan={6} className="text-warning px-4 py-2 text-left font-mono text-[10px] font-normal tracking-wider uppercase">
                          {sectionLabel(section)}
                        </th>
                      </tr>
                    )}
                    {section.items.map((tx, i) => {
                      const cat = catById(tx.category);
                      const inc = tx.amount > 0;
                      const selected = selectedIds.has(tx.id);
                      const linkLabel = rowLinkLabel(tx);
                      const tone = amountKindFor(kindOf(tx), tx.amount);
                      // A table row can't carry a button role without breaking the
                      // table, so the first cell holds a real button that spans it:
                      // keyboard and screen-reader users operate the row there, a
                      // pointer anywhere on the row still opens it.
                      const onActivate = () => (selectMode ? toggleSelected(tx.id) : openTransaction(tx.id));
                      const activateLabel = selectMode
                        ? t('selectMode.toggleRowAria', { merchant: tx.merchant })
                        : t('row.openAria', { merchant: tx.merchant });
                      return (
                        <tr
                          key={tx.id}
                          onClick={onActivate}
                          className={cn(
                            'border-border hover:bg-secondary/40 cursor-pointer border-t',
                            // The very first data row has no top border; a pending
                            // header row above it already draws the separation.
                            si === 0 && i === 0 && 'border-t-0',
                            selectMode && selected && 'bg-primary/5',
                          )}
                        >
                          <td className="text-muted-foreground p-0 font-mono text-xs whitespace-nowrap">
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); onActivate(); }}
                              aria-pressed={selectMode ? selected : undefined}
                              aria-label={activateLabel}
                              className="focus-ring h-full w-full px-4 py-2.5 text-left font-mono text-xs outline-none"
                            >
                              {whenLabel(tx.date, tx.time)}
                            </button>
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-2.5">
                              {selectMode ? (
                                <span
                                  className={cn(
                                    'flex size-4 shrink-0 items-center justify-center rounded-full border',
                                    selected ? 'bg-primary border-primary text-primary-foreground' : 'border-border',
                                  )}
                                  aria-hidden
                                >
                              {selected && <Check size={10} />}
                                </span>
                              ) : (
                                <CatBar color={cat.color} className="h-4" />
                              )}
                              <div className="min-w-0">
                                {tx.merchant}
                                {linkLabel && <div className="text-muted-foreground text-[11px]">{linkLabel}</div>}
                              </div>
                              {tx.kind === 'refund' && <RefundBadge />}
                              {(() => {
                                const a = anomalyScore(tx, stats);
                                return a?.isAnomaly ? <AnomalyBadge zScore={a.zScore} mean={a.mean} currency={tx.nativeAmount != null ? tx.currency : undefined} /> : null;
                              })()}
                            </div>
                          </td>
                          <td className="text-muted-foreground px-4 py-2.5">{categoryLabel(tx)}</td>
                          <td className="text-muted-foreground px-4 py-2.5">{acctById(tx.account).name}</td>
                          <td className="px-4 py-2.5 text-xs">
                            {tx.pending ? (
                              <span className="text-warning">{t('table.pending')}</span>
                            ) : (
                              <span className="text-muted-foreground">{t('table.posted')}</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <Amount value={tx.amount} kind={tone} signed={inc} />
                          </td>
                        </tr>
                      );
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {remaining > 0 && (
          <button
            type="button"
            onClick={() => setPaging({ key: filterKey, limit: limit + PAGE })}
            className="bg-secondary text-foreground mt-3 h-10 w-full rounded-xl text-sm font-medium"
          >
            {t('showMore', { total: remaining })}
          </button>
        )}
      </div>

      {selectMode && (
        <div
          role="region"
          aria-label={t('selectMode.regionAria')}
          className="bg-card border-border fixed inset-x-3 bottom-[88px] z-30 flex items-center gap-2 rounded-2xl border p-2.5 shadow-lg md:right-6 md:bottom-6 md:left-auto md:max-w-md"
        >
          <span className="font-mono text-[11px] font-medium">
            {t('selectMode.selectedCount', { count: selectedIds.size })}
          </span>
          {selectedIds.size < txns.length && (
            <button
              type="button"
              onClick={() => setSelectedIds(new Set(txns.map((tx) => tx.id)))}
              className="text-primary text-[11px] underline-offset-2 hover:underline"
            >
              {t('selectMode.selectAll', { total: txns.length })}
            </button>
          )}
          <div className="flex-1" />
          <Select
            value=""
            onValueChange={applyBulkCategory}
            disabled={selectedIds.size === 0}
          >
            <SelectTrigger size="sm" className="w-[150px]">
              <SelectValue placeholder={t('selectMode.recategorizePlaceholder')} />
            </SelectTrigger>
            <SelectContent>
              {ledgerCategories.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('saveDialog.title')}</DialogTitle>
          </DialogHeader>
          <Field className="flex flex-col gap-2">
            <Label htmlFor="saved-search-name" className="text-muted-foreground text-[11px]">{t('saveDialog.name')}</Label>
            <Input
              id="saved-search-name"
              autoFocus
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') confirmSaveSearch();
              }}
              placeholder={t('saveDialog.namePlaceholder')}
            />
            <p className="text-muted-foreground text-[11px]">
              {t('saveDialog.hint')}
            </p>
          </Field>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setSaveOpen(false)}>{tCommon('cancel')}</Button>
            <Button onClick={confirmSaveSearch} disabled={!saveName.trim()}>{tCommon('save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </MobilePage>
  );
}
