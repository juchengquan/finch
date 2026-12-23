// What the Activity and Pending pages list. The store holds a row per account a
// transaction touches; these pages show a row per transaction, so they count, select
// and confirm the same things (#1039).

import { expandDescendants } from '@/lib/db/domain/categories/queries';
import {
  byPurchase, kindOf, merchantResolver, monthFeed, pendingKindOf, txMatchesQuery, type MonthSection, type SearchNames,
} from '@/shared/select';
import { roundSum } from '@/shared/round';
import type { Tx } from '@/shared/types/transactions';

/** One transaction as a list shows it. */
export interface ActivityRow {
  key: string;
  /** What is drawn and opened. A purchase paid from several accounts carries the whole
   *  amount; a transfer is the side the money left from. */
  tx: Tx;
  /** The store's rows behind it: a transfer's two sides (from, to), a purchase's payments. */
  legs: Tx[];
  date: string;
  pending: boolean;
  /** What it adds to a total, in the ledger's base. The two sides of a transfer cancel,
   *  all but what an exchange cost. */
  total: number;
}

const isTransfer = (t: Tx) => kindOf(t) === 'transfer';

function toRow(legs: Tx[]): ActivityRow {
  const [first] = legs;
  const whole = { key: first.id, date: first.date, pending: !!first.pending, total: roundSum(legs.reduce((sum, l) => sum + l.amount, 0)) };
  if (legs.length === 1) return { ...whole, tx: first, legs };
  if (isTransfer(first)) {
    const ordered = [...legs].sort((a, b) => a.amount - b.amount);
    return { ...whole, tx: ordered[0], legs: ordered };
  }
  return {
    ...whole,
    legs,
    tx: {
      ...byPurchase(legs)[0],
      tags: [...new Set(legs.flatMap((l) => l.tags ?? []))],
      reviewedAt: legs.every((l) => l.reviewedAt) ? first.reviewedAt : null,
    },
  };
}

/** A ledger's transactions, a row each, newest first. The cards of one iOS purchase are
 *  separate entries, and stay apart when their status or date differ. */
export function activityRows(txns: readonly Tx[], ledgerId: string): ActivityRow[] {
  const groups = new Map<string, Tx[]>();
  for (const t of txns) {
    if ((t.ledgerId ?? 'personal') !== ledgerId) continue;
    const key = `${t.groupId ?? t.entryId ?? t.transferGroupId ?? t.id}|${t.date}|${!!t.pending}`;
    const legs = groups.get(key);
    if (legs) legs.push(t);
    else groups.set(key, [t]);
  }
  const moment = (r: ActivityRow) => `${r.date} ${r.tx.time ?? ''}`;
  return [...groups.values()].map(toRow).sort((a, b) => (moment(a) < moment(b) ? 1 : moment(a) > moment(b) ? -1 : 0));
}

/** What to name when acting on the whole of a row: the id of one leg per entry. */
export function actionIds(row: ActivityRow): string[] {
  return [...new Map([...row.legs].reverse().map((l) => [l.entryId ?? l.id, l.id])).values()].reverse();
}

/** The same for giving it another category: only the entries that have a single one to
 *  change. A transfer and an adjustment have none, a split has several, and the server
 *  can't rebuild a purchase paid from several accounts; it skips all of those. */
export function recategorizableIds(row: ActivityRow): string[] {
  const ids = new Set(actionIds(row));
  return row.legs
    .filter((l) => ids.has(l.id) && ['expense', 'income', 'refund'].includes(kindOf(l)) && (l.accountLegCount ?? 1) === 1 && (l.splits?.length ?? 0) < 2)
    .map((l) => l.id);
}

/** Whether a filter shows only a part of it: one side of a transfer, one payment of a
 *  purchase. What acts on the row still acts on the whole of that entry. */
export function shownInPart(row: ActivityRow): boolean {
  const entryOf = (l: Tx) => l.entryId ?? l.id;
  return row.legs.some((l) => (l.accountLegCount ?? 1) > row.legs.filter((o) => entryOf(o) === entryOf(l)).length);
}

/** Posted, and not all of it looked at yet. */
export const needsReview = (row: ActivityRow): boolean => !row.pending && row.legs.some((l) => !l.reviewedAt);

export interface ActivityFilter {
  query: string;
  direction: 'all' | 'in' | 'out';
  status: 'all' | 'pending' | 'posted';
  /** One account: what it paid, got or moved, as on its own page. */
  accountId: string | null;
  /** With every category under it. */
  categoryId: string | null;
  merchantId: string | null;
  /** Rows with any of these, or only those with all of them; [] is open. */
  tagIds: readonly string[];
  tagsMatch: 'any' | 'all';
  /** YYYY-MM-DD, both included; '' is open. */
  fromDate: string;
  toDate: string;
  /** Without sign, both included; null is open. */
  minAmount: number | null;
  maxAmount: number | null;
  /** What the two limits are in; null is the ledger's base. */
  amountCurrency: string | null;
  /** Only what nobody has reviewed. */
  review: boolean;
}

export const NO_FILTER: ActivityFilter = {
  query: '', direction: 'all', status: 'all', accountId: null, categoryId: null, merchantId: null, tagIds: [], tagsMatch: 'any', fromDate: '', toDate: '', minAmount: null, maxAmount: null, amountCurrency: null, review: false,
};

/** How many filters are on, without the search text and the review queue: they show by
 *  themselves on the page. */
export const filterCount = (f: ActivityFilter): number =>
  [
    f.direction !== 'all', f.status !== 'all', f.accountId, f.categoryId, f.merchantId, f.tagIds.length > 0,
    f.fromDate, f.toDate, f.minAmount !== null, f.maxAmount !== null,
  ].filter(Boolean).length;

