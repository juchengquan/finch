'use client';

import { useDeferredValue, useId, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { useLocale, useTranslations } from 'next-intl';
import { ActivityFilterPanel, NO_DRAFT, readDraft, type FilterDraft } from '@/components/activity-filter';
import { EmptyState } from '@/components/empty-state';
import { Bookmark, Check, CircleCheck, Dots, Filter, X } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { MonthFigures, MonthHeader } from '@/components/month-header';
import { PendingButtons, PendingFeedRow, useOtherLedgerNote, usePendingActions, type PendingActions } from '@/components/pending-row';
import { TRANSACTION_TABLE_CELL, TransactionRow, TransactionTableRow, type RowSelection } from '@/components/transaction-row';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { HeaderButton } from '@/components/ui/header-button';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { Card, ListCard } from '@/components/ui/list-card';
import { ScreenHeader } from '@/components/ui/screen-header';
import { SearchField } from '@/components/ui/search-field';
import { SectionHeader } from '@/components/ui/section-header';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useHydrated } from '@/components/use-hydrated';
import { useMediaQuery } from '@/components/use-media-query';
import { useToday } from '@/components/use-today';
import { actionIds, activityFeed, activityRows, filterActivity, filterCount, needsReview, type ActivityFeed, type ActivityRow } from '@/lib/activity';
import { monthHeading } from '@/lib/select';
import { useFinanceStore } from '@/lib/store';
import { useSavedSearches, type SavedSearch } from '@/lib/use-saved-searches';
import { cn } from '@/lib/utils';

/** Posted rows drawn at first, and added by each "Show more". */
const PAGE = 200;

/** "Mark all reviewed" asks first from this many rows, as on iOS: some of them are out
 *  of sight by then, and nothing takes it back all at once. */
const ASK_FROM = 10;

export default function ActivityPage() {
  const t = useTranslations('activity');
  const hydrated = useHydrated();
  return (
    <MobilePage header={<ScreenHeader title={t('title')} back backHref="/accounts" />}>
      {hydrated ? <Activity /> : <PageSkeleton rows={4} />}
    </MobilePage>
  );
}

