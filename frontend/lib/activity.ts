// What the Activity and Pending pages list. The store holds a row per account a
// transaction touches; these pages show a row per transaction, so they count, select
// and confirm the same things (#1039).

import {
  byPurchase, kindOf, monthFeed, pendingKindOf, txMatchesQuery, type MonthSection, type SearchNames,
} from '@/lib/select';
import { roundSum } from '@/lib/round';
import type { Tx } from '@/lib/store';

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

/** Posted, and not all of it looked at yet. */
export const needsReview = (row: ActivityRow): boolean => !row.pending && row.legs.some((l) => !l.reviewedAt);

export interface ActivityFilter {
  query: string;
  direction: 'all' | 'in' | 'out';
  tagId: string | null;
  /** YYYY-MM-DD, both included; '' is open. */
  fromDate: string;
  toDate: string;
  /** Without sign, both included; null is open. */
  minAmount: number | null;
  maxAmount: number | null;
  /** Only what nobody has reviewed. */
  review: boolean;
}

export const NO_FILTER: ActivityFilter = {
  query: '', direction: 'all', tagId: null, fromDate: '', toDate: '', minAmount: null, maxAmount: null, review: false,
};

/** How many filters are on, without the search text and the review queue: they show by
 *  themselves on the page. */
export const filterCount = (f: ActivityFilter): number =>
  [f.direction !== 'all', f.tagId, f.fromDate, f.toDate, f.minAmount !== null, f.maxAmount !== null].filter(Boolean).length;

/**
 * The rows a filter leaves. They are matched as drawn: a purchase by its whole amount.
 * "Money in" or "Money out" leaves one side of a transfer, which is then a row of its
 * own and counts in the totals, as on iOS.
 */
export function filterActivity(rows: readonly ActivityRow[], f: ActivityFilter, names: SearchNames): ActivityRow[] {
  const query = f.query.trim();
  const inRange = (t: Tx) => {
    const size = Math.abs(t.amount);
    return (f.minAmount === null || size >= f.minAmount) && (f.maxAmount === null || size <= f.maxAmount);
  };
  const goes = (t: Tx) => f.direction === 'all' || (f.direction === 'in' ? t.amount > 0 : t.amount < 0);
  return rows.flatMap((row) => {
    if (f.review && !needsReview(row)) return [];
    if (f.fromDate && row.date < f.fromDate) return [];
    if (f.toDate && row.date > f.toDate) return [];
    if (f.tagId && !row.tx.tags?.includes(f.tagId)) return [];
    if (query && !row.legs.some((l) => txMatchesQuery(l, query, names))) return [];
    const sides = isTransfer(row.tx) ? row.legs : [row.tx];
    if (!sides.some(inRange)) return [];
    const kept = sides.filter(goes);
    if (kept.length === 0) return [];
    return kept.length === sides.length ? [row] : [toRow(kept)];
  });
}

export interface ActivityFeed {
  /** Pending, dated today or earlier. */
  due: ActivityRow[];
  /** Pending, dated later. */
  upcoming: ActivityRow[];
  /** The first `limit` posted rows by month; the totals are the whole month's. */
  sections: MonthSection<ActivityRow>[];
  remaining: number;
}

/** The sections of the feed, from its filtered rows. There are never many pending rows,
 *  so all of them are there however little of the history is. */
export function activityFeed(rows: readonly ActivityRow[], limit: number, today: string | null): ActivityFeed {
  const pending = (kind: 'due' | 'upcoming') => rows.filter((r) => r.pending && pendingKindOf(r.tx, today) === kind);
  return {
    due: pending('due'),
    upcoming: pending('upcoming'),
    ...monthFeed(rows.filter((r) => !r.pending), (r) => r.total, limit),
  };
}