/** What a filter looks things up in. */
export interface FilterDict extends SearchNames {
  /** For the categories under the one picked. */
  tree?: { id: string; parentId: string | null }[];
  merchants?: readonly { id: string; name: string }[];
  /** An amount in the ledger's base as the lists print it in another currency; null
   *  without a rate. */
  amountIn?: (amount: number, currency: string) => number | null;
}

/**
 * The rows a filter leaves. They are matched as drawn: a purchase by its whole amount.
 *
 * An account leaves only its own part of a row: its side of a transfer, its payment of
 * a purchase. "Money in" or "Money out" leaves one side of a transfer. What is left is
 * then a row of its own and counts in the totals, as on iOS, so they say what moved
 * through that account.
 *
 * An amount is compared as it is printed, in the currency the limits are in. Without a
 * rate to that currency they filter nothing.
 *
 * A category matches any part of a split; the row and the totals still have the whole
 * purchase. A merchant matches as on its page: linked to it, or named after it.
 */
export function filterActivity(rows: readonly ActivityRow[], f: ActivityFilter, dict: FilterDict): ActivityRow[] {
  const query = f.query.trim();
  const categories = f.categoryId ? expandDescendants([f.categoryId], dict.tree ?? []) : null;
  const inCategory = (t: Tx) => (t.splits?.length ? t.splits.map((s) => s.categoryId) : [t.category]).some((id) => id != null && categories!.has(id));
  const merchantOf = f.merchantId ? merchantResolver(dict.merchants ?? []) : null;
  const tagged = (t: Tx) => {
    const has = (id: string) => !!t.tags?.includes(id);
    return f.tagIds.length === 0 || (f.tagsMatch === 'all' ? f.tagIds.every(has) : f.tagIds.some(has));
  };
  const inRange = (t: Tx) => {
    const size = f.amountCurrency === null ? Math.abs(t.amount) : dict.amountIn?.(Math.abs(t.amount), f.amountCurrency) ?? null;
    if (size === null) return true;
    return (f.minAmount === null || size >= f.minAmount) && (f.maxAmount === null || size <= f.maxAmount);
  };
  const goes = (t: Tx) => f.direction === 'all' || (f.direction === 'in' ? t.amount > 0 : t.amount < 0);
  return rows.flatMap((whole) => {
    const own = f.accountId ? whole.legs.filter((l) => l.account === f.accountId) : whole.legs;
    if (own.length === 0) return [];
    const row = own.length === whole.legs.length ? whole : toRow(own);
    if (f.review && !needsReview(row)) return [];
    if (f.status !== 'all' && row.pending !== (f.status === 'pending')) return [];
    if (f.fromDate && row.date < f.fromDate) return [];
    if (f.toDate && row.date > f.toDate) return [];
    if (!tagged(row.tx)) return [];
    if (categories && !row.legs.some(inCategory)) return [];
    if (merchantOf && !row.legs.some((l) => merchantOf(l) === f.merchantId)) return [];
    if (query && !row.legs.some((l) => txMatchesQuery(l, query, dict))) return [];
    const sides = isTransfer(row.tx) ? row.legs : [row.tx];
    if (!sides.some(inRange)) return [];
    const kept = sides.filter(goes);
    if (kept.length === 0) return [];
    return kept.length === sides.length ? [row] : [toRow(kept)];
  });
}

export const ACTIVITY_SORTS = ['newest', 'oldest', 'largest', 'smallest'] as const;
export type ActivitySort = (typeof ACTIVITY_SORTS)[number];

/** Rows that come newest first, in another order. By size within each month, the months
 *  newest first, or over the whole list; of equal size the newest is first. */
export function sortActivity(rows: ActivityRow[], sort: ActivitySort, byMonth = false): ActivityRow[] {
  if (sort === 'newest') return rows;
  if (sort === 'oldest') return [...rows].reverse();
  const size = (r: ActivityRow) => Math.abs(r.tx.amount) * (sort === 'largest' ? -1 : 1);
  const month = (r: ActivityRow) => r.date.slice(0, 7);
  return [...rows].sort((a, b) => (byMonth && month(b).localeCompare(month(a))) || size(a) - size(b));
}

export interface ActivityFeed {
  /** Pending, dated today or earlier. */
  due: ActivityRow[];
  /** Pending, dated later. */
  upcoming: ActivityRow[];
  /** The first `limit` posted rows by month; the totals are the whole month's. */
  sections: MonthSection<ActivityRow>[];
  /** The same rows as one list instead, when they aren't grouped by month. */
  list: ActivityRow[];
  remaining: number;
}

/** The sections of the feed, from its filtered rows, which come newest first. There are
 *  never many pending rows, so all of them are there however little of the history is,
 *  and newest first whatever the order below them, as on iOS. */
export function activityFeed(
  rows: readonly ActivityRow[],
  limit: number,
  today: string | null,
  { sort = 'newest', byMonth = true }: { sort?: ActivitySort; byMonth?: boolean } = {},
): ActivityFeed {
  const pending = (kind: 'due' | 'upcoming') => rows.filter((r) => r.pending && pendingKindOf(r.tx, today) === kind);
  const posted = sortActivity(rows.filter((r) => !r.pending), sort, byMonth);
  return {
    due: pending('due'),
    upcoming: pending('upcoming'),
    ...(byMonth
      ? { ...monthFeed(posted, (r) => r.total, limit), list: [] }
      : { sections: [], list: posted.slice(0, limit), remaining: Math.max(0, posted.length - limit) }),
  };
}