function Activity() {
  const t = useTranslations('activity');
  const tCommon = useTranslations('common');
  const { activeId } = useLedger();
  const today = useToday();
  const transactions = useFinanceStore((s) => s.transactions);
  const allTags = useFinanceStore((s) => s.tags);
  const allCategories = useFinanceStore((s) => s.categories);
  const markAllReviewed = useFinanceStore((s) => s.markAllReviewed);
  const tags = useMemo(() => allTags.filter((tag) => tag.ledgerId === activeId), [allTags, activeId]);

  const [draft, setDraft] = useState(NO_DRAFT);
  const change = (next: Partial<FilterDraft>) => setDraft((d) => ({ ...d, ...next }));
  const [review, setReview] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const panelId = useId();
  // The list follows a copy that may lag, so typing stays quick in a long history.
  const lagging = useDeferredValue(draft);
  const filter = useMemo(() => ({ ...readDraft(lagging, tags), review }), [lagging, tags, review]);
  const now = readDraft(draft, tags);
  const filtersOn = filterCount({ ...now, review });
  const searching = filtersOn > 0 || now.query.trim() !== '';
  const clearFilters = () => setDraft((d) => ({ ...NO_DRAFT, query: d.query }));
  const clearAll = () => setDraft(NO_DRAFT);

  const actions = usePendingActions();
  const { shown } = actions;
  const all = useMemo(() => activityRows(shown(transactions), activeId), [shown, transactions, activeId]);
  const names = useMemo(() => ({
    categories: Object.fromEntries(allCategories.map((c) => [c.id, c.name])),
    tags: Object.fromEntries(allTags.map((tag) => [tag.id, tag.name])),
  }), [allCategories, allTags]);
  const rows = useMemo(() => filterActivity(all, filter, names), [all, filter, names]);
  const unreviewed = useMemo(() => all.filter(needsReview).length, [all]);

  // Another filter or ledger starts from the first page again.
  const shownFor = `${activeId} ${JSON.stringify(filter)}`;
  const [paging, setPaging] = useState({ of: shownFor, limit: PAGE });
  const limit = paging.of === shownFor ? paging.limit : PAGE;
  const feed = useMemo(() => activityFeed(rows, limit, today), [rows, limit, today]);

  // Picking rows is about one ledger, and about the rows the filter shows: nothing out
  // of sight is ever changed.
  const [picking, setPicking] = useState<{ ledgerId: string; keys: ReadonlySet<string> } | null>(null);
  const picks = picking?.ledgerId === activeId ? picking.keys : null;
  const picked = picks ? rows.filter((row) => picks.has(row.key)) : [];
  const pick = (keys: Iterable<string>) => setPicking({ ledgerId: activeId, keys: new Set(keys) });
  const selectionOf = (row: ActivityRow): RowSelection | undefined => picks ? {
    on: picks.has(row.key),
    onToggle: () => pick(picks.has(row.key) ? [...picks].filter((key) => key !== row.key) : [...picks, row.key]),
  } : undefined;

  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const markReviewed = async () => {
    setAsking(false);
    const count = rows.length;
    const entries = rows.flatMap((row) => row.legs.map((leg) => leg.entryId ?? leg.id));
    if ((await markAllReviewed(activeId, { entryIds: [...new Set(entries)] })).ok) toast.success(t('markedReviewedToast', { count }));
  };

  return (
    <PageBody>
      <div className="mb-3 flex items-center gap-2">
        <SearchField
          value={draft.query}
          onChange={(query) => change({ query })}
          label={t('searchAria')}
          placeholder={t('searchPlaceholder')}
          className="flex-1"
        />
        <Button
          variant="outline"
          aria-expanded={panelOpen}
          aria-controls={panelOpen ? panelId : undefined}
          aria-label={t('filterAria', { count: filtersOn })}
          onClick={() => setPanelOpen(!panelOpen)}
          className={cn('h-11 rounded-full px-3.5 md:h-9', filtersOn > 0 && 'border-primary bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary')}
        >
          <Filter size={16} />
          <span className="max-md:hidden">{t('filter')}</span>
          {filtersOn > 0 && <span className="tabular-nums">{filtersOn}</span>}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <HeaderButton aria-label={tCommon('moreActions')}><Dots size={18} /></HeaderButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={picks !== null || rows.length === 0} onClick={() => pick([])}><Check size={14} />{t('select')}</DropdownMenuItem>
            <DropdownMenuItem disabled={!searching} onClick={() => setSaving(true)}><Bookmark size={14} />{t('saveSearch')}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {panelOpen && <ActivityFilterPanel id={panelId} draft={{ ...draft, tagId: now.tagId }} onChange={change} tags={tags} />}

      <Chips
        unreviewed={unreviewed}
        review={review}
        onReview={() => setReview(!review)}
        onApply={(search) => {
          const next: FilterDraft = {
            query: search.query,
            direction: search.direction,
            tagId: search.tagId,
            fromDate: search.fromDate,
            toDate: search.toDate,
            minAmount: search.minAmount?.toString() ?? '',
            maxAmount: search.maxAmount?.toString() ?? '',
          };
          const { tagId } = readDraft(next, tags);
          setDraft({ ...next, tagId });
          if (search.tagId && !tagId) toast.info(t('savedTagGone', { name: search.name }));
        }}
        onClear={filtersOn > 0 ? clearFilters : undefined}
      />

      {review && rows.length > 0 && (
        <div className="mb-4 flex items-center justify-between gap-2 px-4">
          <span className="text-muted-foreground text-[13px]">{t('reviewCount', { count: rows.length })}</span>
          <Button variant="ghost" size="sm" className="text-primary -mr-3" onClick={() => (rows.length < ASK_FROM ? markReviewed() : setAsking(true))}>
            {t('markAllReviewed')}
          </Button>
        </div>
      )}

      <div data-pending-home tabIndex={-1} role="group" aria-label={t('title')} className="outline-none">
        {rows.length === 0 ? (
          <Nothing review={review} searching={searching} unreviewed={unreviewed} onClear={clearAll} />
        ) : (
          <Feed feed={feed} selectionOf={selectionOf} actions={actions} />
        )}
      </div>
      {actions.prompt}

      {feed.remaining > 0 && (
        <Button variant="secondary" className="mt-5 h-10 w-full rounded-xl" onClick={() => setPaging({ of: shownFor, limit: limit + PAGE })}>
          {t('showMore', { total: feed.remaining })}
        </Button>
      )}

      {picks && (
        <PickingBar
          picked={picked}
          total={rows.length}
          onPickAll={() => pick(rows.map((row) => row.key))}
          onDone={() => setPicking(null)}
        />
      )}

      <SaveSearchDialog open={saving} onOpenChange={setSaving} filter={now} />

      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('reviewDialog.title', { count: rows.length })}</DialogTitle>
            <DialogDescription>{t('reviewDialog.description')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">{tCommon('cancel')}</Button></DialogClose>
            <Button onClick={markReviewed}>{t('markAllReviewed')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageBody>
  );
}

const CHIP = 'flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-full text-[13px] font-medium';

/** The review queue, the saved searches, and the way out of a filter. */
function Chips({ unreviewed, review, onReview, onApply, onClear }: {
  unreviewed: number;
  review: boolean;
  onReview: () => void;
  onApply: (search: SavedSearch) => void;
  /** Absent while no filter is on. */
  onClear?: () => void;
}) {
  const t = useTranslations('activity');
  const { activeId } = useLedger();
  const { searches, remove } = useSavedSearches();
  const saved = searches.filter((search) => search.ledgerId === activeId);
  // The queue's chip stays while it is open: it is also the way out.
  const queue = unreviewed > 0 || review;
  if (!queue && saved.length === 0 && !onClear) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center gap-1.5">
      {queue && (
        <button
          type="button"
          aria-pressed={review}
          onClick={onReview}
          className={cn(CHIP, 'focus-ring cursor-pointer px-3', review ? 'bg-primary text-primary-foreground' : 'bg-secondary text-secondary-foreground')}
        >
          <CircleCheck size={14} aria-hidden />
          {t('needsReview', { count: unreviewed })}
        </button>
      )}
      {saved.map((search) => (
        <span key={search.id} className={cn(CHIP, 'bg-secondary text-secondary-foreground gap-0')}>
          <button type="button" onClick={() => onApply(search)} className="focus-ring flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-full pr-1 pl-3">
            <Bookmark size={13} aria-hidden className="shrink-0" />
            <span className="truncate">{search.name}</span>
          </button>
          <button
            type="button"
            onClick={() => remove(search.id)}
            aria-label={t('deleteSavedSearchAria', { name: search.name })}
            className="focus-ring text-muted-foreground hover:text-foreground flex h-full w-7 shrink-0 cursor-pointer items-center justify-center rounded-full"
          >
            <X size={12} />
          </button>
        </span>
      ))}
      {onClear && (
        <button type="button" onClick={onClear} className={cn(CHIP, 'focus-ring text-primary cursor-pointer px-2')}>
          <X size={13} aria-hidden />
          {t('clearFilters')}
        </button>
      )}
    </div>
  );
}

