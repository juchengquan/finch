'use client';

import { useDeferredValue, useId, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { useLocale, useTranslations } from 'next-intl';
import { ToggleChip } from '@/components/ui/toggle-chip';
import { ActivityFilterPanel, draftOf, NO_DRAFT, readDraft, type FilterChoices, type FilterDraft } from '@/components/activity-filter';
import { PickingBar, useBulkActions } from '@/components/bulk-actions';
import { EmptyState } from '@/components/empty-state';
import { Bookmark, Check, CircleCheck, Dots, Filter, X } from '@/components/icons';
import { useLedger } from '@/components/ledger-provider';
import { MobilePage, PageBody } from '@/components/mobile-page';
import { MonthFigures, MonthHeader } from '@/components/month-header';
import { PendingButtons, PendingFeedRow, useOtherLedgerNote, usePendingActions, type PendingActions } from '@/components/pending-row';
import { TransactionsCalendar, useCalendarView, ViewSwitch } from '@/components/transactions-calendar';
import { TRANSACTION_TABLE_CELL, TransactionRow, TransactionTableRow, type RowSelection } from '@/components/transaction-row';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { HeaderButton } from '@/components/ui/header-button';
import { Input } from '@/components/ui/input';
import { Field, Label } from '@/components/ui/label';
import { GroupCard } from '@/components/ui/group-card';
import { Card, ListCard } from '@/components/ui/list-card';
import { ScreenHeader } from '@/components/ui/screen-header';
import { SearchField } from '@/components/ui/search-field';
import { SectionHeader } from '@/components/ui/section-header';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useHydrated } from '@/components/use-hydrated';
import { useMediaQuery } from '@/components/use-media-query';
import { useSearchNames } from '@/components/use-search-names';
import { useStored } from '@/components/use-stored';
import { useToday } from '@/components/use-today';
import {
  ACTIVITY_SORTS, activityFeed, activityRows, filterActivity, filterCount, needsReview, sortActivity,
  type ActivityFeed, type ActivityRow, type ActivitySort, type FilterDict,
} from '@/lib/activity';
import { convertViaRates, latestRateMap } from '@/shared/fx';
import { rowsAt } from '@/lib/month-cash';
import { roundToMinorUnits } from '@/shared/round';
import { monthHeading } from '@/shared/select';
import { useFinanceStore } from '@/lib/store';
import { useSavedSearches, type SavedSearch } from '@/lib/use-saved-searches';
import { cn } from '@/lib/utils';

/** Posted rows drawn at first, and added by each "Show more". */
const PAGE = 200;

/** "Mark all reviewed" asks first from this many rows, as on iOS: some of them are out
 *  of sight by then, and nothing takes it back all at once. */
const ASK_FROM = 10;

