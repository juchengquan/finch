// Client-side selectors over the store's projected state. These mirror the SQL
// read queries in lib/db/queries/* so the read screens can compute from the
// store (which mirrors the server DB) instead of a second in-browser query DB.

import type { Tx, TxSplit, ScheduledTemplate } from '@/lib/store';
import type { AccountRow } from '@/lib/db/domain/accounts/types';
import type { ListOptions } from '@/lib/db/domain/transactions/types';
import type { Transfer } from '@/lib/db/domain/transfers/types';
import type { BudgetRow } from '@/lib/db/domain/budgets/types';
import type { Holding } from '@/lib/db/domain/holdings/types';
import type { Attachment } from '@/lib/db/domain/attachments/types';
import type { AccountType } from '@/lib/account-types';
import { occurrencesUpTo } from '@/lib/recurrence';
import { expandDescendants } from '@/lib/db/domain/categories/queries';
import { r2, roundSum, roundTo, roundToMinorUnits } from '@/lib/round';
import { minorUnits } from '@/lib/currency';
import { convertAtDate } from '@/lib/fx';
import type { ExchangeRate } from '@/lib/db/domain/_app/system.types';

const ledgerOf = (t: Tx) => t.ledgerId ?? 'personal';
const templateLedgerOf = (t: ScheduledTemplate) => t.ledgerId ?? 'personal';

/** Groups a row with every other row of the same purchase. Mirrors iOS
 *  `Tx.purchaseKey`; three levels, most specific first:
 *  - `groupId`: a grid purchase (split by card AND by category) is one entry
 *    per card, so several transactions; without this it counts once per card.
 *  - `entryId`: a purchase paid from several cards is one entry with several
 *    payment legs, and `Tx.id` is the posting id.
 *  - `id`: a fixture written before these fields existed. It counts each row
 *    separately rather than collapsing every such row under one undefined key. */
export const purchaseKey = (t: Tx): string => t.groupId ?? t.entryId ?? t.id;

/** One row per purchase: the payment legs of a split-tender purchase summed into
 *  a single row carrying the true total. Mirrors iOS `Selectors.byPurchase`.
 *
 *  Use wherever a statistic or ranking needs what was actually spent — a mean, a
 *  variance, a z-score, a "biggest". For counting alone `purchaseKey` is enough.
 *
 *  `nativeAmount`/`currency` are dropped when the legs disagree: split tender is
 *  multi-currency and consumers read `nativeAmount ?? amount`, so summing raw
 *  natives across currencies would hand them a number that is not money in any
 *  unit — worse than the comparable base amount they fall back to.
 *
 *  Identity fields (`id`, `account`, `clearedAt`, `pending`) are the FIRST leg's;
 *  do not use this where a specific leg's account or reconcile mark matters. On a
 *  transfer the legs cancel to amount 0 — every caller filters by kind first.
 *
 *  Categories are kept by amount (#904). The legs of one entry already share its
 *  `splits`, so those need nothing. A grid purchase is several entries, one per
 *  card, each with its own categories: collapsed, the row carries every card's
 *  categories as `splits`, ONE share per category (summed across cards, so a
 *  2×2 grid is the same as one split purchase), and `category` is the largest
 *  of those, as the projection picks for a split entry. Anything that reads `splits` before
 *  `category` (category spend, the digest, suggestions, the weekday card) then
 *  books a 60 food + 40 transport purchase as exactly that. */
export function byPurchase(txns: Tx[]): Tx[] {
  const order: string[] = [];
  const acc = new Map<string, Tx>();
  const entriesOf = new Map<string, Set<string>>();
  for (const t of txns) {
    const key = purchaseKey(t);
    const seen = acc.get(key);
    if (!seen) {
      order.push(key);
      acc.set(key, { ...t });
      entriesOf.set(key, new Set([t.entryId ?? t.id]));
      continue;
    }
    const entries = entriesOf.get(key)!;
    if (!entries.has(t.entryId ?? t.id)) {
      // Another card of a grid purchase: before the amounts are summed, while
      // `seen` still holds only the rows merged so far.
      entries.add(t.entryId ?? t.id);
      const splits = sumByCategory([...categoryShares(seen), ...categoryShares(t)]);
      seen.splits = splits;
      seen.category = splits.reduce((a, b) => (Math.abs(b.amountBase) > Math.abs(a.amountBase) ? b : a)).categoryId;
    }
    seen.amount = roundSum(seen.amount + t.amount);
    seen.accountAmount = undefined; // per leg; a merged row is several
    if (seen.currency === t.currency && seen.nativeAmount != null && t.nativeAmount != null) {
      seen.nativeAmount = roundSum(seen.nativeAmount + t.nativeAmount);
    } else {
      seen.currency = undefined;
      seen.nativeAmount = undefined;
    }
  }
  return order.map((k) => acc.get(k)!).filter(Boolean);
}

/** A row's category shares, signed like its amount: its `splits`, or its one
 *  category as a single share named by the row's id. An uncategorised row is a
 *  share with no category, so the shares still add up to the amount. */
function categoryShares(t: Tx): TxSplit[] {
  if (t.splits && t.splits.length) return t.splits.map((s) => ({ ...s }));
  return [{ id: t.id, categoryId: t.category, amount: t.amount, amountBase: t.amount, description: null }];
}

/** One share per category, in the order each first appears; a summed share
 *  keeps the first piece's id. */
function sumByCategory(shares: TxSplit[]): TxSplit[] {
  const out = new Map<string | null, TxSplit>();
  for (const s of shares) {
    const seen = out.get(s.categoryId);
    if (!seen) { out.set(s.categoryId, { ...s }); continue; }
    seen.amount = roundSum(seen.amount + s.amount);
    seen.amountBase = roundSum(seen.amountBase + s.amountBase);
  }
  return [...out.values()];
}

/** A transaction's kind, with a fallback for pre-hydration seed rows that
 *  predate the `kind` column (derived from the transfer link + amount sign).
 *  'interledger' (half of a transfer between ledgers, iOS-only) is none of the
 *  others, so every `=== 'expense'`-style test leaves it out. The ones that test
 *  by exclusion name it (#904): it is neither income nor expense in cashflow,
 *  no budget counts it, and net worth explained gives it a bucket of its own. */
export const kindOf = (t: Tx): NonNullable<Tx['kind']> =>
  t.kind ?? (t.transferGroupId ? 'transfer' : t.amount > 0 ? 'income' : 'expense');

/**
 * The word a feed row shows where a category would go when it has none.
 * A transfer is not uncategorised but a movement between the user's own
 * accounts, and an adjustment is a correction; both deserve their own name.
 * Null for every other kind: an expense, income or refund has a merchant (or
 * a real category) that identifies it. lib/transaction-row.ts builds the title.
 */
export function rowKindWord(kind: string | null | undefined): 'transfer' | 'adjustment' | null {
  if (kind === 'transfer' || kind === 'interledger') return 'transfer';
  if (kind === 'adjustment') return 'adjustment';
  return null;
}

/** The minute part of a stored time (HH:MM(:SS)), or '' when unset. */
export function timeLabel(time?: string | null): string {
  return time ? time.slice(0, 5) : '';
}

/**
 * The heading above a day's transactions: `Sun, Jun 1`, with the year
 * (`Sun, Jun 1, 2025`) when the day is not in the current year — the mobile
 * feed has no other place to show it, while the desktop table does. `today`
 * is the user's local YYYY-MM-DD; without it the year is always shown rather
 * than guessed.
 */