/** Why the list is empty, and the way back. */
function Nothing({ review, searching, unreviewed, onClear }: { review: boolean; searching: boolean; unreviewed: number; onClear: () => void }) {
  const t = useTranslations('activity');
  const clear = searching && <Button variant="outline" size="sm" onClick={onClear}>{t('clearAll')}</Button>;
  if (review) {
    return (
      <EmptyState
        title={t('reviewDone.title')}
        description={unreviewed > 0 ? t('reviewDone.elsewhere', { count: unreviewed }) : t('reviewDone.description')}
        action={unreviewed > 0 && clear}
      />
    );
  }
  return (
    <EmptyState
      icon="search"
      title={t(searching ? 'empty.filteredTitle' : 'empty.title')}
      description={t(searching ? 'empty.filteredDescription' : 'empty.description')}
      action={clear}
    />
  );
}

interface FeedProps {
  feed: ActivityFeed;
  selectionOf: (row: ActivityRow) => RowSelection | undefined;
  actions: PendingActions;
}

function Feed(props: FeedProps) {
  // The one that applies; both, with CSS choosing, until the width is known.
  const wide = useMediaQuery('(min-width: 1024px)');
  return (
    <>
      {wide !== true && <div className="flex flex-col gap-5 lg:hidden"><FeedList {...props} /></div>}
      {wide !== false && <Card className="relative overflow-x-auto p-0 max-lg:hidden"><FeedTable {...props} /></Card>}
    </>
  );
}