const totalOf = (row: ActivityRow) => row.total;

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
  const tCalendar = useTranslations('transactionsCalendar');
  const { activeId, active } = useLedger();
  const today = useToday();
  const transactions = useFinanceStore((s) => s.transactions);
  const tags = useFinanceStore((s) => s.tags);
  const categories = useFinanceStore((s) => s.categories);
  const accounts = useFinanceStore((s) => s.accounts);
  const merchants = useFinanceStore((s) => s.counterparties);
  const names = useSearchNames();
  const markAllReviewed = useFinanceStore((s) => s.markAllReviewed);
  const choices = useMemo<FilterChoices>(() => {
    const own = <T extends { ledgerId: string }>(all: readonly T[]) => all.filter((x) => x.ledgerId === activeId);
    return { accounts: own(accounts), categories: own(categories), tags: own(tags), merchants };
  }, [accounts, categories, tags, merchants, activeId]);
  const rates = useFinanceStore((s) => s.exchangeRates);
  const { base } = active;
  const dict = useMemo<FilterDict>(() => {
    const latest = latestRateMap(rates);
    return {
      ...names,
      tree: categories,
      merchants,
      amountIn: (amount, currency) => {
        const converted = convertViaRates(amount, base, currency, latest);
        return converted === null ? null : roundToMinorUnits(converted, currency);
      },
    };
  }, [names, categories, merchants, rates, base]);

  const [draft, setDraft] = useState(NO_DRAFT);
  const [review, setReview] = useState(false);
  // Only posted rows are reviewed, so the queue and "Pending" switch each other off.
  const change = (next: Partial<FilterDraft>) => {
    setDraft((d) => ({ ...d, ...next }));
    if (next.status === 'pending') setReview(false);
  };
  const toggleReview = () => {
    if (!review && draft.status === 'pending') change({ status: 'all' });
    setReview(!review);
  };
  const [panelOpen, setPanelOpen] = useState(false);
  const panelId = useId();
  // The list follows a copy that may lag, so typing stays quick in a long history.
  const lagging = useDeferredValue(draft);
  const filter = useMemo(() => ({ ...readDraft(lagging, choices), review }), [lagging, choices, review]);
  const now = readDraft(draft, choices);
  const filtersOn = filterCount({ ...now, review });
  const searching = filtersOn > 0 || now.query.trim() !== '';
  const clearFilters = () => setDraft((d) => ({ ...NO_DRAFT, query: d.query }));
  const clearAll = () => setDraft(NO_DRAFT);

  const actions = usePendingActions();
  const { shown } = actions;
  const all = useMemo(() => activityRows(shown(transactions), activeId), [shown, transactions, activeId]);
  const rows = useMemo(() => filterActivity(all, filter, dict), [all, filter, dict]);
  const unreviewed = useMemo(() => all.filter(needsReview).length, [all]);

  const [sort, setSort] = useState<ActivitySort>('newest');
  // The device remembers it, as on iOS; the order starts over with the page.
  const [grouping, setGrouping] = useStored('localStorage', 'finch.transactions.byMonth');
  const byMonth = grouping !== 'off';

  // Another filter, order or ledger starts from the first page again.
  const shownFor = `${activeId} ${sort} ${byMonth} ${JSON.stringify(filter)}`;
  const [paging, setPaging] = useState({ of: shownFor, limit: PAGE });
  const limit = paging.of === shownFor ? paging.limit : PAGE;
  const feed = useMemo(() => activityFeed(rows, limit, today, { sort, byMonth }), [rows, limit, today, sort, byMonth]);

  const { view, setView, place } = useCalendarView();
  const inCalendar = view === 'calendar';
  // Pending rows are among the others there, as on iOS.
  const listed = useMemo(
    () => (inCalendar ? sortActivity(rowsAt(rows, { month: place.month, day: place.day }), sort) : rows),
    [inCalendar, rows, place.month, place.day, sort],
  );

  // Picking rows is about one ledger, and about the rows the filter and the calendar
  // show: nothing out of sight is ever changed.
  const [picking, setPicking] = useState<{ ledgerId: string; keys: ReadonlySet<string> } | null>(null);
  const picks = picking?.ledgerId === activeId ? picking.keys : null;
  const picked = picks ? listed.filter((row) => picks.has(row.key)) : [];
  const pick = (keys: Iterable<string>) => setPicking({ ledgerId: activeId, keys: new Set(keys) });
  const selectionOf = (row: ActivityRow): RowSelection | undefined => picks ? {
    on: picks.has(row.key),
    onToggle: () => pick(picks.has(row.key) ? [...picks].filter((key) => key !== row.key) : [...picks, row.key]),
  } : undefined;

  const stopPicking = () => {
    setPicking(null);
    // The bar goes, and the focus with it.
    document.querySelector<HTMLElement>('[data-pending-home]')?.focus({ preventScroll: true });
  };
  const bulk = useBulkActions(stopPicking);

  // On a phone what is upcoming is one line, so that what was posted is on the first screen.
  // Never where it would hide what is looked for or picked, or all there is.
  const [upcomingOpen, setUpcomingOpen] = useState(false);
  // The rows can lag behind the search: cleared, they are still the ones it had found.
  const whole = !searching && !picks && rows.length > 0 && rows.length === all.length;
  const alone = rows.length === feed.upcoming.length;
  const folds = whole && !alone;
  // Shown because it was all there is, it stays open when one of its rows is confirmed.
  if (whole && alone && !upcomingOpen) setUpcomingOpen(true);

  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const markReviewed = async () => {
    setAsking(false);
    const count = rows.length;
    const entries = rows.flatMap((row) => row.legs.map((leg) => leg.entryId ?? leg.id));
    if ((await markAllReviewed(activeId, { entryIds: [...new Set(entries)] })).ok) toast.success(t('markedReviewedToast', { count }));
  };

  const nothing = <Nothing review={review} searching={searching} unreviewed={unreviewed} onClear={clearAll} />;
  return (
    <PageBody>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <ViewSwitch value={view} onChange={setView} />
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
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem disabled={picks !== null || listed.length === 0} onClick={() => pick([])}><Check size={14} />{t('select')}</DropdownMenuItem>
            <DropdownMenuItem disabled={!searching} onClick={() => setSaving(true)}><Bookmark size={14} />{t('saveSearch')}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-muted-foreground text-xs">{t('sort.label')}</DropdownMenuLabel>
            {ACTIVITY_SORTS.map((order) => (
              <DropdownMenuCheckboxItem key={order} checked={sort === order} onCheckedChange={() => setSort(order)}>{t(`sort.${order}`)}</DropdownMenuCheckboxItem>
            ))}
            {!inCalendar && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuCheckboxItem checked={byMonth} onCheckedChange={(on) => setGrouping(on ? null : 'off')}>{t('groupByMonth')}</DropdownMenuCheckboxItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {panelOpen && <ActivityFilterPanel id={panelId} draft={{ ...now, minAmount: draft.minAmount, maxAmount: draft.maxAmount }} onChange={change} />}

      <Chips
        unreviewed={unreviewed}
        review={review}
        onReview={toggleReview}
        onApply={(search) => {
          const next = draftOf(search);
          // What was deleted since goes now, so that it can't come back or be saved again.
          const { accountId, categoryId, merchantId, tagIds } = readDraft(next, choices);
          change({ ...next, accountId, categoryId, merchantId, tagIds });
          const gone = accountId !== next.accountId || categoryId !== next.categoryId || merchantId !== next.merchantId || tagIds.length < next.tagIds.length;
          if (gone) toast.info(t('savedPartGone', { name: search.name }));
        }}
        onClear={filtersOn > 0 ? clearFilters : undefined}
      />

      {/* Not beside a calendar: it would mark other months' rows, out of sight. */}
      {review && !inCalendar && rows.length > 0 && (
        <div className="mb-4 flex items-center justify-between gap-2 px-4">
          <span className="text-muted-foreground text-[13px]">{t('reviewCount', { count: rows.length })}</span>
          <Button variant="ghost" size="sm" className="text-primary -mr-3" onClick={() => (rows.length < ASK_FROM ? markReviewed() : setAsking(true))}>
            {t('markAllReviewed')}
          </Button>
        </div>
      )}

      <div data-pending-home tabIndex={-1} role="group" aria-label={t('title')} className="outline-none">
        {inCalendar ? (
          <TransactionsCalendar
            rows={rows}
            listed={listed}
            amountOf={totalOf}
            place={place}
            about={tCalendar(searching || review ? 'about.filtered' : 'about.all')}
            beside
            empty={nothing}
          >
            {(row) => (row.pending
              ? <PendingFeedRow key={row.key} row={row} actions={actions} selection={selectionOf(row)} />
              : <PostedRow key={row.key} row={row} selection={selectionOf(row)} />)}
          </TransactionsCalendar>
        ) : rows.length === 0 ? nothing : (
          <Feed
            feed={feed}
            order={t(`sort.${sort}`)}
            selectionOf={selectionOf}
            actions={actions}
            upcoming={folds ? { open: upcomingOpen, onOpenChange: setUpcomingOpen } : undefined}
          />
        )}
      </div>
      {actions.prompt}
      {bulk.prompt}

      {!inCalendar && feed.remaining > 0 && (
        <Button variant="secondary" className="mt-5 h-10 w-full rounded-xl" onClick={() => setPaging({ of: shownFor, limit: limit + PAGE })}>
          {t('showMore', { total: feed.remaining })}
        </Button>
      )}

      {picks && (
        <PickingBar
          picked={picked}
          total={listed.length}
          actions={bulk}
          onPickAll={() => pick(listed.map((row) => row.key))}
          onDone={stopPicking}
        />
      )}

      <SaveSearchDialog open={saving} onOpenChange={setSaving} filter={now} />

      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('reviewDialog.title', { count: rows.length })}
        description={t('reviewDialog.description')}
        confirmLabel={t('markAllReviewed')}
        onConfirm={markReviewed}
      />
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
        <ToggleChip pressed={review} onPressedChange={onReview}>
          <CircleCheck size={14} aria-hidden />
          {t('needsReview', { count: unreviewed })}
        </ToggleChip>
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
  /** How the posted rows are sorted, in words, for a list without months. */
  order: string;
  selectionOf: (row: ActivityRow) => RowSelection | undefined;
  actions: PendingActions;
  /** How the narrow list folds what is upcoming; without it, it doesn't. */
  upcoming?: { open: boolean; onOpenChange: (open: boolean) => void };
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

function PostedRow({ row, selection }: { row: ActivityRow; selection?: RowSelection }) {
  return <TransactionRow tx={row.tx} legs={row.legs} selection={selection} showAccount="wide" showReview />;
}

function FeedList({ feed, order, selectionOf, actions, upcoming }: FeedProps) {
  const t = useTranslations('activity');
  const posted = (rows: ActivityRow[]) => (
    <ListCard>{rows.map((row) => <PostedRow key={row.key} row={row} selection={selectionOf(row)} />)}</ListCard>
  );
  return (
    <>
      {usePendingSections(feed).map(({ kind, rows, title }, i) => {
        const list = rows.map((row) => <PendingFeedRow key={row.key} row={row} actions={actions} selection={selectionOf(row)} />);
        return (
          <section key={kind} data-pending-section>
            {kind === 'upcoming' && upcoming ? (
              <GroupCard title={title} action={i === 0 && <span className="pr-2"><PendingLink /></span>} {...upcoming}>{list}</GroupCard>
            ) : (
              <>
                <SectionHeader title={title} figure={i === 0 && <PendingLink />} />
                <ListCard>{list}</ListCard>
              </>
            )}
          </section>
        );
      })}
      {feed.sections.map(({ month, txns, ...totals }) => (
      <section key={month}>
        <MonthHeader month={month} {...totals} net />
        {posted(txns)}
      </section>
      ))}
      {feed.list.length > 0 && (
      <section>
        <SectionHeader title={t('title')} figure={order} />
        {posted(feed.list)}
      </section>
      )}
    </>
  );
}

const COLUMNS = ['date', 'merchant', 'category', 'account', 'status', 'amount'] as const;

function FeedTable({ feed, order, selectionOf, actions }: FeedProps) {
  const t = useTranslations('activity');
  const locale = useLocale();
  const otherLedger = useOtherLedgerNote();
  const posted = (rows: ActivityRow[]) => rows.map((row) => <TransactionTableRow key={row.key} tx={row.tx} legs={row.legs} selection={selectionOf(row)} />);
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
          {posted(txns)}
        </tbody>
      ))}
      {feed.list.length > 0 && <tbody>{band(t('title'), order)}{posted(feed.list)}</tbody>}
    </table>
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