export function dayHeading(date: string, today?: string | null, locale = 'en-US'): string {
  const sameYear = !!today && today.slice(0, 4) === date.slice(0, 4);
  return new Date(`${date}T00:00`).toLocaleDateString(locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

/**
 * Whether a pending row is waiting now ('due') or dated later ('upcoming').
 * The answer is the date's; the stored `pendingKind` is a cache of it that
 * nothing on the web rewrites at midnight, so a row written for the future still
 * says 'upcoming' on the day it arrives. `pendingKind` only stands in until
 * `today` (the user's local YYYY-MM-DD) is known; missing there counts as due.
 */
export function pendingKindOf(t: Tx, today?: string | null): 'due' | 'upcoming' {
  if (today) return t.date > today ? 'upcoming' : 'due';
  return t.pendingKind === 'upcoming' ? 'upcoming' : 'due';
}

/** A ledger's pending row that is due by `today`: what "Confirm due" counts and
 *  confirms. The server's `confirmAllPending` with `dueAsOf` selects the same. */
export function isDuePending(t: Tx, ledgerId: string, today: string): boolean {
  return !!t.pending && ledgerOf(t) === ledgerId && pendingKindOf(t, today) === 'due';
}

/** One section of the activity feed: pending rows grouped by kind, or a day's
 *  rows. Both carry their rows in input order. */
export type ActivitySection =
  | { kind: 'pending'; pendingKind: 'due' | 'upcoming'; items: Tx[] }
  | { kind: 'date'; date: string; items: Tx[] };

/**
 * Activity feed sections: pending rows first, one section per `pendingKindOf`
 * ('due' before 'upcoming' — a due row waits on a decision now, an upcoming one
 * is dated later), then every other row grouped by day. Order inside a section
 * follows the input, so the page sorts once (newest first) and each section
 * keeps it. A pending row with no kind (an old pack or a fixture) counts as
 * due: it is at least as likely to need attention as an upcoming one.
 */
export function activitySections(txns: Tx[], today?: string | null): ActivitySection[] {
  const pending: Record<'due' | 'upcoming', Tx[]> = { due: [], upcoming: [] };
  const days = new Map<string, Tx[]>();
  for (const t of txns) {
    if (t.pending) {
      pending[pendingKindOf(t, today)].push(t);
      continue;
    }
    const day = days.get(t.date);
    if (day) day.push(t);
    else days.set(t.date, [t]);
  }
  const out: ActivitySection[] = [];
  for (const k of ['due', 'upcoming'] as const) {
    if (pending[k].length) out.push({ kind: 'pending', pendingKind: k, items: pending[k] });
  }
  for (const [date, items] of days) out.push({ kind: 'date', date, items });
  return out;
}

/**
 * The activity feed at one page limit: every pending row (they are inherently
 * few) plus the first `limit` dated rows. Pending sections therefore never
 * split across a page boundary, and "Show more" only appends dated rows below
 * content already read. `remaining` is how many dated rows are still hidden.
 * The input is the page's filtered, newest-first list.
 */
export function activityFeed(txns: Tx[], limit: number, today?: string | null): { sections: ActivitySection[]; remaining: number } {
  const max = Math.max(0, limit);
  const pending = txns.filter((t) => t.pending);
  const dated = txns.filter((t) => !t.pending);
  return {
    sections: activitySections([...pending, ...dated.slice(0, max)], today),
    remaining: Math.max(0, dated.length - max),
  };
}

/** One month of a transaction list, with what came in and went out over it. */
export interface MonthSection {
  /** YYYY-MM. */
  month: string;
  txns: Tx[];
  /** ≥ 0 and ≤ 0, in the currency `monthFeed` was asked to total. */
  moneyIn: number;
  moneyOut: number;
}

/** What a row moved its account by, in the account's own currency. A row that
 *  hasn't been to the server yet falls back to what was typed. */
export const accountAmountOf = (t: Tx): number => t.accountAmount ?? t.nativeAmount ?? t.amount;

/** What a row counts for in the ledger, in its base currency. */
export const ledgerAmountOf = (t: Tx): number => t.amount;

/**
 * Transactions by month, the first `limit` rows of them. The input is the whole
 * list, newest first: a month's totals cover the whole month even when the page
 * ends inside it, so "Show more" never changes a figure already on screen.
 * `remaining` is how many rows are still hidden.
 *
 * `amountOf` says what is totalled, and must match what the rows print: an account
 * page totals `accountAmountOf`, in the account's currency; a list that mixes
 * accounts totals `ledgerAmountOf`, in the ledger's base currency.
 *
 * As on iOS (`MonthGrouping`) the totals split by direction and not by kind, so a
 * refund, an adjustment and an account's leg of a transfer count on the side they
 * moved the money. Pending rows have moved nothing. A list that mixes accounts
 * holds both legs of a transfer and must leave those out first, as
 * `MonthGrouping.counted` does.
 */
export function monthFeed(
  txns: Tx[],
  amountOf: (t: Tx) => number,
  limit = Infinity,
): { sections: MonthSection[]; remaining: number } {
  const months = new Map<string, MonthSection>();
  txns.forEach((t, i) => {
    const month = t.date.slice(0, 7);
    let section = months.get(month);
    if (!section) months.set(month, (section = { month, txns: [], moneyIn: 0, moneyOut: 0 }));
    if (i < limit) section.txns.push(t);
    if (t.pending) return;
    const amount = amountOf(t);
    if (amount > 0) section.moneyIn = roundSum(section.moneyIn + amount);
    else section.moneyOut = roundSum(section.moneyOut + amount);
  });
  return {
    sections: [...months.values()].filter((s) => s.txns.length > 0),
    remaining: Math.max(0, txns.length - limit),
  };
}

/** The heading above a month's transactions: `December 2026`. */
export function monthHeading(month: string, locale = 'en-US'): string {
  return new Date(`${month}-01T12:00:00Z`).toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * A feed row's date and optional time on one line: `2026/12/08` or
 * `2026/12/08 · 14:32`. The time is stored as HH:MM(:SS), so only the minute
 * part is shown. Slashes match the rest of the web feed.
 */
export function whenLabel(date: string, time?: string | null): string {
  const day = date.replace(/-/g, '/');
  const t = timeLabel(time);
  return t ? `${day} · ${t}` : day;
}

/** Kinds that count toward category spend: expenses plus refunds. A refund's
 *  amount is positive, so `-amount` nets it back against its category. */
const isSpend = (t: Tx): boolean => kindOf(t) === 'expense' || kindOf(t) === 'refund';

/** Optional id→name lookups that widen `query` matching beyond the merchant
 *  text to what the feed row actually displays (category title, tag chips).
 *  Omitted maps fall back to merchant-only matching. */
export interface SearchNames {
  categories?: Record<string, string>;
  tags?: Record<string, string>;
}

/** Case-insensitive query match over what a feed row displays: the merchant
 *  text, the category title (incl. split categories), and tag names — the
 *  name lookups come from `SearchNames`. Shared by `selectTransactions` and
 *  the activity page's inline filter so the two can't drift. */
export function txMatchesQuery(t: Tx, query: string, names?: SearchNames): boolean {
  const q = query.toLowerCase();
  const catHit = (id: string | null | undefined) =>
    !!id && (names?.categories?.[id] ?? '').toLowerCase().includes(q);
  return (
    t.merchant.toLowerCase().includes(q) ||
    catHit(t.category) ||
    (t.splits ?? []).some((s) => catHit(s.categoryId)) ||
    (t.tags ?? []).some((id) => (names?.tags?.[id] ?? '').toLowerCase().includes(q))
  );
}

/** In-memory counterpart of listTransactions(): filter + sort a Tx list. It
 *  is not a mirror — see the divergences listed on listTransactions
 *  (lib/db/queries/transactions.ts). */
export function selectTransactions(txns: Tx[], opts: ListOptions, names?: SearchNames): Tx[] {
  let out = txns.filter((t) => ledgerOf(t) === opts.ledgerId);
  if (opts.direction === 'in') out = out.filter((t) => t.amount > 0);
  if (opts.direction === 'out') out = out.filter((t) => t.amount < 0);
  if (opts.query) {
    const q = opts.query;
    out = out.filter((t) => txMatchesQuery(t, q, names));
  }
  if (opts.accountId) out = out.filter((t) => t.account === opts.accountId);
  if (opts.categoryId) out = out.filter((t) => t.category === opts.categoryId);
  if (opts.status) out = out.filter((t) => t.pending === (opts.status === 'pending'));
  // A bare 'yyyy-MM-dd' compares against the transaction's DATE, exactly as it
  // always has. A bound carrying a time compares MOMENTS instead — and stays
  // inclusive at both ends, because a filter range is what the user typed ("from
  // here to here"), not a cycle whose top belongs to the next window.
  if (opts.from) {
    out = opts.from.length > 10
      ? out.filter((t) => momentOf(t) >= opts.from!)
      : out.filter((t) => t.date >= opts.from!);
  }
  if (opts.to) {
    out = opts.to.length > 10
      ? out.filter((t) => momentOf(t) <= opts.to!)
      : out.filter((t) => t.date <= opts.to!);
  }
  if (opts.minAmount != null) out = out.filter((t) => Math.abs(t.amount) >= opts.minAmount!);
  if (opts.maxAmount != null) out = out.filter((t) => Math.abs(t.amount) <= opts.maxAmount!);
  out = [...out].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    const at = a.time ?? '';
    const bt = b.time ?? '';
    return at < bt ? 1 : at > bt ? -1 : 0;
  });
  if (opts.limit != null) {
    const off = opts.offset ?? 0;
    out = out.slice(off, off + opts.limit);
  }
  return out;
}

/** Confirmed expense total per category (positive magnitude). Pass `month`
 *  (YYYY-MM) to scope to a single month; omit for all-time. When a transaction
 *  has splits, each split's category + amountBase contributes instead of the
 *  parent's category/amount (mirrors the server's LEFT JOIN + COALESCE). */
export function categorySpend(txns: Tx[], ledgerId: string, month?: string): Record<string, number> {
  const m: Record<string, number> = {};
  for (const t of txns) {
    if (ledgerOf(t) !== ledgerId) continue;
    if (month && t.date.slice(0, 7) !== month) continue;
    if (t.pending || !isSpend(t)) continue;
    if (t.splits && t.splits.length) {
      for (const s of t.splits) {
        if (!s.categoryId) continue;
        m[s.categoryId] = (m[s.categoryId] ?? 0) + -s.amountBase;
      }
    } else if (t.category) {
      m[t.category] = (m[t.category] ?? 0) + -t.amount;
    }
  }
  return m;
}

/** The latest transaction month (YYYY-MM) for a ledger; '' when it has none. */
export function currentMonth(txns: Tx[], ledgerId?: string): string {
  let max = '';
  for (const t of txns) {
    if (ledgerId && ledgerOf(t) !== ledgerId) continue;
    if (t.date > max) max = t.date;
  }
  return max.slice(0, 7);
}

/** The calendar month before `month` (YYYY-MM). */
export function prevMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** YYYY-MM keys for the N months ending at (and including) `endMonth`, oldest first:
 *  the months of `monthlySpending`, `monthlyCashflow` and `netWorthByMonth`. */
export function monthsBack(endMonth: string, n: number): string[] {
  if (!endMonth) return [];
  const [y, m] = endMonth.split('-').map(Number);
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(y, m - 1 - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

/** Monthly expense totals (positive magnitude), oldest first. Mirrors MOCK.monthly. */
export function monthlySpending(txns: Tx[], ledgerId: string, endMonth: string, n: number): { m: string; v: number }[] {
  const months = monthsBack(endMonth, n);
  const by = new Map<string, number>(months.map((mo) => [mo, 0]));
  for (const t of txns) {
    if (ledgerOf(t) !== ledgerId) continue;
    if (t.pending || !isSpend(t)) continue;
    const mo = t.date.slice(0, 7);
    if (!by.has(mo)) continue;
    by.set(mo, (by.get(mo) ?? 0) + -t.amount);
  }
  return months.map((mo) => ({ m: MONTH_LABELS[Number(mo.slice(5)) - 1], v: roundSum(by.get(mo) ?? 0) }));
}

/** Stands in for a category's id where spending has none. */
export const UNCATEGORIZED = '__uncategorized__';

export interface CategoryShare {
  /** null: money spent with no category (its category was deleted). */
  categoryId: string | null;
  /** Below zero when more came back in refunds than was spent. */
  spent: number;
  /** Its part (0–1) of everything spent; null for a row below zero. */
  share: number | null;
}

/**
 * A month's spending by category, largest first, for every place that lists it:
 * Insights' card, its Breakdown and its highlights. The rows always add up to
 * `total`, which is that month's `monthlySpending`: money without a category is a row
 * of its own, and so is a category that got more back than it spent (last).
 */
export function spendingByCategory(txns: Tx[], ledgerId: string, month: string): { total: number; rows: CategoryShare[] } {
  if (!month) return { total: 0, rows: [] };
  const total = monthlySpending(txns, ledgerId, month, 1)[0].v;
  const rows: { categoryId: string | null; spent: number }[] = Object.entries(categorySpend(txns, ledgerId, month))
    .map(([categoryId, spent]) => ({ categoryId, spent: roundSum(spent) }));
  rows.push({ categoryId: null, spent: roundSum(total - rows.reduce((s, r) => s + r.spent, 0)) });
  const spentOnly = rows.reduce((s, r) => s + Math.max(0, r.spent), 0);
  return {
    total,
    rows: rows
      .filter((r) => r.spent !== 0)
      .sort((a, b) => b.spent - a.spent || (a.categoryId ?? '').localeCompare(b.categoryId ?? ''))
      .map((r) => ({ ...r, share: r.spent > 0 ? r.spent / spentOnly : null })),
  };
}

/** What part of a month's income was kept: (income − spent) ÷ income. Below zero when
 *  more was spent than earned; null in a month with no income. */
export function savingsRate(txns: Tx[], ledgerId: string, month: string): { income: number; spent: number; rate: number | null } {
  if (!month) return { income: 0, spent: 0, rate: null };
  const { inc: income, exp: spent } = monthlyCashflow(txns, ledgerId, month, 1)[0];
  return { income, spent, rate: income > 0 ? (income - spent) / income : null };
}

/** Daily expense totals (positive) for the N days ending at `endDate`, oldest first. */
export function dailySpending(txns: Tx[], ledgerId: string, endDate: string, n: number): { date: string; value: number }[] {
  if (!endDate) return [];
  const out: { date: string; value: number }[] = [];
  const by = new Map<string, number>();
  // Parse as UTC (`Z`) and use UTC accessors so server (UTC) and client
  // (any local zone) agree on the bucket boundaries — without this, an
  // 84-day window rolls one day earlier on a UTC-8 client, and the
  // CalendarHeatmap's per-cell <title> dates differ between server and
  // client, tripping a React hydration mismatch.
  const end = new Date(`${endDate}T00:00:00Z`);
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(end);
    d.setUTCDate(end.getUTCDate() - i);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    by.set(key, 0);
    out.push({ date: key, value: 0 });
  }
  for (const t of txns) {
    if (ledgerOf(t) !== ledgerId) continue;
    if (t.pending || !isSpend(t)) continue;
    if (!by.has(t.date)) continue;
    by.set(t.date, (by.get(t.date) ?? 0) + -t.amount);
  }
  for (const row of out) row.value = roundSum(by.get(row.date) ?? 0);
  return out;
}

/** Re-express an amount in `currency` into the ledger base currency. Net-worth
 *  selectors take one so mixed-currency account balances sum in a single currency;
 *  callers build it from the live rate map (`useMoney().toBase`). */
export type ToBase = (amount: number, currency: string) => number;
const identityBase: ToBase = (amount) => amount;

/** Accounts + exchange rates needed to value a scheduled template's amount
 *  (its account's currency) in the ledger's base currency. Without `accounts`
 *  each template amount is taken to be already in the base currency. */
export interface ScheduledFxOptions {
  accounts?: AccountRow[];
  /** Latest exchange rates, normally the projected `exchange_rates` table. */
  rates?: ExchangeRate[];
}

/** A scheduled item left out of a base-currency total because its account's
 *  currency has no rate to the ledger base. */
export interface ScheduledFxSkip {
  id: string;
  name: string;
  currency: string;
}

interface ScheduledCurrencyLookup {
  currencyOfAccount: (accountId: string) => string;
  currencyOf: (t: ScheduledTemplate) => string;
  /** Convert to ledger base at `date` (an occurrence date); null only when neither
   *  stored nor static rates can convert. Rounded to the base currency's minor units
   *  like a posting. */
  toBase: (amount: number, from: string, date: string) => number | null;
}

/** How a scheduled amount is valued in the ledger's base: the forecast's rules, and
 *  the calendar's (lib/scheduled.ts). */
export function scheduledCurrencyLookup(base: string, fx?: ScheduledFxOptions): ScheduledCurrencyLookup {
  if (!fx?.accounts) return { currencyOfAccount: () => base, currencyOf: () => base, toBase: (amount) => amount };
  const currencyById = new Map(fx.accounts.map((a) => [a.id, a.currency]));
  const rates = fx.rates ?? [];
  const currencyOfAccount = (accountId: string) => currencyById.get(accountId) ?? base;
  return {
    currencyOfAccount,
    // A transfer template's amount is in its FROM account's currency (the
    // posting passes it as fromAmount); other templates use their account.
    currencyOf: (t) => currencyOfAccount(t.type === 'transfer' ? (t.fromAccountId ?? t.accountId) : t.accountId),
    toBase: (amount, from, date) => {
      if (from === base) return amount;
      const converted = convertAtDate(amount, from, base, rates, date);
      return converted == null ? null : roundToMinorUnits(converted, base);
    },
  };
}

function netWorthAccountFilter(ledgerId: string) {
  return (a: AccountRow) =>
    a.ledgerId === ledgerId && (a.includeInNetWorth ?? 1) !== 0 && (a.isActive ?? true);
}

/** Confirmed transactions on the accounts that count toward net worth. The
 *  walk-back must see the same accounts as the total, or an excluded account's
 *  activity (a credit card by default) shifts the history. */
function netWorthTransactions(txns: Tx[], accounts: AccountRow[], ledgerId: string): Tx[] {
  const included = new Set(accounts.filter(netWorthAccountFilter(ledgerId)).map((a) => a.id));
  return txns.filter((t) => ledgerOf(t) === ledgerId && !t.pending && included.has(t.account));
}

/**
 * Net worth at the end of each of the last N months, oldest first. Computes the
 * opening total (current_total − Σ all txns) and accumulates forward, snapshotting
 * after every month. Uses string-prefix month comparison so it matches the
 * lexicographic YYYY-MM-DD date format used everywhere else.
 *
 * `toBase` re-expresses each account's native balance in the ledger base (default
 * identity — a no-op when every account is already in the ledger base). Each
 * point is rounded to `currency`'s minor units (the ledger's base currency; USD
 * by default, which is `r2` to the bit).
 */
export function netWorthByMonth(
  txns: Tx[],
  accounts: AccountRow[],
  ledgerId: string,
  endMonth: string,
  n: number,
  toBase: ToBase = identityBase,
  currency = 'USD',
): { m: string; v: number }[] {
  if (!endMonth) return [];
  const months = monthsBack(endMonth, n);
  // F4 + isActive fix: honour both filters to match `accounts/queries/accounts.ts::netWorth`
  // (which filters is_active=1 AND include_in_net_worth=1) and the headline Net-worth
  // card on /accounts. Falsy = include (default), 0 = exclude.
  const total = accounts
    .filter(netWorthAccountFilter(ledgerId))
    .reduce((s, a) => s + toBase(a.balance, a.currency), 0);
  // Walk the same included accounts only, and skip pending (unconfirmed) txns:
  // their balances are not in the total either.
  const ledgerTxns = netWorthTransactions(txns, accounts, ledgerId);
  const sorted = [...ledgerTxns].sort(byDateAsc);
  const opening = total - sorted.reduce((s, t) => s + t.amount, 0);
  let bal = opening;
  let i = 0;
  return months.map((mo) => {
    while (i < sorted.length && sorted[i].date.slice(0, 7) <= mo) {
      bal += sorted[i].amount;
      i++;
    }
    return { m: MONTH_LABELS[Number(mo.slice(5)) - 1], v: roundToMinorUnits(bal, currency) };
  });
}

/** Net-worth-movement decomposition over a trailing window of months. Each
 *  bucket is in the ledger's base currency (via `toBase`).
 *
 *  - income:     sum of confirmed kind='income' account-leg amounts (positive)
 *  - expense:    Σ|amount| for kind='expense' minus Σamount for kind='refund'.
 *                Refunds NET against the period (refund amounts are already
 *                positive on the account leg, so taking |amount| would
 *                double-count).
 *  - adjustment: sum of confirmed kind='adjustment' account-leg amounts (signed)
 *  - interledger: sum of confirmed kind='interledger' amounts (signed): money
 *                moved to (−) or from (+) another ledger (#904).
 *  - transfer:   single-sided transfer legs — a transfer whose other account is
 *                excluded from net worth (absent when zero). The series walks
 *                only included accounts, so such a leg moves the headline net
 *                worth and belongs here, not in FX.
 *  - fx:         the residual — `net - (income - expense + adjustment +
 *                interledger + transfer)`. Same-currency transfer pairs cancel;
 *                a cross-currency transfer's account legs leave the FX residue
 *                (sys:fx-gain equity category) here.
 *  - net:        the month's end-to-start netWorthSeries delta (i.e. what the
 *                headline trend chart shows).
 *
 *  A transfer between two included accounts cancels to zero (or leaves its
 *  cross-currency residue in `fx`). A transfer to or from an excluded account
 *  has only one included leg, which lands in `transfer`. */
export function netWorthExplained(
  txns: Tx[],
  accounts: AccountRow[],
  ledgerId: string,
  endMonth: string,
  n: number,
  toBase: ToBase = identityBase,
  currency = 'USD',
): { m: string; income: number; expense: number; adjustment: number; interledger: number; transfer?: number; fx: number; net: number }[] {
  if (!endMonth) return [];
  const months = monthsBack(endMonth, n);
  const series = netWorthByMonth(txns, accounts, ledgerId, endMonth, n + 1, toBase, currency);
  // netWorthByMonth returns one point per month INCLUDING the end month; we
  // asked for n+1 so we can compute n monthly deltas. The `m` field of each
  // row is a month label (e.g. "Jun") not a YYYY-MM key, so we re-derive the
  // extended window here and index by position.
  const extendedMonths = monthsBack(endMonth, n + 1);
  const deltas = new Map<string, number>();
  for (let i = 1; i < series.length && i < extendedMonths.length; i++) {
    deltas.set(extendedMonths[i], series[i].v - series[i - 1].v);
  }
  const ledgerTxns = netWorthTransactions(txns, accounts, ledgerId);
  const transferKey = (t: Tx) => t.entryId ?? t.transferGroupId ?? t.id;
  const totalTransferLegs = new Map<string, number>();
  for (const t of txns) {
    if (ledgerOf(t) !== ledgerId || t.pending || t.kind !== 'transfer') continue;
    const key = transferKey(t);
    totalTransferLegs.set(key, (totalTransferLegs.get(key) ?? 0) + 1);
  }
  const includedTransferLegs = new Map<string, number>();
  for (const t of ledgerTxns) {
    if (t.kind !== 'transfer') continue;
    const key = transferKey(t);
    includedTransferLegs.set(key, (includedTransferLegs.get(key) ?? 0) + 1);
  }
  return months.map((m) => {
    const inMonth = ledgerTxns.filter((t) => t.date.startsWith(m));
    let income = 0;
    let expensePositive = 0;
    let refundPositive = 0;
    let adjustment = 0;
    let interledger = 0;
    let transfer = 0;
    for (const t of inMonth) {
      if (t.kind === 'income') income += t.amount;
      else if (t.kind === 'expense') expensePositive += Math.abs(t.amount);
      else if (t.kind === 'refund') refundPositive += t.amount; // refund.amount is positive on the account leg
      else if (t.kind === 'adjustment') adjustment += t.amount;
      else if (t.kind === 'interledger') interledger += t.amount;
      else if (t.kind === 'transfer') {
        const key = transferKey(t);
        // Only a transfer whose counter-leg is on an excluded account is
        // single-sided; a full pair cancels or leaves FX residue below. The
        // entry's declared leg count catches a single-side row handed over
        // without its sibling.
        const totalLegs = Math.max(totalTransferLegs.get(key) ?? 1, t.accountLegCount ?? 1);
        if ((includedTransferLegs.get(key) ?? 1) < totalLegs) transfer += t.amount;
      }
    }
    const expense = expensePositive - refundPositive; // refunds net against expense
    const net = deltas.get(m) ?? 0;
    const transferRounded = roundSum(transfer);
    const fx = roundToMinorUnits(net - income + expense - adjustment - interledger - transferRounded, currency);
    return {
      m, income: roundSum(income), expense: roundSum(expense), adjustment: roundSum(adjustment),
      interledger: roundSum(interledger),
      ...(transferRounded !== 0 ? { transfer: transferRounded } : {}),
      fx, net: roundToMinorUnits(net, currency),
    };
  });
}

export interface MonthForecast {
  /** Confirmed expenses month-to-date (positive magnitude). */
  mtdSpent: number;
  /** Run-rate projection for remaining unscheduled days (mtdSpent/daysElapsed × daysRemaining). */
  unscheduledRest: number;
  /** Scheduled expense/reminder templates due later this month (matched by `dayOfMonth`). */
  scheduledRest: number;
  /** Total: mtdSpent + unscheduledRest + scheduledRest. */
  projected: number;
  daysElapsed: number;
  daysRemaining: number;
  daysInMonth: number;
  /** Average daily spend MTD; 0 when no days elapsed. */
  dailyRunRate: number;
  /** Scheduled bills left out of `scheduledRest` because their account's
   *  currency has no exchange rate to the ledger base. Absent when none. */
  skippedScheduled?: ScheduledFxSkip[];
}

/**
 * Forecast the current month's total spending by combining month-to-date
 * confirmed expenses, a daily run-rate projection for the rest of the month,
 * and known upcoming costs (scheduled templates including reminders).
 *
 * `today` is YYYY-MM-DD; if it falls outside `month`, the forecast collapses
 * to whatever's already known (no projection, no upcoming).
 *
 * `currency` is the ledger's base currency: each money figure is rounded to its
 * minor units (USD by default, which is `r2` to the bit). `fx` resolves each
 * bill's account currency to base at its occurrence date from the projected
 * rates (with the static fallback the write path uses); bills that still
 * cannot be valued are skipped and listed in `skippedScheduled`.
 */
export function monthForecast(
  txns: Tx[],
  scheduled: ScheduledTemplate[],
  ledgerId: string,
  month: string,
  today: string,
  currency = 'USD',
  fx?: ScheduledFxOptions,
): MonthForecast | null {
  if (!month) return null;
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const inMonth = today.slice(0, 7) === month;
  const dayOfMonth = inMonth ? Math.min(Number(today.slice(8, 10)), daysInMonth) : daysInMonth;
  const daysElapsed = dayOfMonth;
  const daysRemaining = Math.max(0, daysInMonth - dayOfMonth);

  let mtdSpent = 0;
  for (const t of txns) {
    if (ledgerOf(t) !== ledgerId) continue;
    if (t.pending || !isSpend(t)) continue;
    if (t.date.slice(0, 7) !== month) continue;
    if (inMonth && t.date > today) continue;
    mtdSpent += -t.amount;
  }

  // The scheduled bills still to come this month. Every frequency, through the
  // recurrence: a day-31 bill falls on the 30th, and none after the end date. One
  // already posted is not owed again — confirmed, it is in `mtdSpent`; pending,
  // it is counted as a row below. A template only counts in its own ledger, and
  // its amount is valued in its account's currency then converted to the ledger
  // base (`fx`); with no rate it is left out and reported in `skippedScheduled`
  // rather than added at a wrong figure. Mirrors FinchCore's `monthForecast`.
  // This used to count monthly templates by day of month only: a bill paid
  // early counted twice, one waiting in To confirm not at all, and a day-31 bill
  // dropped out of 30-day months.
  let scheduledRest = 0;
  const skippedScheduled: ScheduledFxSkip[] = [];
  if (inMonth) {
    const lookup = scheduledCurrencyLookup(currency, fx);
    const posted = scheduledPostedMap(txns);
    const monthEnd = `${month}-${String(daysInMonth).padStart(2, '0')}`;
    for (const rt of scheduled) {
      if (templateLedgerOf(rt) !== ledgerId) continue;
      if (rt.type !== 'expense' || rt.amount == null) continue;
      const left = occurrencesUpTo(rt, monthEnd)
        .filter((d) => d > today && d.startsWith(month) && !posted.has(`${rt.id}|${d}`));
      const booked = [...posted.keys()].filter((k) => k.startsWith(`${rt.id}|`)).length;
      let cap = left.length;
      for (const limit of [rt.installmentTotal, rt.maxExecutions]) {
        if (limit != null) cap = Math.min(cap, Math.max(0, limit - booked));
      }
      if (cap <= 0) continue;
      const accountCurrency = lookup.currencyOf(rt);
      let converted = 0;
      let missingRate = false;
      for (const date of left.slice(0, cap)) {
        const amountBase = lookup.toBase(Math.abs(rt.amount), accountCurrency, date);
        if (amountBase == null) {
          missingRate = true;
          break;
        }
        converted += amountBase;
      }
      if (missingRate) {
        skippedScheduled.push({ id: rt.id, name: rt.name, currency: accountCurrency });
        continue;
      }
      scheduledRest += converted;
    }
    for (const t of txns) {
      if (!t.pending || !t.sourceTemplateId) continue;
      if (ledgerOf(t) !== ledgerId || !isSpend(t) || !t.date.startsWith(month)) continue;
      scheduledRest += -t.amount;
    }
  }

  const dailyRunRate = daysElapsed > 0 ? mtdSpent / daysElapsed : 0;
  const unscheduledRest = inMonth ? roundToMinorUnits(dailyRunRate * daysRemaining, currency) : 0;
  const projected = roundToMinorUnits(mtdSpent + unscheduledRest + scheduledRest, currency);

  return {
    mtdSpent: roundSum(mtdSpent),
    unscheduledRest,
    scheduledRest: roundToMinorUnits(scheduledRest, currency),
    projected,
    daysElapsed,
    daysRemaining,
    daysInMonth,
    dailyRunRate: roundToMinorUnits(dailyRunRate, currency),
    ...(skippedScheduled.length ? { skippedScheduled } : {}),
  };
}

export interface IncomeFlow {
  /** Total confirmed income for the month (positive). */
  income: number;
  /** Top expense categories by spend (sorted desc); the rest together as
   *  `__other__`, and money without a category as `UNCATEGORIZED`. */
  categories: { id: string; name: string; spent: number; color: string }[];
  /** Categories that got more back than they spent (positive): money in, like the
   *  income, so what came in is what was spent and saved. Absent when none. */
  refunded?: { id: string; name: string; back: number; color: string }[];
  /** income − the month's spending, floor 0: what `savingsRate` calls saved. */
  saved: number;
}

const FALLBACK_CAT_COLOR = '#9ca3af';

/**
 * Aggregate income vs. confirmed expense categories for the month, ready for
 * a Sankey "income → categories" chart. Caller passes the category lookup
 * (id → { name, color }) so the result is render-ready.
 */
export function incomeCategoryFlow(
  txns: Tx[],
  categories: { id: string; name: string; color?: string | null }[],
  ledgerId: string,
  month: string,
  topN = 6,
): IncomeFlow {
  let income = 0;
  for (const t of txns) {
    if (ledgerOf(t) !== ledgerId) continue;
    if (t.pending || kindOf(t) !== 'income') continue;
    if (month && t.date.slice(0, 7) !== month) continue;
    income += t.amount;
  }
  const { total, rows } = spendingByCategory(txns, ledgerId, month);
  const lookup = new Map(categories.map((c) => [c.id, { name: c.name, color: c.color ?? FALLBACK_CAT_COLOR }]));
  const named = rows.map(({ categoryId, spent }) => {
    const id = categoryId ?? UNCATEGORIZED;
    return { id, name: lookup.get(id)?.name ?? id, color: lookup.get(id)?.color ?? FALLBACK_CAT_COLOR, spent };
  });
  const ranked = named.filter((r) => r.spent > 0);
  const refunded = named.filter((r) => r.spent < 0).map(({ spent, ...r }) => ({ ...r, back: -spent }));
  const top = ranked.slice(0, topN);
  const restSpent = ranked.slice(topN).reduce((s, c) => s + c.spent, 0);
  if (restSpent > 0) top.push({ id: '__other__', name: 'Other', color: FALLBACK_CAT_COLOR, spent: restSpent });
  const saved = Math.max(0, roundSum(income - total));
  return { income: roundSum(income), categories: top.map((c) => ({ ...c, spent: roundSum(c.spent) })), ...(refunded.length ? { refunded } : {}), saved };
}

/** Income / expense totals per month (both positive). Mirrors MOCK.cashflow. */
export function monthlyCashflow(txns: Tx[], ledgerId: string, endMonth: string, n: number): { m: string; inc: number; exp: number }[] {
  const months = monthsBack(endMonth, n);
  const inc = new Map<string, number>(months.map((mo) => [mo, 0]));
  const exp = new Map<string, number>(months.map((mo) => [mo, 0]));
  for (const t of txns) {
    if (ledgerOf(t) !== ledgerId) continue;
    const k = kindOf(t);
    // A transfer between ledgers moves money to another set of books: neither
    // income nor expense (#904), like a transfer within this one.
    if (t.pending || k === 'transfer' || k === 'adjustment' || k === 'interledger') continue;
    const mo = t.date.slice(0, 7);
    if (!inc.has(mo)) continue;
    // Income by kind; everything else here (expense + refund) nets into expense
    // — a refund's positive amount reduces the month's expense, not income.
    if (k === 'income') inc.set(mo, (inc.get(mo) ?? 0) + t.amount);
    else exp.set(mo, (exp.get(mo) ?? 0) + -t.amount);
  }
  return months.map((mo) => ({ m: MONTH_LABELS[Number(mo.slice(5)) - 1], inc: roundSum(inc.get(mo) ?? 0), exp: roundSum(exp.get(mo) ?? 0) }));
}

/**
 * Top categories by absolute month-over-month spend delta. `a` = previous month,
 * `b` = current month, `d` = percent change (mirrors the old APR_VS_MAY shape).
 * Spending without a category is one of them, under the id `UNCATEGORIZED`.
 */
export function topCategoryDeltas(
  txns: Tx[],
  ledgerId: string,
  curMonth: string,
  categories: { id: string; name: string }[],
  count = 5,
): { name: string; a: number; b: number; d: number }[] {
  if (!curMonth) return [];
  const prev = prevMonth(curMonth);
  const spentIn = (month: string) => {
    const none = spendingByCategory(txns, ledgerId, month).rows.find((r) => r.categoryId === null);
    return { ...categorySpend(txns, ledgerId, month), ...(none && { [UNCATEGORIZED]: none.spent }) };
  };
  const cur: Record<string, number> = spentIn(curMonth);
  const prv: Record<string, number> = spentIn(prev);
  const nameById = new Map(categories.map((c) => [c.id, c.name]));
  const seen = new Set<string>([...Object.keys(cur), ...Object.keys(prv)]);
  return [...seen]
    .map((id) => {
      const a = roundSum(prv[id] ?? 0);
      const b = roundSum(cur[id] ?? 0);
      const d = a > 0 ? Math.round(((b - a) / a) * 100) : b > 0 ? 100 : 0;
      return { name: nameById.get(id) ?? id, a, b, d };
    })
    .filter((r) => r.a > 0 || r.b > 0)
    .sort((x, y) => Math.abs(y.b - y.a) - Math.abs(x.b - x.a))
    .slice(0, count);
}

/** Balance of one account from the projected account rows. */
export function accountBalance(accounts: AccountRow[], accountId: string): number {
  return accounts.find((a) => a.id === accountId)?.balance ?? 0;
}

/** A trimmed Tx shape for the Add screen's "Recent" chips — just enough to
 *  pre-fill the form on tap. */
export interface RecentExpense {
  merchant: string;
  /** Native amount (account currency), positive magnitude for the chip
   *  display; the caller re-signs as expense on submit. */
  amount: number;
  /** Account currency at the time the row was written. */
  currency: string;
  accountId: string;
  categoryId: string | null;
}

/**
 * Recent confirmed expenses for the active ledger, **deduplicated** by
 * (merchant + amount + account + category). Useful as a one-tap "redo" for
 * habitual purchases — the daily coffee, the lunch place, the parking
 * meter. Pending rows, refunds, transfers, adjustments, and income are all
 * excluded because they don't make sense as "expense to repeat".
 *
 * The dedupe key uses native amount + currency so two identical purchases
 * collapse into one chip; sort is by most-recent-first so a chip's "freshness"
 * matches the user's intuition. `limit` caps the result.
 */
export function recentExpenses(txns: Tx[], ledgerId: string, limit = 5): RecentExpense[] {
  const seen = new Set<string>();
  const out: { date: string; time: string; row: RecentExpense }[] = [];
  for (const t of txns) {
    if (ledgerOf(t) !== ledgerId) continue;
    if (t.pending) continue;
    if (kindOf(t) !== 'expense') continue;
    // A split purchase is EXCLUDED, not collapsed: this feeds the Watch quick-add
    // templates, which can only write a single-card transaction, so a two-card
    // purchase cannot be repeated in one tap. Offering both legs ate two of three
    // slots; offering the total would silently book it all to one card.
    // A grid purchase (#904) is one entry per card, so each row has ONE
    // account leg: its `groupId` is what says it spans several cards.
    if ((t.accountLegCount ?? 1) > 1 || t.groupId != null) continue;
    const native = t.nativeAmount ?? t.amount;
    if (native >= 0) continue; // sanity: an expense must be negative
    const currency = t.currency ?? 'USD';
    const amountMag = Math.abs(native);
    const key = `${t.merchant}|${amountMag.toFixed(minorUnits(currency))}|${t.account}|${t.category ?? ''}|${currency}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      date: t.date,
      time: t.time ?? '',
      row: {
        merchant: t.merchant,
        amount: amountMag,
        currency,
        accountId: t.account,
        categoryId: t.category,
      },
    });
  }
  // Most-recent first; the iteration above respects DB insert order, but the
  // store can be in any order after edits, so sort defensively.
  out.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return a.time < b.time ? 1 : a.time > b.time ? -1 : 0;
  });
  return out.slice(0, limit).map((r) => r.row);
}

/** A confirmed transaction that looks like a likely duplicate of a draft. */
export interface DuplicateMatch {
  id: string;
  merchant: string;
  date: string;
}

/** Days on either side of the draft date that still count as "around the same
 *  time" for the soft duplicate check. */
const DUPLICATE_WINDOW_DAYS = 3;

/**
 * Soft duplicate detector for the Add form (#6). Returns an existing transaction
 * that closely matches the draft — same account, same merchant (case-insensitive),
 * same amount magnitude, within ±DUPLICATE_WINDOW_DAYS of the draft date — or
 * null when nothing's close. This is a *nudge*, never a block: it deliberately
 * ignores time-of-day and category so a near-miss the hard UNIQUE index (#5)
 * would allow still gets flagged here. Pending and non-expense/income rows are
 * skipped, as is the draft's own id (for the edit case).
 */
export function findDuplicate(
  txns: Tx[],
  ledgerId: string,
  draft: { merchant: string; amount: number; accountId: string; date: string; excludeId?: string },
): DuplicateMatch | null {
  const merchant = draft.merchant.trim().toLowerCase();
  if (!merchant) return null;
  const mag = Math.abs(draft.amount);
  if (!(mag > 0)) return null;
  const day = draft.date.slice(0, 10);

  // Compare against the PURCHASE, not one of its payments. A purchase paid from
  // several accounts has no single account and no single amount, so matching
  // row-by-row never fired for one: re-adding a 100 shop that already existed as
  // 60 + 40 found neither a 100 row nor a card that "the" purchase was on.
  //
  // byPurchase is not enough here, because it keeps only the FIRST leg's account
  // while the draft may name any of the paying cards — so group locally, keeping
  // the set of accounts alongside the total.
  const order: string[] = [];
  const totals = new Map<string, number>();
  const accounts = new Map<string, Set<string>>();
  const first = new Map<string, Tx>();
  // excludeId arrives as a POSTING id: resolve it to the purchase it belongs to,
  // or editing one leg of a split makes the sheet warn about itself.
  const excludedKey = draft.excludeId
    ? purchaseKey(txns.find((t) => t.id === draft.excludeId) ?? ({ id: draft.excludeId } as Tx))
    : undefined;

  for (const t of txns) {
    if (ledgerOf(t) !== ledgerId) continue;
    if (t.pending) continue;
    const k = kindOf(t);
    if (k !== 'expense' && k !== 'income') continue;
    if (t.merchant.trim().toLowerCase() !== merchant) continue;
    const key = purchaseKey(t);
    if (key === excludedKey) continue;
    if (!totals.has(key)) { order.push(key); first.set(key, t); }
    // Native amounts across legs in different currencies are not a quantity in
    // any currency, so fall back to base when they disagree — byPurchase's rule.
    const sameCcy = first.get(key)!.currency === t.currency;
    totals.set(key, (totals.get(key) ?? 0) + (sameCcy ? (t.nativeAmount ?? t.amount) : t.amount));
    if (!accounts.has(key)) accounts.set(key, new Set());
    accounts.get(key)!.add(t.account);
  }

  for (const key of order) {
    const t = first.get(key);
    if (!t) continue;
    // Any paying card counts: the draft names the card being added to, which may
    // be either side of an existing split.
    if (!accounts.get(key)?.has(draft.accountId)) continue;
    if (Math.abs(Math.abs(totals.get(key) ?? 0) - mag) > 0.005) continue;
    if (Math.abs(dayDiff(t.date.slice(0, 10), day)) > DUPLICATE_WINDOW_DAYS) continue;
    return { id: t.id, merchant: t.merchant, date: t.date };
  }
  return null;
}

/** Whole-day difference a−b between two YYYY-MM-DD dates (UTC). */
function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
}

// ---------------------------------------------------------------------------
// Weekly digest — Sunday-night recap of the most recently completed Mon-Sun
// window. Surfaces totals, top categories, biggest single expense, and how it
// compares to the prior week + a trailing 12-week average. Pure aggregation,
// one pass over the projected transactions.
// ---------------------------------------------------------------------------

/** Add `n` days (can be negative) to a YYYY-MM-DD date, UTC. */
function addDaysIso(iso: string, n: number): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + n);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/** YYYY-MM-DD for the Monday of the ISO week containing `date` (UTC). */
function isoWeekMonday(date: string): string {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  // JS getUTCDay: Sun=0..Sat=6. Shift so Mon=0..Sun=6 via (day+6)%7.
  const shift = (dt.getUTCDay() + 6) % 7;
  dt.setUTCDate(dt.getUTCDate() - shift);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export interface WeeklyDigest {
  /** Mon-Sun window the digest reports on (YYYY-MM-DD inclusive). */
  weekStart: string;
  weekEnd: string;
  /** Total confirmed expense magnitude in ledger base, this window. */
  spent: number;
  /** Total confirmed income in ledger base, this window. */
  income: number;
  /** income - spent (positive = saved, negative = burned cash). */
  net: number;
  /** Previous Mon-Sun window's spend; null when there's no prior confirmed data. */
  prevSpent: number | null;
  /** % change vs prevSpent (e.g. 0.18 = +18%); null when prevSpent is null/0. */
  vsPrevPct: number | null;
  /** Average weekly spend over the 4-12 weeks PRIOR to this one. */
  avgSpent: number;
  /** Weeks of history used to compute avgSpent (0..12). */
  avgWeeks: number;
  /** % change vs avgSpent; null when avg is 0 or we have < 4 weeks of history. */
  vsAvgPct: number | null;
  /** Top spending categories this week, descending. Capped at 5. */
  topCategories: { categoryId: string; amount: number }[];
  /** Largest single expense in the week (positive magnitude). Refunds excluded. */
  biggestExpense: { txId: string; merchant: string; amount: number; date: string } | null;
  /** Confirmed expense transaction count in the window. */
  txCount: number;
}

/**
 * Recap of the most recently completed Mon-Sun week before `anchor` (typically
 * today). Splits respect the same category attribution as `categorySpend`.
 *
 * Returns null when the ledger has no confirmed history at all — nothing to
 * recap. The vs-prev / vs-avg deltas are independently null when their
 * windows are empty or undersized (vs-avg requires ≥ 4 weeks of history to
 * avoid the "vs typical $50" exaggeration on a fresh ledger).
 */
export function weeklyDigest(txns: Tx[], ledgerId: string, anchor: string): WeeklyDigest | null {
  if (!anchor) return null;
  const thisMon = isoWeekMonday(anchor);
  const weekStart = addDaysIso(thisMon, -7);
  const weekEnd = addDaysIso(thisMon, -1);
  const prevStart = addDaysIso(weekStart, -7);
  const prevEnd = addDaysIso(weekStart, -1);
  const avgStart = addDaysIso(weekStart, -7 * 12);
  const avgEnd = addDaysIso(weekStart, -1);

  let spent = 0;
  let income = 0;
  let prevSpent = 0;
  let avgSum = 0;
  let txCount = 0;
  let prevHasAny = false;
  let everHadConfirmed = false;
  const byCat: Record<string, number> = {};
  const weeksWithData = new Set<string>();
  let biggest: { txId: string; merchant: string; amount: number; date: string } | null = null;

  // One row per PURCHASE. Fixes `txCount` and `biggest` together: a purchase
  // paid on two cards was counted twice and each leg ranked on its own, so a
  // $200 purchase could lose "biggest" to a $150 one. Sums are unaffected — the
  // legs add back to the total.
  for (const t of byPurchase(txns)) {
    if (ledgerOf(t) !== ledgerId) continue;
    if (t.pending) continue;
    everHadConfirmed = true;
    const k = kindOf(t);
    const d = t.date;
    const inWeek = d >= weekStart && d <= weekEnd;
    const inPrev = d >= prevStart && d <= prevEnd;
    const inAvg = d >= avgStart && d <= avgEnd;
    if (inPrev) prevHasAny = true;

    if (isSpend(t)) {
      const mag = -t.amount;
      if (inWeek) {
        spent += mag;
        txCount++;
        if (t.splits && t.splits.length) {
          for (const s of t.splits) {
            if (!s.categoryId) continue;
            byCat[s.categoryId] = (byCat[s.categoryId] ?? 0) + -s.amountBase;
          }
        } else if (t.category) {
          byCat[t.category] = (byCat[t.category] ?? 0) + mag;
        }
        // Refunds offset category totals but don't make sense as a "biggest hit" headline.
        if (k === 'expense' && (!biggest || mag > biggest.amount)) {
          biggest = { txId: t.id, merchant: t.merchant, amount: mag, date: d };
        }
      }
      if (inPrev) prevSpent += mag;
      if (inAvg) {
        avgSum += mag;
        weeksWithData.add(isoWeekMonday(d));
      }
    } else if (k === 'income' && inWeek) {
      income += t.amount;
    }
  }

  if (!everHadConfirmed) return null;

  const prev: number | null = prevHasAny ? roundSum(prevSpent) : null;
  const avgWeeks = weeksWithData.size;
  const avg = avgWeeks > 0 ? r2(avgSum / avgWeeks) : 0;
  const topCategories = Object.entries(byCat)
    .map(([categoryId, amount]) => ({ categoryId, amount: roundSum(amount) }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5);

  return {
    weekStart,
    weekEnd,
    spent: roundSum(spent),
    income: roundSum(income),
    net: roundSum(income - spent),
    prevSpent: prev,
    vsPrevPct: prev != null && prev > 0 ? r2((spent - prev) / prev) : null,
    avgSpent: avg,
    avgWeeks,
    vsAvgPct: avgWeeks >= 4 && avg > 0 ? r2((spent - avg) / avg) : null,
    topCategories,
    biggestExpense: biggest,
    txCount,
  };
}

// ---------------------------------------------------------------------------
// What-if baseline — average monthly spend per category over the trailing
// complete months, plus average income/spend totals. The Insights what-if
// card runs interactive hypotheticals ("cut dining 30%") against this
// baseline; the slider math itself is trivial and lives in the component.
// ---------------------------------------------------------------------------

export interface WhatIfBaseline {
  /** Months (YYYY-MM) the averages cover, oldest first. */
  months: string[];
  /** Top categories by average monthly spend, descending (positive amounts). */
  categories: { categoryId: string; avgMonthly: number }[];
  /** Average monthly confirmed income over the window. */
  avgIncome: number;
  /** Average total monthly spend over the window (all categories, not just top-N). */
  avgSpend: number;
}

/**
 * Baseline for the what-if sliders: category spend averaged over up to
 * `windowMonths` complete months before `anchorMonth` (the current, likely
 * partial, month). Months with no confirmed spend are dropped from the
 * average so a fresh ledger isn't diluted toward zero; when no complete
 * month has data the anchor month itself is the (1-month) window.
 * Returns null when there's no spend anywhere to build a baseline from.
 */
export function whatIfBaseline(
  txns: Tx[],
  ledgerId: string,
  anchorMonth: string,
  opts?: { windowMonths?: number; topN?: number },
): WhatIfBaseline | null {
  if (!anchorMonth) return null;
  const windowMonths = opts?.windowMonths ?? 3;
  const topN = opts?.topN ?? 5;

  const monthSpend = (month: string) => categorySpend(txns, ledgerId, month);
  const hasSpend = (by: Record<string, number>) => Object.values(by).some((v) => v > 0);

  // Trailing complete months with data; fall back to the anchor month.
  const candidates = monthsBack(prevMonth(anchorMonth), windowMonths);
  let window = candidates
    .map((m) => ({ m, by: monthSpend(m) }))
    .filter(({ by }) => hasSpend(by));
  if (window.length === 0) {
    const by = monthSpend(anchorMonth);
    if (!hasSpend(by)) return null;
    window = [{ m: anchorMonth, by }];
  }

  const n = window.length;
  const totals: Record<string, number> = {};
  for (const { by } of window) {
    for (const [cat, v] of Object.entries(by)) totals[cat] = (totals[cat] ?? 0) + v;
  }
  const categories = Object.entries(totals)
    .map(([categoryId, sum]) => ({ categoryId, avgMonthly: r2(sum / n) }))
    .filter((c) => c.avgMonthly > 0)
    .sort((a, b) => b.avgMonthly - a.avgMonthly)
    .slice(0, topN);
  if (categories.length === 0) return null;

  const monthSet = new Set(window.map(({ m }) => m));
  let incomeSum = 0;
  let spendSum = 0;
  for (const t of txns) {
    if (ledgerOf(t) !== ledgerId || t.pending) continue;
    if (!monthSet.has(t.date.slice(0, 7))) continue;
    const k = kindOf(t);
    if (k === 'income') incomeSum += t.amount;
    else if (isSpend(t)) spendSum += -t.amount;
  }

  return {
    months: window.map(({ m }) => m),
    categories,
    avgIncome: r2(incomeSum / n),
    avgSpend: r2(spendSum / n),
  };
}

// ---------------------------------------------------------------------------
// Anomaly detection — per-merchant z-score over confirmed expense magnitudes.
// Catches both fraud ("this is 4× my usual coffee") and "wait, that was
// expensive". Pure heuristic, no model.
// ---------------------------------------------------------------------------

export interface MerchantStats {
  /** Number of past confirmed expense samples for the merchant. */
  count: number;
  /** Mean of |amount| in account currency (we don't reconvert FX — the
   *  z-score is per-merchant and per-account-currency, so the unit cancels). */
  mean: number;
  /** Population standard deviation. Zero when count < 2. */
  std: number;
}

export interface AnomalyScore {
  /** Standard score against the merchant's past mean (always >= 0). */
  zScore: number;
  /** Mean spent at this merchant historically (account currency). */
  mean: number;
  /** Number of past samples used. */
  count: number;
  /** True when both `zScore >= threshold` and `count >= minCount`. */
  isAnomaly: boolean;
}

/** Bucket key for grouping past transactions by merchant identity. Mirrors
 *  the suggestCategory matching rules: the counterparty FK wins when set,
 *  otherwise a case-folded description match. */
function merchantKey(t: Tx): string | null {
  if (t.counterpartyId) return `cp:${t.counterpartyId}`;
  const name = t.merchant.trim().toLowerCase();
  return name ? `m:${name}` : null;
}

/**
 * How many confirmed purchases each merchant has, keyed by counterparty id
 * (absent when none). A purchase counts once however many accounts or cards
 * paid it. A row not linked to a known merchant counts for the one it is named
 * after. Mirrors FinchCore's `Selectors.counterpartyTxCounts`, except that it
 * counts every ledger: the web's Merchants page is not per ledger.
 */
export function counterpartyTxCounts(
  txns: Tx[],
  counterparties: { id: string; name: string }[],
): Map<string, number> {
  const merchantOf = merchantResolver(counterparties);
  const counts = new Map<string, number>();
  const seen = new Set<string>();
  for (const t of txns) {
    const key = purchaseKey(t);
    if (t.pending || seen.has(key)) continue;
    seen.add(key);
    const id = merchantOf(t);
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** Which known merchant a row belongs to: the one it is linked to, else the one it is
 *  named after. */
export function merchantResolver(counterparties: readonly { id: string; name: string }[]): (t: Tx) => string | undefined {
  const norm = (s: string) => s.trim().toLowerCase();
  const known = new Set(counterparties.map((c) => c.id));
  const byName = new Map<string, string>();
  for (const c of counterparties) {
    const n = norm(c.name);
    if (n && !byName.has(n)) byName.set(n, c.id);
  }
  return (t) => (t.counterpartyId && known.has(t.counterpartyId) ? t.counterpartyId : byName.get(norm(t.merchant)));
}

/**
 * Aggregate the merchant-level mean + population std over confirmed expenses
 * in `ledgerId`. Excludes pending, refunds, transfers, income, adjustments —
 * only "spent at this merchant" amounts make sense to compare. Returns a
 * lookup keyed by merchantKey for O(1) per-row anomaly scoring.
 *
 * One pass over the transaction list; downstream anomaly checks are
 * arithmetic. Caller is expected to call this once and reuse the map across
 * a list render (memoize with `useMemo`).
 */
export function merchantStats(txns: Tx[], ledgerId: string): Map<string, MerchantStats> {
  const sums = new Map<string, { n: number; sum: number; sqSum: number }>();
  // One row per PURCHASE. Wrong twice over otherwise: the count is inflated AND
  // each leg's magnitude is a fraction of what was spent, so the mean and
  // deviation are distorted rather than merely rescaled.
  for (const t of byPurchase(txns)) {
    if (ledgerOf(t) !== ledgerId) continue;
    if (t.pending) continue;
    if (kindOf(t) !== 'expense') continue;
    const key = merchantKey(t);
    if (!key) continue;
    const mag = Math.abs(t.amount);
    const bucket = sums.get(key) ?? { n: 0, sum: 0, sqSum: 0 };
    bucket.n += 1;
    bucket.sum += mag;
    bucket.sqSum += mag * mag;
    sums.set(key, bucket);
  }
  const out = new Map<string, MerchantStats>();
  for (const [key, b] of sums) {
    const mean = b.sum / b.n;
    // Population std (we have the full history at this merchant, not a sample).
    // n=1 gives variance=0 and a degenerate std — anomaly check guards on count.
    const variance = b.n > 0 ? b.sqSum / b.n - mean * mean : 0;
    const std = Math.sqrt(Math.max(0, variance));
    out.set(key, { count: b.n, mean: r2(mean), std: r2(std) });
  }
  return out;
}

/**
 * Score one transaction against its merchant's history. Returns null when
 * there's no meaningful comparison (no history yet, or only 1 past sample
 * which makes std undefined). Pass `stats` from `merchantStats` so the
 * aggregation runs once per list render, not once per row.
 *
 * **Important:** stats include the transaction itself when it's in the same
 * txns array — that's fine for new history-building but skews the per-row
 * check toward "no anomaly" (the row is in its own mean). Either exclude
 * `tx` from the txns array passed to `merchantStats`, or accept the slight
 * smoothing — for lists of 20+ rows per merchant the bias is negligible.
 *
 * Defaults: `minCount = 3` (need at least 3 past samples to call a trend),
 * `threshold = 2.5` (~99% confidence under normal, errs toward quiet).
 */
export function anomalyScore(
  tx: Tx,
  stats: Map<string, MerchantStats>,
  opts: { minCount?: number; threshold?: number } = {},
): AnomalyScore | null {
  if (kindOf(tx) !== 'expense' || tx.pending) return null;
  const key = merchantKey(tx);
  if (!key) return null;
  const s = stats.get(key);
  if (!s || s.count < 2 || s.std === 0) return null;
  const mag = Math.abs(tx.amount);
  const z = Math.abs(mag - s.mean) / s.std;
  const minCount = opts.minCount ?? 3;
  const threshold = opts.threshold ?? 2.5;
  return {
    zScore: r2(z),
    mean: s.mean,
    count: s.count,
    isAnomaly: z >= threshold && s.count >= minCount,
  };
}

export interface CategorySuggestion {
  /** Highest-frequency category id for the matched history. */
  categoryId: string;
  /** Number of past transactions backing this suggestion. */
  count: number;
  /** Share of matched history that picked this category (0..1). */
  confidence: number;
}

const NORMALIZE = (s: string) => s.trim().toLowerCase();

/**
 * Suggest a category for a new expense based on past confirmed expenses for
 * the same merchant. Two matching strategies, tried in order:
 *
 *   1. Counterparty FK match — if `counterpartyId` is set, look for past rows
 *      with the same `counterpartyId`. Highest signal: that's a merchant the
 *      user has explicitly named.
 *
 *   2. Case-insensitive description match — fall back to rows whose `merchant`
 *      equals (case-folded) `description`. Covers free-text entries that
 *      didn't get auto-resolved to a counterparty.
 *
 * The matched set is filtered to **confirmed expenses in the same ledger**:
 *   - pending rows aren't part of the user's stable history
 *   - refunds, transfers, adjustments, income don't categorize the same way
 *   - cross-ledger matches would leak Personal categorizations into Family
 *
 * Splits override the parent category — when a past row was split, each
 * split's category contributes (matches existing `categorySpend` semantics).
 *
 * Returns the dominant category + confidence + match count. Returns `null`
 * when there's no useful signal:
 *   - empty description AND no counterparty
 *   - zero past matches
 *   - top category's confidence is below `MIN_CONFIDENCE` (default 0.5) and
 *     the match count is too small (< MIN_COUNT) — surfacing a coin flip is
 *     more annoying than helpful
 *
 * Pure function over the store's projected transactions; no DB query.
 */
export function suggestCategory(
  txns: Tx[],
  ledgerId: string,
  description: string,
  counterpartyId?: string | null,
  opts: { minCount?: number; minConfidence?: number } = {},
): CategorySuggestion | null {
  const minCount = opts.minCount ?? 1;
  const minConfidence = opts.minConfidence ?? 0.5;
  const term = NORMALIZE(description);
  if (!term && !counterpartyId) return null;

  const counts = new Map<string, number>();
  let total = 0;
  // One row per PURCHASE, so a habitually-split merchant does not get double
  // weight in the vote. The per-split loop below is unchanged.
  for (const t of byPurchase(txns)) {
    if (ledgerOf(t) !== ledgerId) continue;
    if (t.pending) continue;
    if (kindOf(t) !== 'expense') continue;
    const matches = counterpartyId
      ? t.counterpartyId === counterpartyId
      : NORMALIZE(t.merchant) === term;
    if (!matches) continue;
    if (t.splits && t.splits.length) {
      for (const s of t.splits) {
        if (!s.categoryId) continue;
        counts.set(s.categoryId, (counts.get(s.categoryId) ?? 0) + 1);
        total++;
      }
    } else if (t.category) {
      counts.set(t.category, (counts.get(t.category) ?? 0) + 1);
      total++;
    }
  }
  if (total === 0) return null;
  let topId = '';
  let topCount = 0;
  for (const [id, n] of counts) {
    if (n > topCount) {
      topId = id;
      topCount = n;
    }
  }
  if (!topId) return null;
  const confidence = topCount / total;
  // Quiet down ambiguous results: a 1-of-2 coin flip surfaces as a chip with
  // 50% confidence — more noise than signal. Demand either confidence over
  // the threshold or enough samples to call the trend stable.
  if (confidence < minConfidence && topCount < minCount) return null;
  return { categoryId: topId, count: topCount, confidence };
}

/**
 * Unrealized FX gain/loss on one account, in the ledger base currency.
 *
 *   cost basis      = openingBalanceBase + Σ amount_base of confirmed txns
 *   current value   = toBase(currentBalance, accountCurrency)        [live rate]
 *   unrealized FX   = current value − cost basis
 *
 * `Tx.amount` IS the locked ledger-base figure (it mirrors DB `amount_base`),
 * so the cost basis sums those directly — no per-transaction reconversion. A
 * same-currency-as-base account always returns 0 (toBase is identity, base
 * never moves). Pending rows are excluded — they aren't in the live balance
 * either.
 */
export function unrealizedFx(
  account: AccountRow,
  txns: Tx[],
  toBase: ToBase,
  currency = 'USD',
): number {
  const currentValueBase = toBase(account.balance, account.currency);
  let costBasis = account.openingBalanceBase;
  for (const t of txns) {
    // Guard the ledger too — account ids are unique today, but the function
    // takes the whole store transaction list and shouldn't quietly rely on
    // that invariant. A future shared id can't drag in another ledger's rows.
    if (ledgerOf(t) !== account.ledgerId) continue;
    if (t.account !== account.id) continue;
    if (t.pending) continue;
    costBasis += t.amount;
  }
  return roundToMinorUnits(currentValueBase - costBasis, currency);
}

/** Holdings for one account (already filtered by ledger via the holdings table). */
export function holdingsForAccount(holdings: Holding[], accountId: string): Holding[] {
  return holdings.filter((h) => h.accountId === accountId);
}

/** Live market value of one position in the holding's own currency.
 *  Returns null when no last_price has been logged — the caller decides
 *  whether to fall back to cost basis or render "no quote". */
export function holdingValue(h: Holding): number | null {
  if (h.lastPrice == null) return null;
  return roundToMinorUnits(h.shares * h.lastPrice, h.currency);
}

/** Unrealized gain/loss on one position in the holding's own currency
 *  (value − costBasis). Null when there's no price to compute value. */
export function holdingGainLoss(h: Holding): number | null {
  const v = holdingValue(h);
  if (v == null) return null;
  return roundToMinorUnits(v - h.costBasis, h.currency);
}

/** Sum of holding values for `accountId`, expressed in the account's currency
 *  (`currency`). Positions without a logged price fall back to their cost basis
 *  so the total reflects "money parked here", not "live valuation of what we
 *  know about". */
export function holdingsValueForAccount(holdings: Holding[], accountId: string, currency = 'USD'): number {
  let total = 0;
  for (const h of holdings) {
    if (h.accountId !== accountId) continue;
    const v = holdingValue(h);
    total += v ?? h.costBasis;
  }
  return roundToMinorUnits(total, currency);
}

/** Whether an account's holdings panel applies: investment accounts always,
 *  and any other account type that actually holds positions. iOS can record
 *  holdings on a non-investment account, and hiding them understates the
 *  account's value. */
export function accountShowsHoldings(
  accountType: string | undefined,
  holdings: Holding[],
  accountId: string,
): boolean {
  return accountType === 'investment' || holdings.some((h) => h.accountId === accountId);
}

/** Total value of an account that shows holdings: cash (account.balance) +
 *  holdings value. The same gate as the holdings panel (`accountShowsHoldings`)
 *  decides: investment accounts always, other types only when they hold
 *  positions of their own. Anything else returns the cash balance unchanged.
 *  The returned figure is in the account's own currency. */
export function investmentAccountTotal(account: AccountRow, holdings: Holding[]): number {
  if (!accountShowsHoldings(account.type, holdings, account.id)) return account.balance;
  return roundToMinorUnits(account.balance + holdingsValueForAccount(holdings, account.id, account.currency), account.currency);
}

export interface ForecastEvent {
  /** YYYY-MM-DD the event hits the account. */
  date: string;
  /** Signed amount in the account's currency (positive = inflow). */
  amount: number;
  /** Human-readable label for the marker — the template's description or name. */
  description: string;
  /** Source template id, for navigating to /scheduled or filtering. */
  templateId: string;
}

export interface AccountForecast {
  today: string;
  horizonDays: number;
  /** Account currency at the time of the forecast — for display. */
  currency: string;
  /** account.balance at `today`, before any forecast events apply. */
  startingBalance: number;
  /** Projected balance at the end of the horizon (= startingBalance + Σ events). */
  endingBalance: number;
  /** Lowest projected balance and the date it hits. When the trough equals
   *  startingBalance the account never dips below where it is now. */
  trough: { date: string; balance: number };
  events: ForecastEvent[];
  /** Daily projected balance for each day in [today, today + horizonDays],
   *  oldest first. Length = horizonDays + 1. Use for the sparkline. */
  series: { date: string; balance: number }[];
}

/** Which scheduled activity an account forecast counts. Each flag defaults to
 *  true — the projection made before the filter existed, where every occurrence
 *  counted whatever its state. Turn one off to leave that activity out.
 *
 *  An occurrence's state is read the way the scheduled list reads it
 *  (`scheduledPostedMap` / `activeSkips`): a row the template posted wins over a
 *  skip. A confirmed row is `posted`, a pending one `pending`, a skip with no
 *  row is `skipped`; an occurrence with none of them is always counted.
 *
 *  iOS's account forecast (`ForecastActivity` in FinchCore) leaves posted and
 *  skipped occurrences out and counts pending rows. `{ posted: false,
 *  pending: true, skipped: false }` matches it for occurrences after today, with
 *  one deliberate difference: iOS also emits pending rows dated on or before
 *  today as events on their date clamped to today (they leave the balance on day
 *  0), while this walk only projects dates strictly after today, so those rows
 *  are only counted against a plan's caps. Keeping the pre-filter projection by
 *  default is the reason for that difference. */
export interface ForecastActivityFilter {
  posted?: boolean;
  pending?: boolean;
  skipped?: boolean;
}

/** Ledger activity an account forecast can fold in, and which kinds to count.
 *  Omit it entirely for the pure template walk (what the parity fixtures pin).
 */
export interface ForecastActivity {
  /** Ledger rows, so occurrences they fulfil are recognised as posted/pending. */
  txns?: Tx[];
  /** templateId → skipped occurrence dates (app_state `scheduledSkips`). */
  skips?: Record<string, string[]>;
  /** Which activity to count. Every flag defaults to true. */
  include?: ForecastActivityFilter;
}

/**
 * Project an account's balance forward over the next `horizonDays`, combining
 * the current `account.balance` with every scheduled template that touches
 * this account (income, expense, or transfer leg).
 *
 * Per template:
 *   - **income**  → +amount on every future occurrence, if the template's
 *     `accountId` equals this account
 *   - **expense** → −amount on every future occurrence, if the template's
 *     `accountId` equals this account
 *   - **transfer** → +amount when this account is the `accountId` (the to-leg),
 *     −amount when this account is the `fromAccountId` (the from-leg). Cross-
 *     currency transfers are simplified to a same-currency move at the
 *     template's nominal amount — the real-time FX conversion only happens at
 *     post time, so a precise forecast would need a rate lookup we don't
 *     plumb here. Same-currency transfers are exact.
 *
 * Templates without an amount (variable) are skipped. Templates with
 * `installment_total` cap is respected. Past occurrences (already posted as
 * transactions) are NOT subtracted — `account.balance` is already a function
 * of those, so we'd double-count.
 *
 * Pure function over inputs; no DB query, no side effects.
 *
 * `activity` (optional) folds in what the template walk alone cannot see: rows
 * already posted or pending, and skipped dates. Every kind is counted unless
 * `include` turns it off, so omitting `activity` and passing it with the
 * defaults produce the same forecast.
 */
export function accountForecast(
  account: AccountRow,
  scheduled: ScheduledTemplate[],
  today: string,
  horizonDays: number,
  activity?: ForecastActivity,
): AccountForecast {
  const start = account.balance;
  const end = addDaysIso(today, horizonDays);
  const include = { posted: true, pending: true, skipped: true, ...activity?.include };
  const posted = activity ? scheduledPostedMap(activity.txns ?? []) : new Map<string, boolean>();
  const skips = activity?.skips ?? {};

  // Collect every future occurrence that touches this account, sorted by date.
  const events: ForecastEvent[] = [];
  for (const t of scheduled) {
    if (t.amount == null) continue; // variable amount — manual entry only
    const isToHere = t.accountId === account.id;
    const isFromHere = t.type === 'transfer' && t.fromAccountId === account.id;
    if (!isToHere && !isFromHere) continue;

    // Sign of the cash flow on THIS account.
    let sign = 0;
    if (t.type === 'income' && isToHere) sign = 1;
    else if (t.type === 'expense' && isToHere) sign = -1;
    else if (t.type === 'transfer' && isToHere) sign = 1;
    else if (t.type === 'transfer' && isFromHere) sign = -1;
    if (sign === 0) continue;

    // occurrencesUpTo returns dates from the template's startDate; trim to
    // the forecast window's open-end (strictly after today, through end).
    const all = occurrencesUpTo(t, end);
    let future = all.filter((d) => d > today);
    if (!future.length) continue;

    // Rows this template booked, and which of them the walk still shows. A
    // posted occurrence (pending or confirmed) wins over a skip, as activeSkips
    // does. Rows outside `future` (dated on/before today, past the horizon, or
    // hidden by the filter) are still booked, and spend the caps below.
    let confirmedBooked = 0;
    let pendingBooked = 0;
    if (activity) {
      for (const key of posted.keys()) {
        if (!key.startsWith(`${t.id}|`)) continue;
        if (posted.get(key)) pendingBooked++;
        else confirmedBooked++;
      }
      future = future.filter((d) => {
        const p = posted.get(`${t.id}|${d}`);
        if (p !== undefined) return p ? include.pending : include.posted;
        if ((skips[t.id] ?? []).includes(d)) return include.skipped;
        return true;
      });
      if (!future.length) continue;
    }
    const kept = new Set(future);
    let confirmedKept = 0;
    let pendingKept = 0;
    if (activity) {
      for (const key of posted.keys()) {
        if (!key.startsWith(`${t.id}|`) || !kept.has(key.slice(t.id.length + 1))) continue;
        if (posted.get(key)) pendingKept++;
        else confirmedKept++;
      }
    }
    const confirmedUnkept = confirmedBooked - confirmedKept;
    const pendingUnkept = pendingBooked - pendingKept;

    // Respect installmentTotal: count CONFIRMED occurrences already booked
    // (mirrors the cap math in generateDueScheduled — installmentPaid is the
    // derived figure from confirmed transactions; future events can't exceed
    // total − paid). A pending row the walk does not show (dated on/before
    // today) still uses a slot, as iOS counts every booked occurrence.
    let cap = future.length;
    if (t.installmentTotal != null) {
      const paid = (include.posted
        ? (t.installmentPaid ?? 0)
        : Math.max(t.installmentPaid ?? 0, confirmedBooked)) + pendingUnkept;
      const remaining = Math.max(0, t.installmentTotal - paid);
      cap = Math.min(cap, remaining);
    }
    if (t.maxExecutions != null) {
      // Without activity we don't know how many have run for max_executions (no
      // derived count), so we can only conservatively cap at maxExecutions
      // itself. With activity, the booked rows the walk does not show have run.
      const used = confirmedUnkept + pendingUnkept;
      cap = Math.min(cap, Math.max(0, t.maxExecutions - used));
    }
    for (let i = 0; i < cap; i++) {
      events.push({
        date: future[i],
        amount: sign * Math.abs(Number(t.amount)),
        description: t.description ?? t.name ?? '',
        templateId: t.id,
      });
    }
  }
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  // Walk forward day-by-day, accumulating events on their date.
  const eventsByDate = new Map<string, number>();
  for (const e of events) {
    eventsByDate.set(e.date, (eventsByDate.get(e.date) ?? 0) + e.amount);
  }
  const series: { date: string; balance: number }[] = [];
  let balance = start;
  let troughDate = today;
  let troughBalance = start;
  for (let i = 0; i <= horizonDays; i++) {
    const date = addDaysIso(today, i);
    const delta = eventsByDate.get(date) ?? 0;
    balance = roundToMinorUnits(balance + delta, account.currency);
    series.push({ date, balance });
    if (balance < troughBalance) {
      troughBalance = balance;
      troughDate = date;
    }
  }

  return {
    today,
    horizonDays,
    currency: account.currency,
    startingBalance: roundToMinorUnits(start, account.currency),
    endingBalance: roundToMinorUnits(balance, account.currency),
    trough: { date: troughDate, balance: roundToMinorUnits(troughBalance, account.currency) },
    events,
    series,
  };
}

/**
 * "templateId|occurrenceDate" → isPending, for every posted occurrence (txns
 * whose sourceTemplateId is set). true => pending; false => done. An absent
 * key means only **not posted** — callers must compare the date against
 * today to tell `upcoming` (still ahead) from `missed` (past, and nobody
 * posted it). Mirrors FinchCore's `Selectors.scheduledPostedMap`
 * (ios/FinchCore/Sources/FinchCore/Selectors/Forecast.swift) — keep the two
 * in lockstep.
 */
export function scheduledPostedMap(txns: Tx[]): Map<string, boolean> {
  const out = new Map<string, boolean>();
  // Key on the occurrence the entry FULFILS, not the day it was recorded —
  // they differ when the user posts a missed item on a later date. Undefined
  // falls back to `date`, which is the pre-2026-07-22 behaviour, so
  // historical generateDue postings still resolve with no backfill.
  for (const t of txns) {
    if (t.sourceTemplateId) out.set(`${t.sourceTemplateId}|${t.occurrenceDate ?? t.date}`, !!t.pending);
  }
  return out;
}

/** Skipped occurrences still in effect, oldest first: a posted occurrence wins
 *  over its skip (the money moved, so it is not "skipped" any more). Mirrors
 *  FinchCore's `Selectors.activeSkips`. */
export function activeSkips(
  t: ScheduledTemplate,
  posted: Map<string, boolean>,
  skippedDates: string[] | undefined,
): string[] {
  return (skippedDates ?? []).filter((d) => posted.get(`${t.id}|${d}`) === undefined).sort();
}

/** Whether one occurrence is a skip still in effect, by `activeSkips`' rule. */
export function skippedOn(
  templateId: string,
  date: string,
  posted: Map<string, boolean>,
  skips: Record<string, string[]>,
): boolean {
  return posted.get(`${templateId}|${date}`) === undefined && (skips[templateId] ?? []).includes(date);
}

/** How many occurrences of `t` have a row, pending or confirmed. */
function occurrencesBooked(t: ScheduledTemplate, posted: Map<string, boolean>): number {
  const prefix = `${t.id}|`;
  let n = 0;
  for (const key of posted.keys()) if (key.startsWith(prefix)) n++;
  return n;
}

/** Whether every occurrence the plan allows is booked (its installment total
 *  or its execution cap is used up). Mirrors `Selectors.planComplete`. */
export function planComplete(t: ScheduledTemplate, posted: Map<string, boolean>): boolean {
  const caps = [t.installmentTotal, t.maxExecutions].filter((c): c is number => c != null);
  if (!caps.length) return false;
  return occurrencesBooked(t, posted) >= Math.min(...caps);
}

/** Whether a load books the item's due dates by itself, confirmed or to be confirmed
 *  (`generateDueForTemplate`). It passes over an amount that varies, income split
 *  across accounts, and a transfer from nowhere. */
export function generatesItself(t: ScheduledTemplate): boolean {
  return t.amount != null && !t.splits?.length && !(t.type === 'transfer' && !t.fromAccountId);
}

/** The earliest day an unposted occurrence can count as missed; null when every one
 *  since the start does.
 *
 *  For an item posted by hand it is the latest occurrence posted or skipped on or
 *  before `today`. Older ones are history (a re-based recurrence does not owe them).
 *
 *  An item that generates itself has none: the web's generator books EVERY past date
 *  that is neither posted nor skipped, oldest first, so all of them are still coming,
 *  an old one that was just unskipped included. The native generator stops at a stored
 *  day (`autoPostSince`), so the native `Selectors.missedFloor` has a floor there. */
export function missedFloor(t: ScheduledTemplate, posted: Map<string, boolean>, skipped: Set<string>, today: string): string | null {
  if (generatesItself(t)) return null;
  const prefix = `${t.id}|`;
  let floor: string | null = null;
  for (const key of posted.keys()) {
    if (!key.startsWith(prefix)) continue;
    const d = key.slice(prefix.length);
    if (d <= today && (floor === null || d > floor)) floor = d;
  }
  for (const d of skipped) if (d <= today && (floor === null || d > floor)) floor = d;
  return floor;
}

/** How far ahead the next occurrence is looked for: a yearly item still resolves, and
 *  one that starts later than that is waiting for its first date, not over. (The
 *  native horizon is 400 days from today, whatever the start.) */
function lookahead(t: ScheduledTemplate, today: string): string {
  const start = (t.startDate ?? t.nextRun ?? '').slice(0, 10);
  return addDaysIso(start > today ? start : today, 400);
}

/** The occurrence a bare "Post now" acts on: catch up oldest-first (the order
 *  the generator uses), then fall forward to the next due one. Nil when the
 *  plan is complete or nothing is left. Mirrors `Selectors.resumeOccurrence`. */
export function resumeOccurrence(
  t: ScheduledTemplate,
  posted: Map<string, boolean>,
  skippedDates: string[] | undefined,
  today: string,
): string | null {
  if (planComplete(t, posted)) return null;
  const skipped = new Set(skippedDates ?? []);
  const open = occurrencesUpTo(t, lookahead(t, today))
    .filter((d) => posted.get(`${t.id}|${d}`) === undefined && !skipped.has(d));
  if (!open.length) return null;
  const floor = missedFloor(t, posted, skipped, today);
  const missed = open.find((d) => d < today && (floor === null || d >= floor));
  return missed ?? open.find((d) => d >= today) ?? null;
}

export interface UpcomingOccurrence {
  date: string;
  status: 'upcoming' | 'pending' | 'done';
}

/** How many more occurrences the plan allows (Infinity with no cap). */
export function remainingPlanSlots(t: ScheduledTemplate, posted: Map<string, boolean>): number {
  const caps = [t.installmentTotal, t.maxExecutions].filter((c): c is number => c != null);
  if (!caps.length) return Infinity;
  return Math.max(0, Math.min(...caps) - occurrencesBooked(t, posted));
}

/** The detail list's occurrences: the missed ones first (the dates a bare
 *  "Post now" catches up, so they can be skipped), then the next ones from
 *  today on. Skipped dates are left out (the Skipped section lists them, with
 *  Unskip); posted ones stay, marked pending/done. Respects the plan's caps,
 *  and is empty once the plan is complete.
 *
 *  This is the web detail's own list: there is no native "Upcoming" list to
 *  mirror (the native detail shows the due occurrence and a Skipped section).
 */
export function upcomingOccurrences(
  t: ScheduledTemplate,
  posted: Map<string, boolean>,
  skippedDates: string[] | undefined,
  today: string,
  limit = 6,
): UpcomingOccurrence[] {
  if (planComplete(t, posted)) return [];
  const skipped = new Set(skippedDates ?? []);
  const key = (d: string) => `${t.id}|${d}`;
  const all = occurrencesUpTo(t, lookahead(t, today));
  const floor = missedFloor(t, posted, skipped, today);
  const missed = all.filter(
    (d) => d < today && posted.get(key(d)) === undefined && !skipped.has(d) && (floor === null || d >= floor),
  );
  let slots = remainingPlanSlots(t, posted);
  const out: UpcomingOccurrence[] = [];
  for (const date of missed) {
    if (out.length >= limit || slots <= 0) break;
    out.push({ date, status: 'upcoming' });
    slots--;
  }
  for (const date of all) {
    if (out.length >= limit) break;
    if (date < today) continue;
    const p = posted.get(key(date));
    if (p === undefined && skipped.has(date)) continue;
    if (p === undefined) {
      if (slots <= 0) continue;
      slots--;
    }
    out.push({ date, status: p === undefined ? 'upcoming' : p ? 'pending' : 'done' });
  }
  return out;
}

const byDateAsc = (a: Tx, b: Tx) => {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const at = a.time ?? '';
  const bt = b.time ?? '';
  return at < bt ? -1 : at > bt ? 1 : 0;
};

// Reconstruct the running-balance curve from a transaction set whose final value
// is `endValue`: opening = end − Σamounts, then accumulate per transaction.
function runningSeries(txns: Tx[], endValue: number, amountOf: (t: Tx) => number = (t) => t.amount): number[] {
  const rows = [...txns].sort(byDateAsc);
  const opening = endValue - rows.reduce((s, t) => s + amountOf(t), 0);
  const out = [opening];
  let bal = opening;
  for (const t of rows) {
    bal += amountOf(t);
    out.push(bal);
  }
  return out;
}

/** Balance-over-time series for one account (ends at its current balance).
 *  Pending (unconfirmed) txns are excluded so the curve matches the balance.
 *  The curve is in the ACCOUNT's currency — walk the native amount so it ends at
 *  the native `current_balance`, not the ledger-base `Tx.amount`. */
export function balanceSeries(txns: Tx[], accountId: string, currentBalance: number): number[] {
  return runningSeries(
    txns.filter((t) => t.account === accountId && !t.pending),
    currentBalance,
    accountAmountOf,
  );
}

/**
 * What an account's balance was after each of its transactions, by transaction
 * id, in the account's own currency. `listed` is the account's WHOLE list as it
 * is shown, newest first (`selectTransactions`), not one page of it: the newest
 * confirmed row carries the current balance and each older one is worked out from
 * the row above it. A pending row has moved nothing yet, so it has no entry.
 */
export function runningBalances(listed: Tx[], currentBalance: number): Map<string, number> {
  const out = new Map<string, number>();
  let balance = currentBalance;
  for (const t of listed) {
    if (t.pending) continue;
    out.set(t.id, balance);
    balance = roundSum(balance - accountAmountOf(t));
  }
  return out;
}

/** Net-worth-over-time series for a ledger (ends at the current total). `toBase`
 *  re-expresses each account's native balance in the ledger base so mixed-currency
 *  accounts sum correctly; it defaults to identity (no-op when account == base). */
export function netWorthSeries(
  txns: Tx[],
  accounts: AccountRow[],
  ledgerId: string,
  toBase: ToBase = identityBase,
): number[] {
  // F4 + isActive fix: honour both filters to match `accounts/queries/accounts.ts::netWorth`
  // (which filters is_active=1 AND include_in_net_worth=1) and the headline Net-worth
  // card on /accounts. Falsy = include (default), 0 = exclude.
  const total = accounts
    .filter(netWorthAccountFilter(ledgerId))
    .reduce((s, a) => s + toBase(a.balance, a.currency), 0);
  return runningSeries(netWorthTransactions(txns, accounts, ledgerId), total);
}

/** The two figures at the top of Accounts, in the ledger's base currency. The same
 *  accounts count as in Insights' net worth (`netWorthByMonth`) and on iOS.
 *  `liabilities` is the part of it that is owed (≤ 0): every counted account below
 *  zero, whatever its type, so assets + liabilities = net worth. */
export function netWorthTotals(
  accounts: AccountRow[],
  ledgerId: string,
  toBase: ToBase = identityBase,
  currency = 'USD',
): { netWorth: number; liabilities: number } {
  const balances = accounts.filter(netWorthAccountFilter(ledgerId)).map((a) => toBase(a.balance, a.currency));
  const sum = (values: number[]) => roundToMinorUnits(values.reduce((s, v) => s + v, 0), currency);
  return { netWorth: sum(balances), liabilities: sum(balances.filter((b) => b < 0)) };
}

/** Net-worth breakdown by `account.type` (cash / savings / investment /
 *  credit_card / fx / virtual). Honours the same `includeInNetWorth` and
 *  `isActive` predicates as `netWorthByMonth` so the headline Insights
 *  chart and this breakdown agree. Returns the 6 canonical types in a
 *  stable order, even when zero. */
export function netWorthByAccountType(
  accounts: AccountRow[],
  ledgerId: string,
  toBase: ToBase = identityBase,
  currency = 'USD',
): { type: AccountType; balance: number }[] {
  const byType = new Map<AccountType, number>();
  for (const a of accounts) {
    if (a.ledgerId !== ledgerId) continue;
    if ((a.includeInNetWorth ?? 1) === 0) continue;
    if (!(a.isActive ?? true)) continue;
    byType.set(a.type as AccountType, (byType.get(a.type as AccountType) ?? 0) + toBase(a.balance, a.currency));
  }
  const order: AccountType[] = ['cash', 'savings', 'investment', 'credit_card', 'fx', 'virtual'];
  return order.map((type) => ({ type, balance: roundToMinorUnits(byType.get(type) ?? 0, currency) }));
}

/** Mirrors listTransfers(): reconstruct transfers by grouping on transferGroupId.
 *
 *  A transfer between ledgers is listed too, marked `betweenLedgers` (#904). Only
 *  this ledger's half is in its books, so its row is that half alone: this
 *  ledger's account on one side, and on the other the name stamped on the
 *  half when it was written ("Family · Joint", the other ledger and account), with
 *  no account id. Both amounts are this half's own figure, in its account's
 *  currency; what the other ledger received or sent is in the other ledger. */
export function selectTransfers(txns: Tx[], accounts: AccountRow[], ledgerId: string): Transfer[] {
  const ledgerAccounts = accounts.filter((a) => a.ledgerId === ledgerId);
  const nameById = new Map(ledgerAccounts.map((a) => [a.id, a.name]));
  const curById = new Map(ledgerAccounts.map((a) => [a.id, a.currency]));
  const groups = new Map<string, Tx[]>();
  const halves = new Set<string>();
  for (const t of txns) {
    if (ledgerOf(t) !== ledgerId) continue;
    let key = t.transferGroupId;
    if (!key && kindOf(t) === 'interledger') {
      key = t.entryId ?? t.id;
      halves.add(key);
    }
    if (!key) continue;
    const arr = groups.get(key);
    if (arr) arr.push(t);
    else groups.set(key, [t]);
  }
  const out: Transfer[] = [];
  for (const [id, rows] of groups) {
    if (halves.has(id)) {
      const half = rows[0];
      const here = nameById.get(half.account) ?? null;
      const there = half.merchant || null;
      const sent = half.amount < 0;
      const currency = curById.get(half.account) ?? half.currency ?? 'USD';
      const amount = Math.abs(half.nativeAmount ?? half.amount);
      out.push({
        id,
        date: half.date,
        time: half.time ?? null,
        amount,
        toAmount: amount,
        fromCurrency: currency,
        toCurrency: currency,
        fromAccountId: sent ? half.account : null,
        toAccountId: sent ? null : half.account,
        fromName: sent ? here : there,
        toName: sent ? there : here,
        note: half.note ?? null,
        betweenLedgers: true,
      });
      continue;
    }
    const out_ = rows.find((r) => r.amount < 0);
    const in_ = rows.find((r) => r.amount > 0);
    const date = rows.reduce((d, r) => (r.date > d ? r.date : d), rows[0].date);
    const time = rows.map((r) => r.time).find((t) => t != null) ?? null;
    const note = rows.map((r) => r.note).find((n) => n != null) ?? null;
    const fromId = out_?.account ?? null;
    const toId = in_?.account ?? null;
    // Amounts are native (each leg's own currency) so a cross-currency transfer
    // shows the real sent/received figures, not the ledger-base equivalents.
    out.push({
      id,
      date,
      time,
      amount: out_ ? Math.abs(out_.nativeAmount ?? out_.amount) : 0,
      toAmount: in_ ? Math.abs(in_.nativeAmount ?? in_.amount) : 0,
      fromCurrency: (fromId ? curById.get(fromId) : undefined) ?? out_?.currency ?? 'USD',
      toCurrency: (toId ? curById.get(toId) : undefined) ?? in_?.currency ?? 'USD',
      fromAccountId: fromId,
      toAccountId: toId,
      fromName: fromId == null ? null : nameById.get(fromId) ?? null,
      toName: toId == null ? null : nameById.get(toId) ?? null,
      note,
    });
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

// ---------------------------------------------------------------------------
// Named budgets — cycle windows and progress (spent vs limit / earned vs target)
// ---------------------------------------------------------------------------

const pad2 = (n: number) => String(n).padStart(2, '0');
const toYmd = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const fromYmd = (s: string) => {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};
const addDays = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
// Month add that clamps the day to the target month's length (Jan 31 +1mo → Feb 28).
const addMonths = (d: Date, n: number) => {
  const day = d.getDate();
  const t = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const lastDay = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
  t.setDate(Math.min(day, lastDay));
  return t;
};
// The k-th period boundary from the ORIGINAL anchor (k=0 is the start day).
// Every period is computed from the anchor, never by stepping the last clamped
// date: Jan 31 → Feb 28 → Mar 31, not Mar 28 forever (#1015).
const periodEnd = (start: Date, frequency: string, k: number): Date => {
  switch (frequency) {
    case 'daily': return addDays(start, k);
    case 'weekly': return addDays(start, k * 7);
    case 'biweekly': return addDays(start, k * 14);
    case 'quarterly': return addMonths(start, k * 3);
    case 'yearly': return addMonths(start, k * 12);
    case 'monthly':
    default: return addMonths(start, k);
  }
};

export interface CycleWindow {
  /** Inclusive first day of the active period (YYYY-MM-DD). */
  from: string;
  /** Inclusive last day of the active period (YYYY-MM-DD). */
  to: string;
  /** Inclusive start time on `from` (HH:mm). Absent = midnight. */
  fromTime?: string;
  /** EXCLUSIVE end time on `to` (HH:mm). Absent = the whole of `to` counts. */
  toTime?: string;
}

/**
 * The active cycle window containing `today`, stepping from `startDate` by
 * `frequency`. Non-recurring budgets have a single window [startDate, endDate or
 * today]. Dates are compared as YYYY-MM-DD strings everywhere else, so the bounds
 * are returned that way too.
 */
export function cycleWindow(
  frequency: string,
  startDate: string,
  today: string,
  endDate: string | null = null,
  isRecurring = 1,
  startTime: string | null = null,
): CycleWindow {
  const start = fromYmd(startDate);
  const now = fromYmd(today);

  if (!isRecurring) {
    return { from: toYmd(start), to: endDate ? endDate.slice(0, 10) : (now < start ? toYmd(start) : today.slice(0, 10)) };
  }

  // Today before the first period → clamp to the first period.
  if (now < start) {
    return { from: toYmd(start), to: toYmd(addDays(periodEnd(start, frequency, 1), -1)) };
  }

  // Walk forward until the period end passes `now`. Bounded for safety.
  let k = 0;
  let e = periodEnd(start, frequency, 1);
  // '00:00' IS the untimed behaviour — a cycle running midnight-to-midnight.
  // Treating it as timed would take the branch below and change what `to` means for
  // every budget saved without touching the time, which is most of them. Normalised
  // here rather than at the write path so no route into the database can bypass it.
  if (!startTime || startTime === '00:00') {
    for (let guard = 0; e <= now && guard < 5000; guard++) {
      k++;
      e = periodEnd(start, frequency, k + 1);
    }
    const s = periodEnd(start, frequency, k);
    return { from: toYmd(s), to: toYmd(addDays(e, -1)) };
  }
  // Timed: the turnover is a moment inside the day, so compare moments. A bare
  // `today` reads as midnight, which puts a same-day "now" BEFORE the turnover —
  // correct, since the cycle has not rolled yet.
  const nowStamp = today.length > 10 ? today : `${today} 00:00`;
  for (let guard = 0; `${toYmd(e)} ${startTime}` <= nowStamp && guard < 5000; guard++) {
    k++;
    e = periodEnd(start, frequency, k + 1);
  }
  const s = periodEnd(start, frequency, k);
  // `to` is the day the cycle STOPS on — the day the next one starts — and
  // `toTime` is the moment it stops, exclusive.
  return { from: toYmd(s), to: toYmd(e), fromTime: startTime, toTime: startTime };
}

/** A transaction as a single comparable moment, 'yyyy-MM-dd HH:mm'. One with no
 *  time of its own reads as midnight — the assumption every date-only comparison
 *  already makes. */
export function momentOf(t: { date: string; time?: string | null }): string {
  return `${t.date} ${t.time ?? '00:00'}`;
}

/** Is `t` inside `[from fromTime, to toTime)`? Without times, the inclusive date
 *  comparison this has always used. With them, moments — a transaction carrying no
 *  time of its own reads as midnight. */
export function inCycleWindow(t: { date: string; time?: string | null }, w: CycleWindow): boolean {
  if (!w.fromTime && !w.toTime) return t.date >= w.from && t.date <= w.to;
  const stamp = momentOf(t);
  if (stamp < `${w.from} ${w.fromTime ?? '00:00'}`) return false;
  if (w.toTime) return stamp < `${w.to} ${w.toTime}`;
  return t.date <= w.to;
}

export interface BudgetProgress extends CycleWindow {
  /** Limit (expense) or target (income), incl. expense carry-forward. */
  base: number;
  /** Spent less refunds (expense) or earned/saved (income) in the window. Below
   *  zero when more was refunded than spent. */
  used: number;
  /** base − used: negative when over, more than `base` when `used` is negative. */
  remaining: number;
  pct: number;
  over: boolean;
}

export interface BudgetCyclePoint extends CycleWindow {
  /** Budget-matched activity in the cycle (same predicate as budgetProgress). */
  used: number;
  /** The cap the cycle is judged against. Past cycles use the plain budget
   *  amount — historical carry-forward isn't stored and can't be
   *  reconstructed; the current cycle includes expense carry-forward so it
   *  agrees with budgetProgress and the page header. */
  base: number;
  /** Whether an expense budget exceeded its cap (`used > base`). */
  over: boolean;
  isCurrent: boolean;
}

// Whether/how much of a transaction counts for a category filter, honouring
// splits. Returns the signed base-currency amount that matches `matchSet`
// (empty set = whole transaction matches — i.e. no category filter on the
// budget). The caller pre-expands the budget's category_ids to include
// descendants for recursive matching (CATEGORIES_LEVEL3_PLAN §4.2).
function matchedAmount(t: Tx, matchSet: Set<string>): number {
  if (matchSet.size === 0) return t.amount;
  if (t.splits && t.splits.length) {
    let sum = 0;
    for (const s of t.splits) if (s.categoryId && matchSet.has(s.categoryId)) sum += s.amountBase;
    return sum;
  }
  return t.category != null && matchSet.has(t.category) ? t.amount : 0;
}

interface BudgetScope {
  accountSet: Set<string> | null;
  matchSet: Set<string>;
  tagSet: Set<string> | null;
  cpSet: Set<string> | null;
}

/** Resolve a budget's filter dimensions once. Categories are pre-expanded to
 *  include every descendant; falling back to just the configured set when no
 *  categories are passed (legacy behaviour for tests / external callers). */
function budgetScope(
  budget: BudgetRow,
  categories: { id: string; parentId: string | null }[],
): BudgetScope {
  return {
    accountSet: budget.accountIds.length ? new Set(budget.accountIds) : null,
    matchSet: categories.length
      ? expandDescendants(budget.categoryIds, categories)
      : new Set(budget.categoryIds),
    // Extra match dimensions (AND across dimensions, OR within, empty =
    // unconstrained — same rule as account/category).
    tagSet: budget.tagIds?.length ? new Set(budget.tagIds) : null,
    cpSet: budget.counterpartyIds?.length ? new Set(budget.counterpartyIds) : null,
  };
}

/** Everything about a transaction the budget matching predicate tests except
 *  its date window and signed amount: ledger, pending/kind gates and filters.
 *  Shared by budgetProgress, budgetCycleHistory and budgetMatchedTransactions. */
function matchesBudget(t: Tx, budget: BudgetRow, scope: BudgetScope): boolean {
  if (ledgerOf(t) !== budget.ledgerId) return false;
  // A transfer between ledgers counts against no budget or goal (#904): it is
  // not spending, and the rollover (budgets/rollover.ts) never counted it.
  if (t.pending || kindOf(t) === 'adjustment' || kindOf(t) === 'interledger') return false;
  // Transfers are excluded for expense budgets only; income goals count
  // incoming transfer legs (positive amount) landing in a matched account.
  if (budget.type === 'expense' && kindOf(t) === 'transfer') return false;
  if (scope.accountSet && !scope.accountSet.has(t.account)) return false;
  if (scope.tagSet && !(t.tags ?? []).some((x) => scope.tagSet!.has(x))) return false;
  if (scope.cpSet && (t.counterpartyId == null || !scope.cpSet.has(t.counterpartyId))) return false;
  return true;
}

/** What a matched row adds to a budget's used figure; 0 when it counts for
 *  nothing. A spending budget adds what went out and takes a refund off again
 *  (#1052), as `categorySpend` and the rollover (budgets/rollover.ts) do; any
 *  other money in is not a refund and leaves it alone. An income budget adds what
 *  came in. */
function usedBy(t: Tx, budget: BudgetRow, scope: BudgetScope): number {
  const amt = matchedAmount(t, scope.matchSet);
  if (budget.type === 'expense') return amt < 0 || kindOf(t) === 'refund' ? -amt : 0;
  return amt > 0 ? amt : 0;
}

/** Spend net of refunds (expense) or earned (income) in one window under the
 *  budget's filters. A refund counts in the window of its own date, so a window can
 *  end up below zero. */
function usedInWindow(budget: BudgetRow, txns: Tx[], scope: BudgetScope, win: CycleWindow): number {
  let used = 0;
  for (const t of txns) {
    if (!matchesBudget(t, budget, scope)) continue;
    if (!inCycleWindow(t, win)) continue;
    used += usedBy(t, budget, scope);
  }
  return used;
}

/**
 * Progress for one named budget over its active cycle. Expense budgets sum
 * matching outflows less matching refunds; recurring income budgets sum matching inflows; one-shot
 * income/goal budgets seed `used` with the `saved` offset and add matching
 * inflows on top (`used = saved + Σ matched inflows`). Matching spans
 * account · category · tags · merchants (AND across, OR within, empty =
 * unconstrained); income goals also count incoming transfer legs.
 *
 * `categories` (optional) enables **recursive category matching** — a
 * budget on `food` also catches transactions in `food › restaurants ›
 * japanese`. Pass the projected list to opt in; omit for the legacy
 * non-recursive behaviour (still useful for tests that don't care about
 * descendant expansion).
 *
 * `currency` is the ledger's base currency: `base` and `remaining` are rounded
 * to its minor units (USD by default, which is `r2` to the bit).
 */
export function budgetProgress(
  budget: BudgetRow,
  txns: Tx[],
  today: string,
  categories: { id: string; parentId: string | null }[] = [],
  currency = 'USD',
): BudgetProgress {
  const win = cycleWindow(budget.frequency, budget.startDate, today, budget.endDate, budget.isRecurring, budget.startTime ?? null);
  const scope = budgetScope(budget, categories);

  // One-shot income goals seed `used` with the pre-tracking `saved` offset and
  // then accumulate real matched inflows on top. Recurring income and expense
  // budgets start at 0 and sum matched flows only.
  const oneShotIncome = budget.type === 'income' && budget.isRecurring === 0;
  let used = oneShotIncome ? budget.saved : 0;
  // A one-shot goal with NO scope matches nothing — its progress is the `saved`
  // offset alone. Without this, an unconstrained goal would count ALL income
  // (new goals must set ≥1 dimension; this keeps migrated/unscoped goals from
  // ballooning). Scoped goals and expense/recurring budgets run the loop.
  const incomeUnscoped = oneShotIncome && !scope.accountSet && scope.matchSet.size === 0 && !scope.tagSet && !scope.cpSet;
  if (!incomeUnscoped) used += usedInWindow(budget, txns, scope, win);

  const base = roundToMinorUnits(budget.amount + (budget.type === 'expense' ? budget.carryForward : 0), currency);
  used = roundSum(used);
  const remaining = roundToMinorUnits(base - used, currency);
  // Half away from zero, as iOS rounds it: `used` can be negative.
  const pct = base ? roundTo((used / base) * 100, 0) : 0;
  const over = budget.type === 'expense' && used > base;
  return { ...win, base, used, remaining, pct, over };
}

/**
 * Spent vs cap across the trailing cycles of a recurring budget (oldest first,
 * ending with the cycle containing `today`). Empty for one-shot budgets (no
 * cycles) and when `today` precedes the start date. Mirrors iOS
 * `Selectors.budgetCycleHistory`.
 *
 * The windows come from the same `cycleWindow` / `periodEnd` arithmetic as the
 * current-cycle header, so a turnover time shifts every bar exactly as it
 * shifts the header's figures. Past cycles are judged against the plain budget
 * amount (historical carry-forward isn't stored); the current cycle includes
 * expense carry-forward, agreeing with `budgetProgress`.
 */
export function budgetCycleHistory(
  budget: BudgetRow,
  txns: Tx[],
  today: string,
  categories: { id: string; parentId: string | null }[] = [],
  cycles = 6,
  currency = 'USD',
): BudgetCyclePoint[] {
  if (!budget.isRecurring) return [];
  const start = fromYmd(budget.startDate);
  const now = fromYmd(today);
  if (now < start) return [];

  const turnover: string | null =
    budget.startTime && budget.startTime !== '00:00' ? budget.startTime : null;
  // The cycle containing `today` — same bounds as budgetProgress's header, so
  // the last bar and the figure above it can never disagree.
  const current = cycleWindow(
    budget.frequency,
    budget.startDate,
    today,
    budget.endDate,
    budget.isRecurring,
    budget.startTime ?? null,
  );

  // Enumerate windows from startDate through the one containing today, keeping
  // only the trailing `cycles` (same guard bound as cycleWindow). Each window
  // steps from the original anchor, so a clamped short month never drifts the
  // rest of the chart.
  const windows: CycleWindow[] = [];
  // cycleWindow allows up to 5000 advances, so step 0..5000 here too — one step
  // short would end the chart a cycle before the header on a very old budget.
  for (let guard = 0; guard <= 5000; guard++) {
    const s = periodEnd(start, budget.frequency, guard);
    const e = periodEnd(start, budget.frequency, guard + 1);
    const from = toYmd(s);
    const win: CycleWindow = turnover
      ? { from, to: toYmd(e), fromTime: turnover, toTime: turnover }
      : { from, to: toYmd(addDays(e, -1)) };
    windows.push(win);
    if (windows.length > cycles) windows.shift();
    if (from >= current.from) break;
  }

  const scope = budgetScope(budget, categories);
  const isExpense = budget.type === 'expense';
  return windows.map((win, i) => {
    const isCurrent = i === windows.length - 1;
    const base = roundToMinorUnits(
      budget.amount + (isCurrent && isExpense ? budget.carryForward : 0),
      currency,
    );
    const used = roundSum(usedInWindow(budget, txns, scope, win));
    return { ...win, used, base, over: isExpense && used > base, isCurrent };
  });
}

/**
 * The transactions a budget counts over an explicit window (same predicate as
 * budgetProgress / budgetCycleHistory), newest first — for the budget detail
 * page's current-cycle list and its past-cycle drill-in. Mirrors iOS
 * `Selectors.budgetMatchedTransactions`.
 */
export function budgetMatchedTransactions(
  budget: BudgetRow,
  txns: Tx[],
  window: CycleWindow,
  categories: { id: string; parentId: string | null }[] = [],
): Tx[] {
  const scope = budgetScope(budget, categories);
  // A one-shot goal with NO scope matches nothing (mirrors budgetProgress).
  const incomeUnscoped =
    budget.type === 'income' && budget.isRecurring === 0 &&
    !scope.accountSet && scope.matchSet.size === 0 && !scope.tagSet && !scope.cpSet;
  if (incomeUnscoped) return [];
  const out: Tx[] = [];
  for (const t of txns) {
    if (!matchesBudget(t, budget, scope)) continue;
    if (!inCycleWindow(t, window)) continue;
    if (usedBy(t, budget, scope) !== 0) out.push(t);
  }
  return out.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return (b.time ?? '').localeCompare(a.time ?? '');
  });
}

/**
 * The receipts that belong to one transaction row, oldest first.
 *
 * `entry_attachments` stores an attachment under its entry id, and
 * `projectState` remaps that to the entry's FIRST account-posting id so
 * `Attachment.transactionId` usually matches `Tx.id` (state.ts). A row that is
 * another leg of the same purchase (split tender), or an attachment whose entry
 * has no projected posting, only matches by entry id. So accept either.
 */
export function attachmentsForTx(
  attachments: readonly Attachment[],
  tx: { id: string; entryId?: string },
): Attachment[] {
  const entryId = tx.entryId;
  return attachments
    .filter((a) => a.transactionId === tx.id || (entryId != null && a.transactionId === entryId))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
}