/** "To confirm (3)" and "Upcoming (2)", those that have rows. */
function usePendingSections({ due, upcoming }: ActivityFeed) {
  const t = useTranslations('pending');
  return ([['due', due], ['upcoming', upcoming]] as const)
    .filter(([, rows]) => rows.length > 0)
    .map(([kind, rows]) => ({ kind, rows, title: t(kind, { count: rows.length }) }));
}

/** To the page with merchant matching and "Confirm due". A phone has no other way there. */
function PendingLink() {
  const t = useTranslations('activity');
  return <Link href="/pending" className="focus-ring text-primary rounded-sm text-[13px] font-medium no-underline hover:underline">{t('openPending')}</Link>;
}

function FeedList({ feed, selectionOf, actions }: FeedProps) {
  return (
    <>
      {usePendingSections(feed).map(({ kind, rows, title }, i) => (
      <section key={kind} data-pending-section>
        <SectionHeader title={title} figure={i === 0 && <PendingLink />} />
        <ListCard>{rows.map((row) => <PendingFeedRow key={row.key} row={row} actions={actions} selection={selectionOf(row)} />)}</ListCard>
      </section>
      ))}
      {feed.sections.map(({ month, txns, ...totals }) => (
      <section key={month}>
        <MonthHeader month={month} {...totals} net />
        <ListCard>{txns.map((row) => <TransactionRow key={row.key} tx={row.tx} legs={row.legs} selection={selectionOf(row)} showAccount="wide" showReview />)}</ListCard>
      </section>
      ))}
    </>
  );
}

const COLUMNS = ['date', 'merchant', 'category', 'account', 'status', 'amount'] as const;

function FeedTable({ feed, selectionOf, actions }: FeedProps) {
  const t = useTranslations('activity');
  const locale = useLocale();
  const otherLedger = useOtherLedgerNote();
  const band = (title: ReactNode, end: ReactNode) => (
    <tr className="bg-muted/50 border-border border-t">
      <th scope="rowgroup" colSpan={COLUMNS.length} className="text-muted-foreground px-4 py-2 text-left text-[13px] font-semibold">
      <span className="flex flex-wrap items-center justify-between gap-x-3">
        {title}
        <span className="font-normal">{end}</span>
      </span>
      </th>
    </tr>
  );
  return (
    <table className="w-full text-sm">
      <thead>
      <tr className="text-muted-foreground text-left text-[13px]">
        {COLUMNS.map((column) => <th key={column} className={cn('font-medium', TRANSACTION_TABLE_CELL[column])}>{t(`table.${column}`)}</th>)}
      </tr>
      </thead>
      {usePendingSections(feed).map(({ kind, rows, title }, i) => (
        <tbody key={kind} data-pending-section>
          {band(title, i === 0 && <PendingLink />)}
          {rows.map((row) => {
            const selection = selectionOf(row);
            return (
              <TransactionTableRow
                key={row.key}
                tx={row.tx}
                legs={row.legs}
                selection={selection}
                actions={selection ? undefined : <PendingButtons row={row} actions={actions} />}
                note={!selection && otherLedger(row.tx)}
              />
            );
          })}
        </tbody>
      ))}
      {feed.sections.map(({ month, txns, ...totals }) => (
        <tbody key={month}>
          {band(monthHeading(month, locale), <MonthFigures {...totals} net />)}
          {txns.map((row) => <TransactionTableRow key={row.key} tx={row.tx} legs={row.legs} selection={selectionOf(row)} />)}
        </tbody>
      ))}
    </table>
  );
}

/** While rows are being picked: how many, all of them, what to do with them, and done. */
function PickingBar({ picked, total, onPickAll, onDone }: { picked: ActivityRow[]; total: number; onPickAll: () => void; onDone: () => void }) {
  const t = useTranslations('activity.selectMode');
  const { activeId } = useLedger();
  const allCategories = useFinanceStore((s) => s.categories);
  const bulkRecategorize = useFinanceStore((s) => s.bulkRecategorize);
  const categories = allCategories.filter((c) => c.ledgerId === activeId);
  const recategorize = (categoryId: string) => {
    bulkRecategorize(picked.flatMap(actionIds), categoryId);
    toast.success(t('appliedToast', { category: categories.find((c) => c.id === categoryId)?.name ?? '', count: picked.length }));
    onDone();
  };
  return (
    <div
      role="region"
      aria-label={t('regionAria')}
      // Takes the floating +'s place on a phone (see AddTransactionButton).
      data-covers-fab
      className="bg-card border-border fixed inset-x-4 bottom-[calc(var(--finch-mobile-tab-bar-height)+0.75rem)] z-30 flex items-center gap-2 rounded-2xl border p-2 pl-4 shadow-lg md:right-6 md:bottom-6 md:left-auto"
    >
      <div className="mr-auto flex shrink-0 flex-col items-start md:flex-row md:items-center md:gap-3">
        <span className="text-[13px] font-medium whitespace-nowrap tabular-nums" role="status">{t('selectedCount', { count: picked.length })}</span>
        {picked.length < total && (
          <button type="button" onClick={onPickAll} className="focus-ring text-primary cursor-pointer rounded-sm text-[13px] whitespace-nowrap hover:underline">
            {t('selectAll', { total })}
          </button>
        )}
      </div>
      <Select value="" onValueChange={recategorize} disabled={picked.length === 0}>
        <SelectTrigger size="sm" className="w-[150px] min-w-0 shrink"><SelectValue placeholder={t('recategorizePlaceholder')} /></SelectTrigger>
        <SelectContent>
          {categories.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
        </SelectContent>
      </Select>
      <Button variant="ghost" size="icon" className="rounded-full" onClick={onDone} aria-label={t('exitAria')} title={t('exit')}><X size={16} /></Button>
    </div>
  );
}

function SaveSearchDialog({ open, onOpenChange, filter }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filter: ReturnType<typeof readDraft>;
}) {
  const t = useTranslations('activity.saveDialog');
  const tCommon = useTranslations('common');
  const { activeId } = useLedger();
  const { save } = useSavedSearches();
  const [name, setName] = useState('');
  const submit = () => {
    if (!name.trim()) return;
    save({ ...filter, query: filter.query.trim(), ledgerId: activeId, name: name.trim() });
    toast.success(t('savedToast', { name: name.trim() }));
    setName('');
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
        </DialogHeader>
        <Field className="flex flex-col gap-2">
          <Label htmlFor="saved-search-name" className="text-muted-foreground text-xs">{t('name')}</Label>
          <Input
            id="saved-search-name"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
            placeholder={t('namePlaceholder')}
          />
          <p className="text-muted-foreground text-xs">{t('hint')}</p>
        </Field>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{tCommon('cancel')}</Button>
          <Button onClick={submit} disabled={!name.trim()}>{tCommon('save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
