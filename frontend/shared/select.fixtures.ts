// shared/select.fixtures.ts — the deterministic parity oracle.
//
// Single source of truth for the Phase-1.0 selector parity fixtures. Consumed by
// `scripts/export-fixtures.ts`, which computes each case's `expected` by running
// the REAL web selector on `input` — so every emitted fixture is correct-by-
// construction against the web oracle, and the Swift port must reproduce it.
// (Phase 1.5 will also iterate CASES from shared/select.test.ts.)
//
// FIXED ids only — NO Math.random() — so the fixtures are deterministic.
import type { Tx } from '@/shared/types/transactions';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import type { AccountRow } from '@/shared/types/accounts';
import type { BudgetRow } from '@/shared/types/budgets';
import type { Holding } from '@/shared/types/holdings';

/** The Phase-1.0 selectors (see _CANONICAL_WEB_FACTS.md §E) + the Phase-1.5
 *  selectors as they are ported batch-by-batch. */
export type SelectorName =
  | 'accountBalance' | 'selectTransactions' | 'categorySpend'
  | 'budgetProgress' | 'cycleWindow' | 'budgetCycleHistory' | 'merchantStats' | 'anomalyScore'
  // Phase 1.5 — batch 1 (time series / deltas)
  | 'currentMonth' | 'prevMonth' | 'monthlySpending' | 'dailySpending'
  | 'monthlyCashflow' | 'topCategoryDeltas'
  // Phase 1.5 — batch 2 (aggregates / digest)
  | 'incomeCategoryFlow' | 'recentExpenses' | 'findDuplicate'
  | 'suggestCategory' | 'weeklyDigest'
  // Phase 1.5 — batch 3a (account / net worth)
  | 'netWorthByMonth' | 'netWorthExplained' | 'balanceSeries'
  | 'netWorthSeries' | 'netWorthByAccountType' | 'selectTransfers'
  // Phase 1.5 — batch 3b (forecasts)
  | 'monthForecast' | 'accountForecast'
  // Phase 1.5 — batch 4 (holdings / FX)
  | 'holdingsForAccount' | 'holdingValue' | 'holdingGainLoss'
  | 'holdingsValueForAccount' | 'investmentAccountTotal' | 'unrealizedFx'
  // shared/fx.ts — the display side's latest rate per currency
  | 'latestRateMap'
  // #885 — the kind readers that had no fixture: the what-if baseline, the
  // rules engine's conditions, and the insight cards (lib/insights.ts)
  | 'whatIfBaseline' | 'evaluateCondition' | 'generateInsights'
  // #904 — one row per purchase, the collapse every purchase-level reader uses
  | 'byPurchase';

/** One parity case. `input` is a NAMED-OBJECT (the selector's named args, per
 *  _CANONICAL_WEB_FACTS.md §E) — NOT a positional array. `expected` is NOT stored
 *  here: `scripts/export-fixtures.ts` computes it by running the real selector. */
export interface SelectorCase {
  /** Stable case slug, e.g. "under-budget" — used in the output filename. */
  name: string;
  selector: SelectorName;
  input: Record<string, unknown>;
}

// ---- deterministic builders (fixed ids; mirror shared/select.test.ts shapes) ----
const txOf = (over: Partial<Tx>): Tx => ({
  id: 'tx', merchant: 'm', category: 'food', amount: -10, account: 'a1',
  date: '2026-05-01', pending: false, ledgerId: 'personal', ...over,
});
const acctOf = (over: Partial<AccountRow>): AccountRow => ({
  id: 'a1', ledgerId: 'personal', name: 'Checking', type: 'cash',
  currency: 'USD', balance: 0, openingBalance: 0, openingBalanceBase: 0,
  groupId: null, groupName: null, includeInNetWorth: 1, isActive: true,
  color: null, sortOrder: 0, lastReconciledAt: null,
  lastReconciledBalance: null, archivedAt: null, ...over,
});
const budgetOf = (over: Partial<BudgetRow>): BudgetRow => ({
  id: 'b1', ledgerId: 'personal', groupId: null, name: 'Food',
  notes: null, icon: null, color: null,
  type: 'expense' as BudgetRow['type'], amount: 500, saved: 0, carryForward: 0,
  frequency: 'monthly', startDate: '2026-01-01', endDate: null, isRecurring: 1,
  rollover: 0, rolloverLimit: null, pendingAmount: null, lastRolledPeriod: null,
  accountIds: [], categoryIds: ['food'], warningPct: 80, ...over,
});
const schedOf = (over: Partial<ScheduledTemplate>): ScheduledTemplate => ({
  id: 'st1', name: 'Sched', type: 'expense', amount: -40, frequency: 'monthly',
  dayOfMonth: 25, accountId: 'a1', account: 'Checking', autoPost: 0,
  nextRun: '2026-01-25', lastRun: '', ...over,
});
const holdOf = (over: Partial<Holding>): Holding => ({
  id: 'h1', ledgerId: 'personal', accountId: 'a1', symbol: 'AAPL', name: null,
  shares: 10, costBasis: 1000, currency: 'USD', lastPrice: 120, lastPriceDate: null, notes: null, ...over,
});

// ── #885: the rows only iOS writes, as both projections hand them over ──
// A transfer between ledgers is two `kind: 'interledger'` entries, one per
// ledger, each one account leg against an equity leg the projection does not
// show (so no category). A grid purchase is one ordinary entry per card, tied
// by `groupId`. `interledgerLinkId` is web-only on `Tx` (iOS's decoder drops
// it), so it is here for the web side's shape, not compared.
const ilHalf = (id: string, ledgerId: string, account: string, amount: number, date: string, link: string): Tx =>
  txOf({ id: `${id}-p`, entryId: id, kind: 'interledger', merchant: 'Family · Joint', category: null,
    amount, account, date, ledgerId, interledgerLinkId: link, accountLegCount: 1 });
const gridRow = (id: string, group: string, account: string, category: string, amount: number, date: string, over: Partial<Tx> = {}): Tx =>
  txOf({ id: `${id}-p`, entryId: id, groupId: group, kind: 'expense', merchant: 'Market', category,
    amount, account, date, accountLegCount: 1, ...over });

/** One May for the `personal` ledger: pay, a plain Market purchase, a grid
 *  purchase of 100 (60 food on a1 + 40 transport on a2), a transfer out to
 *  the Family ledger (−100) and one in from it (+40), plus Family's side of
 *  the first, which every `personal` selector must leave alone. */
export const IOS_ROWS: Tx[] = [
  txOf({ id: 'pay-p', entryId: 'pay', kind: 'income', merchant: 'Pay', category: 'salary', amount: 500, date: '2026-05-01' }),
  txOf({ id: 'plain-p', entryId: 'plain', kind: 'expense', merchant: 'Market', category: 'food', amount: -30, date: '2026-05-04' }),
  ilHalf('il-out', 'personal', 'a1', -100, '2026-05-06', 'link1'),
  ilHalf('il-out-f', 'family', 'f1', 100, '2026-05-06', 'link1'),
  ilHalf('il-in', 'personal', 'a1', 40, '2026-05-12', 'link2'),
  gridRow('g1', 'grp1', 'a1', 'food', -60, '2026-05-13'),
  gridRow('g2', 'grp1', 'a2', 'transport', -40, '2026-05-13'),
];
export const IOS_ACCOUNTS = [acctOf({ id: 'a1', balance: 1000 }), acctOf({ id: 'a2', name: 'Card', balance: 500 })];
export const IOS_CATEGORIES = [
  { id: 'food', name: 'Food', color: '#ff0000' }, { id: 'transport', name: 'Transport', color: '#00ff00' },
  { id: 'salary', name: 'Salary', color: '#0000ff' }, { id: 'fun', name: 'Fun', color: '#ffff00' },
];

/** Insight inputs: a May whose Saturday (2026-05-16) holds a grid purchase
 *  split Food 60 / Transport 50, a Fun 20, and a 500 transfer out to another
 *  ledger; a pending grid purchase on the 20th; Food 15 on each other day.
 *  Saturday is 46% Food: the grid purchase counts once but keeps both its
 *  categories (#904). Booked on its first card's category it read 85%. */
export const INSIGHT_ROWS: Tx[] = [
  ...['2026-05-11', '2026-05-12', '2026-05-13', '2026-05-14', '2026-05-15', '2026-05-17'].map((date, i) =>
    txOf({ id: `d${i}-p`, entryId: `d${i}`, kind: 'expense', merchant: 'Cafe', category: 'food', amount: -15, date })),
  gridRow('s1', 'grp-sat', 'a1', 'food', -60, '2026-05-16'),
  gridRow('s2', 'grp-sat', 'a2', 'transport', -50, '2026-05-16'),
  txOf({ id: 'fun-p', entryId: 'fun', kind: 'expense', merchant: 'Cinema', category: 'fun', amount: -20, date: '2026-05-16' }),
  ilHalf('il-sat', 'personal', 'a1', -500, '2026-05-16', 'link-sat'),
  gridRow('q1', 'grp-pend', 'a1', 'food', -12, '2026-05-20', { pending: true }),
  gridRow('q2', 'grp-pend', 'a2', 'food', -8, '2026-05-20', { pending: true }),
];

// ── #904: grid purchases whose cards hold several categories ──
const share = (id: string, categoryId: string, amount: number) =>
  ({ id, categoryId, amount, amountBase: amount, description: null });

/** Two cards, each food 30 + transport 20: collapsed, food 60 + transport 40,
 *  one share per category — the same purchase as `SPLIT_PURCHASE`. */
export const GRID_2X2: Tx[] = [
  gridRow('k1', 'grp-2x2', 'a1', 'food', -50, '2026-05-13', { splits: [share('k1-f', 'food', -30), share('k1-t', 'transport', -20)] }),
  gridRow('k2', 'grp-2x2', 'a2', 'food', -50, '2026-05-13', { splits: [share('k2-f', 'food', -30), share('k2-t', 'transport', -20)] }),
];
/** One card, one entry, split food 60 / transport 40. */
export const SPLIT_PURCHASE: Tx[] = [
  txOf({ id: 'sp-p', entryId: 'sp', kind: 'expense', merchant: 'Market', category: 'food', amount: -100,
    date: '2026-05-13', accountLegCount: 1, splits: [share('sp-f', 'food', -60), share('sp-t', 'transport', -40)] }),
];
/** Card A food 30 + transport 35, card B food 35: food is 65 of 100, though
 *  the largest single piece (35) is a tie that transport reaches first. */
export const GRID_SPLIT_AND_SINGLE: Tx[] = [
  gridRow('r1', 'grp-r', 'a1', 'transport', -65, '2026-05-13', { splits: [share('r1-f', 'food', -30), share('r1-t', 'transport', -35)] }),
  gridRow('r2', 'grp-r', 'a2', 'food', -35, '2026-05-13'),
];
/** The smaller card first: food 40, then transport 60 — the purchase is
 *  mostly transport, whatever card came first. */
export const GRID_SMALLER_FIRST: Tx[] = [
  gridRow('v1', 'grp-v', 'a1', 'food', -40, '2026-05-13'),
  gridRow('v2', 'grp-v', 'a2', 'transport', -60, '2026-05-13'),
];

/** Thirteen grid purchases of two rows each: 26 rows, 13 purchases, none on a
 *  Sunday. The quietest-day card needs 25 expenses and a day at half the
 *  average; Sunday is at zero, so it fires exactly when it counts rows. */
const THIRTEEN_GRIDS: Tx[] = [1, 2, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15].map((day, i) => {
  const date = `2026-05-${String(day).padStart(2, '0')}`;
  return [
    gridRow(`m${i}a`, `grp-m${i}`, 'a1', 'food', -10, date),
    gridRow(`m${i}b`, `grp-m${i}`, 'a2', 'food', -10, date),
  ];
}).flat();

// ── #1052: refunds against spending budgets ──
const spend = (id: string, amount: number, date: string, over: Partial<Tx> = {}): Tx =>
  txOf({ id: `${id}-p`, entryId: id, kind: 'expense', merchant: 'Shop', amount: -amount, date, accountLegCount: 1, ...over });
const refund = (id: string, amount: number, date: string, over: Partial<Tx> = {}): Tx =>
  txOf({ id: `${id}-p`, entryId: id, kind: 'refund', merchant: 'Shop', amount, date, accountLegCount: 1, ...over });
const REFUND_CATEGORIES = [
  { id: 'food', parentId: null }, { id: 'coffee', parentId: 'food' }, { id: 'transport', parentId: null },
];
/** May on a 400 budget for food and what is under it. */
const refundCase = (name: string, txns: Tx[], over: Partial<BudgetRow> = {}): SelectorCase => ({
  name: `refund-${name}`, selector: 'budgetProgress',
  input: { budget: budgetOf({ amount: 400, ...over }), txns, today: '2026-05-20', categories: REFUND_CATEGORIES },
});

export const CASES: SelectorCase[] = [
  // ════════════ #885: interledger halves and grid purchases, every kind reader ════════════
  // How they count is the owner's decision (#904): an interledger half is not
  // cashflow, counts against no budget, is listed as a transfer between
  // ledgers and has its own net-worth bucket; a grid purchase counts once with
  // its categories split by amount.
  { name: 'ios-rows', selector: 'categorySpend', input: { txns: IOS_ROWS, ledgerId: 'personal' } },
  { name: 'ios-rows', selector: 'monthlySpending', input: { txns: IOS_ROWS, ledgerId: 'personal', endMonth: '2026-05', n: 2 } },
  { name: 'ios-rows', selector: 'dailySpending', input: { txns: IOS_ROWS, ledgerId: 'personal', endDate: '2026-05-13', n: 14 } },
  { name: 'ios-rows', selector: 'monthlyCashflow', input: { txns: IOS_ROWS, ledgerId: 'personal', endMonth: '2026-05', n: 2 } },
  { name: 'ios-rows', selector: 'netWorthByMonth',
    input: { txns: IOS_ROWS, accounts: IOS_ACCOUNTS, ledgerId: 'personal', endMonth: '2026-05', n: 2 } },
  { name: 'ios-rows', selector: 'netWorthExplained',
    input: { txns: IOS_ROWS, accounts: IOS_ACCOUNTS, ledgerId: 'personal', endMonth: '2026-05', n: 2 } },
  { name: 'ios-rows', selector: 'netWorthSeries', input: { txns: IOS_ROWS, accounts: IOS_ACCOUNTS, ledgerId: 'personal' } },
  { name: 'ios-rows', selector: 'balanceSeries', input: { txns: IOS_ROWS, accountId: 'a1', currentBalance: 1000 } },
  { name: 'ios-rows', selector: 'monthForecast',
    input: { txns: IOS_ROWS, scheduled: [], ledgerId: 'personal', month: '2026-05', today: '2026-05-15' } },
  { name: 'ios-rows', selector: 'incomeCategoryFlow',
    input: { txns: IOS_ROWS, categories: IOS_CATEGORIES, ledgerId: 'personal', month: '2026-05', topN: 6 } },
  // The grid purchase offers no chip, as a two-card purchase offers none (#904).
  { name: 'ios-rows', selector: 'recentExpenses', input: { txns: IOS_ROWS, ledgerId: 'personal', limit: 5 } },
  // The grid purchase totals 100 across a1 and a2: re-adding it on either card
  // is a duplicate — only when the rows group by `groupId`.
  { name: 'ios-rows-grid-by-total', selector: 'findDuplicate',
    input: { txns: IOS_ROWS, ledgerId: 'personal', draft: { merchant: 'Market', amount: -100, accountId: 'a2', date: '2026-05-14' } } },
  // An interledger half is neither expense nor income: never a duplicate.
  { name: 'ios-rows-interledger-not-a-match', selector: 'findDuplicate',
    input: { txns: IOS_ROWS, ledgerId: 'personal', draft: { merchant: 'Family · Joint', amount: -100, accountId: 'a1', date: '2026-05-06' } } },
  // Week of 05-11: the grid purchase is ONE expense of 100, and the biggest.
  { name: 'ios-rows', selector: 'weeklyDigest', input: { txns: IOS_ROWS, ledgerId: 'personal', anchor: '2026-05-18' } },
  // Market: the plain 30 and the grid purchase's 100 — two samples, not three.
  { name: 'ios-rows', selector: 'merchantStats', input: { txns: IOS_ROWS, ledgerId: 'personal' } },
  { name: 'ios-rows-interledger', selector: 'anomalyScore',
    input: { tx: IOS_ROWS[2], stats: { 'm:family · joint': { count: 5, mean: 4, std: 0.5 } } } },
  // The grid purchase is one purchase voting for each of its categories, as a
  // split purchase does: food 2 (plain + grid), transport 1.
  { name: 'ios-rows', selector: 'suggestCategory', input: { txns: IOS_ROWS, ledgerId: 'personal', description: 'Market' } },
  // Each of this ledger's interledger halves is listed, marked betweenLedgers;
  // Family's half is not.
  { name: 'ios-rows', selector: 'selectTransfers',
    input: { txns: [...IOS_ROWS,
      txOf({ id: 'tout', entryId: 'tg1', kind: 'transfer', account: 'a1', amount: -70, date: '2026-05-20', transferGroupId: 'tg1', accountLegCount: 2 }),
      txOf({ id: 'tin', entryId: 'tg1', kind: 'transfer', account: 'a2', amount: 70, date: '2026-05-20', transferGroupId: 'tg1', accountLegCount: 2 }),
    ], accounts: IOS_ACCOUNTS, ledgerId: 'personal' } },
  // An expense budget on a1 with no category: the transfer out is not spending.
  { name: 'ios-rows-account-expense', selector: 'budgetProgress',
    input: { budget: budgetOf({ amount: 500, accountIds: ['a1'], categoryIds: [] }), txns: IOS_ROWS, today: '2026-05-15', categories: [] } },
  // A one-shot goal on a1: the transfer in does not count toward it.
  { name: 'ios-rows-account-goal', selector: 'budgetProgress',
    input: { budget: budgetOf({ type: 'income' as BudgetRow['type'], isRecurring: 0, amount: 2000, saved: 100, accountIds: ['a1'], categoryIds: [] }),
      txns: IOS_ROWS, today: '2026-05-15', categories: [] } },
  { name: 'ios-rows-food', selector: 'budgetProgress',
    input: { budget: budgetOf({ amount: 500, categoryIds: ['food'] }), txns: IOS_ROWS, today: '2026-05-15', categories: [{ id: 'food', parentId: null }] } },
  { name: 'ios-rows-out', selector: 'selectTransactions', input: { txns: IOS_ROWS, opts: { ledgerId: 'personal', direction: 'out' } } },

  // ── byPurchase(txns): a grid purchase's categories, summed by category ──
  { name: 'grid-2x2', selector: 'byPurchase', input: { txns: GRID_2X2 } },
  { name: 'grid-split-and-single', selector: 'byPurchase', input: { txns: GRID_SPLIT_AND_SINGLE } },
  { name: 'grid-smaller-card-first', selector: 'byPurchase', input: { txns: GRID_SMALLER_FIRST } },
  // A 2×2 grid votes once per category, exactly as the same split purchase does.
  { name: 'grid-2x2', selector: 'suggestCategory', input: { txns: GRID_2X2, ledgerId: 'personal', description: 'Market' } },
  { name: 'split-purchase', selector: 'suggestCategory', input: { txns: SPLIT_PURCHASE, ledgerId: 'personal', description: 'Market' } },

  // ── whatIfBaseline(txns, ledgerId, anchorMonth, opts?) ──
  { name: 'ios-rows', selector: 'whatIfBaseline', input: { txns: IOS_ROWS, ledgerId: 'personal', anchorMonth: '2026-06' } },

  // ── evaluateCondition(tx, condition) — the rules engine's kind test ──
  { name: 'interledger-is-no-kind', selector: 'evaluateCondition',
    input: { tx: IOS_ROWS[2], condition: { field: 'kind', op: 'in', value: ['expense', 'income', 'transfer', 'refund', 'adjustment'] } } },
  { name: 'interledger-not-transfer', selector: 'evaluateCondition',
    input: { tx: IOS_ROWS[2], condition: { not: { field: 'kind', op: 'is', value: 'transfer' } } } },
  // A stored condition naming 'interledger' (the builder can't) matches it the
  // same way for `is` and `in`.
  { name: 'interledger-is-interledger', selector: 'evaluateCondition',
    input: { tx: IOS_ROWS[2], condition: { field: 'kind', op: 'is', value: 'interledger' } } },
  { name: 'interledger-in-interledger', selector: 'evaluateCondition',
    input: { tx: IOS_ROWS[2], condition: { field: 'kind', op: 'in', value: ['interledger'] } } },
  { name: 'grid-row-is-expense', selector: 'evaluateCondition',
    input: { tx: IOS_ROWS[5], condition: { field: 'kind', op: 'is', value: 'expense' } } },

  // ── generateInsights(ctx) — rendered to English; money as fixed 2-dp ──
  { name: 'ios-rows-saturday', selector: 'generateInsights',
    input: { txns: INSIGHT_ROWS, accounts: IOS_ACCOUNTS, categories: IOS_CATEGORIES, ledgerId: 'personal', month: '2026-05', today: '2026-05-31' } },
  { name: 'thirteen-grids', selector: 'generateInsights',
    input: { txns: THIRTEEN_GRIDS, accounts: IOS_ACCOUNTS, categories: IOS_CATEGORIES, ledgerId: 'personal', month: '2026-05', today: '2026-05-31' } },

  // ── accountBalance(accounts, accountId) ──
  { name: 'present', selector: 'accountBalance',
    input: { accounts: [acctOf({ id: 'a1', balance: 1234.56 }), acctOf({ id: 'a2', balance: 9 })], accountId: 'a1' } },
  { name: 'missing', selector: 'accountBalance',
    input: { accounts: [acctOf({ id: 'a1', balance: 100 })], accountId: 'zzz' } },

  // ── categorySpend(txns, ledgerId, month?) ──
  { name: 'sums-by-category', selector: 'categorySpend',
    input: { txns: [
      txOf({ id: 't1', category: 'food', amount: -10 }),
      txOf({ id: 't2', category: 'food', amount: -25 }),
      txOf({ id: 't3', category: 'transport', amount: -8 }),
      txOf({ id: 't4', category: 'food', amount: 50 }), // income — excluded
    ], ledgerId: 'personal' } },
  { name: 'empty', selector: 'categorySpend', input: { txns: [], ledgerId: 'personal' } },

  // ── cycleWindow(frequency, startDate, today, endDate?, isRecurring?) — UNTESTED on web ──
  { name: 'monthly-recurring', selector: 'cycleWindow',
    input: { frequency: 'monthly', startDate: '2026-01-01', today: '2026-05-15', isRecurring: 1 } },
  { name: 'weekly-recurring', selector: 'cycleWindow',
    input: { frequency: 'weekly', startDate: '2026-01-01', today: '2026-05-15', isRecurring: 1 } },
  { name: 'non-recurring', selector: 'cycleWindow',
    input: { frequency: 'monthly', startDate: '2026-05-01', today: '2026-05-15', endDate: '2026-05-31', isRecurring: 0 } },
  // A 31st anchor after short months: every period steps from the original
  // anchor (Jan 31 → Feb 28 → Mar 31), not by stepping the clamped date.
  { name: 'monthly-31st-anchor', selector: 'cycleWindow',
    input: { frequency: 'monthly', startDate: '2026-01-31', today: '2026-04-15', isRecurring: 1 } },

  // ── budgetCycleHistory(budget, txns, today, categories?, cycles?, currency?) ──
  { name: 'monthly-31st-anchor', selector: 'budgetCycleHistory',
    input: { budget: budgetOf({ id: 'b31', startDate: '2026-01-31', amount: 500 }),
      txns: [], today: '2026-04-15' } },

  // ── budgetProgress(budget, txns, today, categories?) — UNTESTED on web ──
  { name: 'under-budget', selector: 'budgetProgress',
    input: { budget: budgetOf({ amount: 500, categoryIds: ['food'] }),
      txns: [txOf({ id: 't1', category: 'food', amount: -120, date: '2026-05-03' }),
             txOf({ id: 't2', category: 'food', amount: -80, date: '2026-05-10' })],
      today: '2026-05-15', categories: [{ id: 'food', parentId: null }] } },
  { name: 'over-budget', selector: 'budgetProgress',
    input: { budget: budgetOf({ amount: 100, categoryIds: ['food'] }),
      txns: [txOf({ id: 't1', category: 'food', amount: -150, date: '2026-05-03' })],
      today: '2026-05-15', categories: [{ id: 'food', parentId: null }] } },

  // ── Refunds lower what a spending budget has used (#1052), in the period of
  //    the refund's own date and under the budget's own filters. ──
  refundCase('full', [spend('jacket', 300, '2026-05-03'), refund('back', 300, '2026-05-10')]),
  refundCase('partial', [spend('jacket', 300, '2026-05-03'), refund('back', 120.5, '2026-05-10')]),
  // Over the limit until the refund arrives.
  refundCase('brings-it-under', [spend('jacket', 450, '2026-05-03'), refund('back', 100, '2026-05-10')]),
  // The purchase was in April: May only sees the money coming back, −10 of 400.
  // −2.5% is a tie, rounded away from zero to −3 by both engines.
  refundCase('more-than-spent', [spend('jacket', 300, '2026-04-28'), spend('lunch', 20, '2026-05-02'), refund('back', 30, '2026-05-10')]),
  refundCase('pending', [spend('jacket', 300, '2026-05-03'), refund('back', 300, '2026-05-10', { pending: true })]),
  refundCase('in-a-subcategory', [spend('lunch', 50, '2026-05-03'), refund('beans', 15, '2026-05-10', { category: 'coffee' })]),
  // One refund that matches everything, and one that misses each filter in turn.
  refundCase('outside-the-filters', [
    spend('lunch', 100, '2026-05-03', { tags: ['work'], counterpartyId: 'c1' }),
    refund('hit', 10, '2026-05-10', { tags: ['work'], counterpartyId: 'c1' }),
    refund('category', 1, '2026-05-10', { category: 'transport', tags: ['work'], counterpartyId: 'c1' }),
    refund('account', 2, '2026-05-10', { account: 'a2', tags: ['work'], counterpartyId: 'c1' }),
    refund('tag', 3, '2026-05-10', { tags: ['home'], counterpartyId: 'c1' }),
    refund('merchant', 4, '2026-05-10', { tags: ['work'], counterpartyId: 'c2' }),
    refund('earlier', 5, '2026-04-30', { tags: ['work'], counterpartyId: 'c1' }),
    refund('ledger', 6, '2026-05-10', { tags: ['work'], counterpartyId: 'c1', ledgerId: 'family' }),
  ], { accountIds: ['a1'], tagIds: ['work'], counterpartyIds: ['c1'] }),
  // Only the food share of a split refund comes off.
  refundCase('split', [
    spend('market', 100, '2026-05-03', { splits: [share('m-f', 'food', -60), share('m-t', 'transport', -40)] }),
    refund('back', 50, '2026-05-10', { category: 'transport', splits: [share('b-f', 'food', 20), share('b-t', 'transport', 30)] }),
  ]),
  // Paid from two accounts and refunded to both: a budget on one of them counts
  // that account's share of each.
  refundCase('two-accounts', [
    spend('sofa-1', 60, '2026-05-03', { entryId: 'sofa', accountLegCount: 2 }),
    spend('sofa-2', 40, '2026-05-03', { entryId: 'sofa', accountLegCount: 2, account: 'a2' }),
    refund('back-1', 15, '2026-05-10', { entryId: 'back', accountLegCount: 2 }),
    refund('back-2', 10, '2026-05-10', { entryId: 'back', accountLegCount: 2, account: 'a2' }),
  ], { accountIds: ['a1'] }),
  // ¥3,000 back on a dollar ledger counts as the $19.50 it is worth there.
  refundCase('foreign-currency', [
    spend('ramen', 39, '2026-05-03', { currency: 'JPY', nativeAmount: -6000 }),
    refund('back', 19.5, '2026-05-10', { currency: 'JPY', nativeAmount: 3000 }),
  ]),
  // Money in that is not a refund still changes nothing.
  refundCase('income-is-not-one', [spend('lunch', 50, '2026-05-03'), refund('gift', 20, '2026-05-10', { kind: 'income' })]),
  // An income budget is not changed: money in still adds.
  refundCase('income-budget', [refund('pay', 500, '2026-05-01', { kind: 'income' }), refund('back', 20, '2026-05-10')],
    { type: 'income' as BudgetRow['type'], amount: 1000 }),
  // Bought in March and returned in April: March keeps the 300 it spent, and
  // April is 300 less than its own 40.
  { name: 'refund-in-a-later-period', selector: 'budgetCycleHistory',
    input: { budget: budgetOf({ amount: 100, startDate: '2026-02-01', carryForward: 25 }),
      txns: [spend('jacket', 300, '2026-03-28'), spend('lunch', 40, '2026-04-02'), refund('back', 300, '2026-04-03'),
        // Over the limit but for the refund in the same period.
        spend('shoes', 130, '2026-05-03'), refund('shoes-back', 30, '2026-05-10')],
      today: '2026-05-20', categories: REFUND_CATEGORIES } },

  // ── selectTransactions(txns, opts) ──
  { name: 'direction-out', selector: 'selectTransactions',
    input: { txns: [txOf({ id: 't1', amount: -10 }), txOf({ id: 't2', amount: 50 })],
      opts: { ledgerId: 'personal', direction: 'out' } } },
  { name: 'by-account', selector: 'selectTransactions',
    input: { txns: [txOf({ id: 't1', account: 'a1' }), txOf({ id: 't2', account: 'a2' })],
      opts: { ledgerId: 'personal', accountId: 'a1' } } },

  // ── merchantStats(txns, ledgerId) → Map<string, MerchantStats> ──
  { name: 'two-merchants', selector: 'merchantStats',
    input: { txns: [
      txOf({ id: 't1', merchant: 'Coffee', amount: -4 }),
      txOf({ id: 't2', merchant: 'Coffee', amount: -5 }),
      txOf({ id: 't3', merchant: 'Coffee', amount: -6 }),
      txOf({ id: 't4', merchant: 'Gas', amount: -40 }),
    ], ledgerId: 'personal' } },

  // A purchase paid from TWO accounts: one entry, two rows. Counted per row it is
  // two spends of 60 and 40; counted per purchase it is one of 100. Without a case
  // like this the fix is invisible to the oracle — every other case is single-leg,
  // so both implementations agree whatever they do.
  { name: 'split-tender', selector: 'merchantStats',
    input: { txns: [
      txOf({ id: 't1', merchant: 'Market', amount: -50, entryId: 'e1' }),
      txOf({ id: 't2', merchant: 'Market', amount: -70, entryId: 'e2' }),
      txOf({ id: 't3', merchant: 'Market', amount: -60, account: 'a1', entryId: 'e3' }),
      txOf({ id: 't4', merchant: 'Market', amount: -40, account: 'a2', entryId: 'e3' }),
    ], ledgerId: 'personal' } },

  // ── anomalyScore(tx, stats, opts?) — `stats` authored as a plain object; the
  //    generator rebuilds it into a Map<string, MerchantStats> before calling. ──
  // `stats` keys are the selector's merchant key = `m:<lowercased merchant>`
  // (verified against the merchantStats fixture output).
  { name: 'is-anomaly', selector: 'anomalyScore',
    input: { tx: txOf({ id: 't1', merchant: 'Coffee', amount: -40 }),
      stats: { 'm:coffee': { count: 5, mean: 4, std: 0.5 } } } },
  { name: 'not-anomaly', selector: 'anomalyScore',
    input: { tx: txOf({ id: 't1', merchant: 'Coffee', amount: -5 }),
      stats: { 'm:coffee': { count: 5, mean: 4, std: 0.5 } } } },

  // ════════════ Phase 1.5 — batch 1: time series / deltas ════════════

  // ── currentMonth(txns, ledgerId?) → "YYYY-MM" (latest tx month) ──
  { name: 'latest-month', selector: 'currentMonth',
    input: { txns: [txOf({ id: 't1', date: '2026-04-10' }), txOf({ id: 't2', date: '2026-05-20' })],
      ledgerId: 'personal' } },

  // ── prevMonth(month) → "YYYY-MM" (incl. year rollover) ──
  { name: 'mid-year', selector: 'prevMonth', input: { month: '2026-03' } },
  { name: 'year-rollover', selector: 'prevMonth', input: { month: '2026-01' } },

  // ── monthlySpending(txns, ledgerId, endMonth, n) → [{m,v}] (oldest first) ──
  { name: 'three-months', selector: 'monthlySpending',
    input: { txns: [
      txOf({ id: 't1', category: 'food', amount: -10, date: '2026-03-05' }),
      txOf({ id: 't2', category: 'food', amount: -25, date: '2026-04-10' }),
      txOf({ id: 't3', category: 'transport', amount: -8, date: '2026-05-15' }),
      txOf({ id: 't4', category: 'food', amount: 50, date: '2026-05-01' }),  // income — excluded
    ], ledgerId: 'personal', endMonth: '2026-05', n: 3 } },

  // ── dailySpending(txns, ledgerId, endDate, n) → [{date,value}] (oldest first) ──
  { name: 'three-days', selector: 'dailySpending',
    input: { txns: [
      txOf({ id: 't1', amount: -10, date: '2026-05-01' }),
      txOf({ id: 't2', amount: -5, date: '2026-05-03' }),
      txOf({ id: 't3', amount: -7, date: '2026-05-03' }),
    ], ledgerId: 'personal', endDate: '2026-05-03', n: 3 } },

  // ── monthlyCashflow(txns, ledgerId, endMonth, n) → [{m,inc,exp}] ──
  { name: 'two-months', selector: 'monthlyCashflow',
    input: { txns: [
      txOf({ id: 't1', amount: 200, date: '2026-04-01' }),   // income
      txOf({ id: 't2', amount: -30, date: '2026-04-12' }),   // expense
      txOf({ id: 't3', amount: -45, date: '2026-05-08' }),   // expense
    ], ledgerId: 'personal', endMonth: '2026-05', n: 2 } },

  // ── topCategoryDeltas(txns, ledgerId, curMonth, categories, count) → [{name,a,b,d}] ──
  // Distinct abs-deltas (transport 50, food 20) so the ordering is unambiguous.
  { name: 'mom-deltas', selector: 'topCategoryDeltas',
    input: { txns: [
      txOf({ id: 't1', category: 'food', amount: -100, date: '2026-04-10' }),
      txOf({ id: 't2', category: 'food', amount: -120, date: '2026-05-10' }),
      txOf({ id: 't3', category: 'transport', amount: -50, date: '2026-05-12' }),
    ], ledgerId: 'personal', curMonth: '2026-05',
      categories: [{ id: 'food', name: 'Food' }, { id: 'transport', name: 'Transport' }], count: 5 } },

  // ════════════ Phase 1.5 — batch 2: aggregates / digest ════════════

  // ── incomeCategoryFlow(txns, categories, ledgerId, month, topN?) → IncomeFlow ──
  { name: 'income-vs-spend', selector: 'incomeCategoryFlow',
    input: { txns: [
      txOf({ id: 't1', amount: 500, date: '2026-05-01' }),                       // income
      txOf({ id: 't2', category: 'food', amount: -100, date: '2026-05-05' }),
      txOf({ id: 't3', category: 'transport', amount: -60, date: '2026-05-10' }),
    ], categories: [{ id: 'food', name: 'Food', color: '#ff0000' },
                    { id: 'transport', name: 'Transport', color: '#00ff00' }],
      ledgerId: 'personal', month: '2026-05', topN: 6 } },

  // ── recentExpenses(txns, ledgerId, limit?) → [RecentExpense] (most-recent first) ──
  { name: 'dedup-recent', selector: 'recentExpenses',
    input: { txns: [
      txOf({ id: 't1', merchant: 'Coffee', category: 'food', amount: -10, account: 'a1', date: '2026-05-03', time: '08:00' }),
      txOf({ id: 't2', merchant: 'Gas', category: 'transport', amount: -20, account: 'a1', date: '2026-05-05', time: '12:00' }),
    ], ledgerId: 'personal', limit: 5 } },

  // A split purchase offers no Watch shortcut: quick-add can only write a
  // single-card transaction, so a two-card purchase cannot be repeated in one tap.
  { name: 'split-tender-omitted', selector: 'recentExpenses',
    input: { txns: [
      txOf({ id: 's1', merchant: 'Market', category: 'food', amount: -60, account: 'a1', date: '2026-05-05', time: '10:00', entryId: 'e1', accountLegCount: 2 }),
      txOf({ id: 's2', merchant: 'Market', category: 'food', amount: -40, account: 'a2', date: '2026-05-05', time: '10:00', entryId: 'e1', accountLegCount: 2 }),
      txOf({ id: 's3', merchant: 'Coffee', category: 'food', amount: -4, account: 'a1', date: '2026-05-04', time: '09:00', entryId: 'e2', accountLegCount: 1 }),
    ], ledgerId: 'personal', limit: 5 } },

  // ── findDuplicate(txns, ledgerId, draft) → DuplicateMatch | null ──
  { name: 'near-match', selector: 'findDuplicate',
    input: { txns: [txOf({ id: 'tdup', merchant: 'Coffee', amount: -4.5, account: 'a1', date: '2026-05-09' })],
      ledgerId: 'personal',
      draft: { merchant: 'Coffee', amount: -4.5, accountId: 'a1', date: '2026-05-10' } } },
  { name: 'no-match', selector: 'findDuplicate',
    input: { txns: [txOf({ id: 'tx1', merchant: 'Coffee', amount: -4.5, account: 'a1', date: '2026-05-09' })],
      ledgerId: 'personal',
      draft: { merchant: 'Zzz', amount: -9.9, accountId: 'a1', date: '2026-05-10' } } },

  // Re-adding a 100 purchase that already exists as 60 + 40. Matching row-by-row
  // finds neither a 100 row nor a single card the purchase is "on", so no warning
  // fired at all — the check has to compare the purchase total against the SET of
  // paying cards. Drafted on the second card, which is the harder half.
  { name: 'split-tender-by-total', selector: 'findDuplicate',
    input: { txns: [
      txOf({ id: 'd1', merchant: 'Market', amount: -60, account: 'a1', date: '2026-05-09', entryId: 'e1' }),
      txOf({ id: 'd2', merchant: 'Market', amount: -40, account: 'a2', date: '2026-05-09', entryId: 'e1' }),
    ], ledgerId: 'personal',
      draft: { merchant: 'Market', amount: -100, accountId: 'a2', date: '2026-05-10' } } },
  // …and one leg's amount is NOT the purchase, so it must not match.
  { name: 'split-tender-leg-is-not-a-match', selector: 'findDuplicate',
    input: { txns: [
      txOf({ id: 'd1', merchant: 'Market', amount: -60, account: 'a1', date: '2026-05-09', entryId: 'e1' }),
      txOf({ id: 'd2', merchant: 'Market', amount: -40, account: 'a2', date: '2026-05-09', entryId: 'e1' }),
    ], ledgerId: 'personal',
      draft: { merchant: 'Market', amount: -60, accountId: 'a1', date: '2026-05-10' } } },

  // ── suggestCategory(txns, ledgerId, description, counterpartyId?, opts?) → CategorySuggestion | null ──
  { name: 'by-merchant', selector: 'suggestCategory',
    input: { txns: [
      txOf({ id: 't1', merchant: 'Coffee', category: 'food', amount: -4 }),
      txOf({ id: 't2', merchant: 'Coffee', category: 'food', amount: -5 }),
    ], ledgerId: 'personal', description: 'Coffee' } },

  // A habitually-split merchant otherwise gets double weight: the split purchase
  // votes twice for 'food' and the ordinary one once for 'shopping', turning a
  // genuine tie into a 2:1 win.
  { name: 'split-tender-votes-once', selector: 'suggestCategory',
    input: { txns: [
      txOf({ id: 'v1', merchant: 'Market', category: 'food', amount: -60, account: 'a1', entryId: 'e1' }),
      txOf({ id: 'v2', merchant: 'Market', category: 'food', amount: -40, account: 'a2', entryId: 'e1' }),
      txOf({ id: 'v3', merchant: 'Market', category: 'shopping', amount: -50, account: 'a1', entryId: 'e2' }),
    ], ledgerId: 'personal', description: 'Market' } },

  // ── weeklyDigest(txns, ledgerId, anchor) → WeeklyDigest | null ──
  // anchor 2026-05-18 is a Monday → reported week is Mon 05-11 … Sun 05-17.
  // Distinct this-week category totals (shopping 80 > food 50 > transport 30).
  { name: 'full-recap', selector: 'weeklyDigest',
    input: { txns: [
      txOf({ id: 'w1', category: 'food', amount: -50, date: '2026-05-12' }),       // this week
      txOf({ id: 'w2', category: 'transport', amount: -30, date: '2026-05-13' }),   // this week
      txOf({ id: 'w3', amount: 200, date: '2026-05-14' }),                          // this week income
      txOf({ id: 'w4', category: 'shopping', amount: -80, date: '2026-05-15' }),    // this week (biggest)
      txOf({ id: 'p1', category: 'food', amount: -100, date: '2026-05-06' }),       // prev week
      txOf({ id: 'a1', category: 'food', amount: -60, date: '2026-03-10' }),        // avg window
    ], ledgerId: 'personal', anchor: '2026-05-18' } },

  // The adversarial "biggest" case. A 200 purchase paid 120 + 80 against an
  // unsplit 150: each leg ALONE loses to 150, so ranked per row the smaller
  // purchase wins. Only a purchase-sized comparison gets it right — and txCount
  // must read 2, not 3.
  { name: 'split-tender-biggest', selector: 'weeklyDigest',
    input: { txns: [
      txOf({ id: 'b1', merchant: 'Market', category: 'food', amount: -120, account: 'a1', date: '2026-05-12', entryId: 'e1' }),
      txOf({ id: 'b2', merchant: 'Market', category: 'food', amount: -80, account: 'a2', date: '2026-05-12', entryId: 'e1' }),
      txOf({ id: 'b3', merchant: 'Sofa', category: 'shopping', amount: -150, account: 'a1', date: '2026-05-13', entryId: 'e2' }),
    ], ledgerId: 'personal', anchor: '2026-05-18' } },

  // ════════════ Phase 1.5 — batch 3a: account / net worth ════════════

  // ── netWorthByMonth(txns, accounts, ledgerId, endMonth, n) → [{m,v}] ──
  { name: 'three-months', selector: 'netWorthByMonth',
    input: { txns: [
      txOf({ id: 't1', amount: -100, date: '2026-04-15' }),
      txOf({ id: 't2', amount: -50, date: '2026-05-10' }),
    ], accounts: [acctOf({ id: 'a1', balance: 1000 })],
      ledgerId: 'personal', endMonth: '2026-05', n: 3 } },

  // ── netWorthExplained(txns, accounts, ledgerId, endMonth, n) → [{m,income,expense,adjustment,fx,net}] ──
  { name: 'income-expense-refund', selector: 'netWorthExplained',
    input: { txns: [
      txOf({ id: 't1', kind: 'income', amount: 500, date: '2026-04-05' }),
      txOf({ id: 't2', kind: 'expense', amount: -100, date: '2026-04-10' }),
      txOf({ id: 't3', kind: 'expense', amount: -50, date: '2026-05-08' }),
      txOf({ id: 't4', kind: 'refund', amount: 20, date: '2026-05-12' }),
    ], accounts: [acctOf({ id: 'a1', balance: 1000 })],
      ledgerId: 'personal', endMonth: '2026-05', n: 2 } },

  // ── balanceSeries(txns, accountId, currentBalance) → [number] ──
  { name: 'two-txns', selector: 'balanceSeries',
    input: { txns: [
      txOf({ id: 't1', account: 'a1', amount: -10, date: '2026-05-01' }),
      txOf({ id: 't2', account: 'a1', amount: -20, date: '2026-05-03' }),
    ], accountId: 'a1', currentBalance: 100 } },

  // ── netWorthSeries(txns, accounts, ledgerId) → [number] ──
  { name: 'series', selector: 'netWorthSeries',
    input: { txns: [
      txOf({ id: 't1', amount: -100, date: '2026-04-15' }),
      txOf({ id: 't2', amount: -50, date: '2026-05-10' }),
    ], accounts: [acctOf({ id: 'a1', balance: 1000 })], ledgerId: 'personal' } },

  // ── netWorthByAccountType(accounts, ledgerId) → [{type,balance}] (6 canonical types) ──
  { name: 'by-type', selector: 'netWorthByAccountType',
    input: { accounts: [
      acctOf({ id: 'a1', type: 'cash', balance: 1000 }),
      acctOf({ id: 'a2', type: 'savings', balance: 500 }),
      acctOf({ id: 'a3', type: 'credit_card', balance: -200 }),
    ], ledgerId: 'personal' } },

  // ── selectTransfers(txns, accounts, ledgerId) → [Transfer] ──
  { name: 'one-transfer', selector: 'selectTransfers',
    input: { txns: [
      txOf({ id: 'tout', account: 'a1', amount: -100, date: '2026-05-10', transferGroupId: 'tg1' }),
      txOf({ id: 'tin', account: 'a2', amount: 100, date: '2026-05-10', transferGroupId: 'tg1' }),
    ], accounts: [acctOf({ id: 'a1', name: 'Checking' }), acctOf({ id: 'a2', name: 'Savings' })],
      ledgerId: 'personal' } },

  // ════════════ Phase 1.5 — batch 3b: forecasts ════════════

  // ── monthForecast(txns, scheduled, ledgerId, month, today) → MonthForecast | null ──
  { name: 'mtd-plus-scheduled', selector: 'monthForecast',
    input: { txns: [
      txOf({ id: 't1', amount: -100, date: '2026-05-05' }),
      txOf({ id: 't2', amount: -50, date: '2026-05-10' }),
      txOf({ id: 't3', amount: -30, date: '2026-05-20' }),                       // future — excluded
    ], scheduled: [
      schedOf({ id: 's1', type: 'expense', frequency: 'monthly', amount: -40, dayOfMonth: 25 }),  // after today
      schedOf({ id: 's2', type: 'expense', frequency: 'monthly', amount: -99, dayOfMonth: 10 }),  // before today — excluded
    ], ledgerId: 'personal', month: '2026-05', today: '2026-05-15' } },
  // The rest of June from the 10th: rent paid early on the 5th (in "spent", not
  // owed again), a bill waiting in To confirm (owed), a day-31 bill (the 30th) and
  // a weekly one (12th, 19th, 26th). 110 still to come; it used to read 900.
  { name: 'posted-pending-day31-weekly', selector: 'monthForecast',
    input: { txns: [
      txOf({ id: 't1', amount: -900, date: '2026-06-05', sourceTemplateId: 's1', occurrenceDate: '2026-06-25' }),
      txOf({ id: 't2', amount: -50, date: '2026-06-05', pending: true, sourceTemplateId: 's2', occurrenceDate: '2026-06-05' }),
    ], scheduled: [
      schedOf({ id: 's1', amount: -900, dayOfMonth: 25, startDate: '2026-01-25' }),
      schedOf({ id: 's2', amount: -50, dayOfMonth: 5, startDate: '2026-01-05' }),
      schedOf({ id: 's3', amount: -30, dayOfMonth: 31, startDate: '2026-01-31' }),
      schedOf({ id: 's4', amount: -10, frequency: 'weekly', weekDay: 5, startDate: '2026-01-02' }),
    ], ledgerId: 'personal', month: '2026-06', today: '2026-06-10' } },

  // ── accountForecast(account, scheduled, today, horizonDays) → AccountForecast ──
  { name: 'one-monthly-expense', selector: 'accountForecast',
    input: { account: acctOf({ id: 'a1', balance: 1000, currency: 'USD' }),
      scheduled: [schedOf({ id: 'st1', name: 'Rent', type: 'expense', amount: -100,
        frequency: 'monthly', dayOfMonth: 20, accountId: 'a1', startDate: '2026-01-20', nextRun: '2026-01-20' })],
      today: '2026-05-15', horizonDays: 30 } },

  // ════════════ Phase 1.5 — batch 4: holdings / FX ════════════

  // ── holdingsForAccount(holdings, accountId) → [Holding] ──
  { name: 'filter-by-account', selector: 'holdingsForAccount',
    input: { holdings: [holdOf({ id: 'h1', accountId: 'a1' }), holdOf({ id: 'h2', accountId: 'a2' })],
      accountId: 'a1' } },

  // ── holdingValue(h) → number | null ──
  { name: 'priced', selector: 'holdingValue', input: { h: holdOf({ shares: 10, lastPrice: 120 }) } },
  { name: 'no-price', selector: 'holdingValue', input: { h: holdOf({ lastPrice: null }) } },

  // ── holdingGainLoss(h) → number | null ──
  { name: 'gain', selector: 'holdingGainLoss', input: { h: holdOf({ shares: 10, lastPrice: 120, costBasis: 1000 }) } },

  // ── holdingsValueForAccount(holdings, accountId) → number (unpriced → cost basis) ──
  { name: 'sum-with-fallback', selector: 'holdingsValueForAccount',
    input: { holdings: [holdOf({ id: 'h1', accountId: 'a1', shares: 10, lastPrice: 120 }),
                        holdOf({ id: 'h2', accountId: 'a1', lastPrice: null, costBasis: 500 })],
      accountId: 'a1' } },

  // ── investmentAccountTotal(account, holdings) → number ──
  { name: 'investment', selector: 'investmentAccountTotal',
    input: { account: acctOf({ id: 'a1', type: 'investment', balance: 5000 }),
      holdings: [holdOf({ accountId: 'a1', shares: 10, lastPrice: 120 })] } },
  { name: 'non-investment', selector: 'investmentAccountTotal',
    input: { account: acctOf({ id: 'a1', type: 'cash', balance: 5000 }),
      holdings: [holdOf({ accountId: 'a1', shares: 10, lastPrice: 120 })] } },

  // ── unrealizedFx(account, txns, toBase) → number (identity toBase) ──
  { name: 'cost-vs-current', selector: 'unrealizedFx',
    input: { account: acctOf({ id: 'a1', ledgerId: 'personal', currency: 'USD', balance: 1000, openingBalanceBase: 200 }),
      txns: [txOf({ id: 't1', account: 'a1', amount: 300 }), txOf({ id: 't2', account: 'a1', amount: 400 })] } },

  // ── latestRateMap(rates) → { currency: USD per unit } ──
  // 'derived' rows are skipped, as the write path's lookup skips them: KRW reads
  // its corrected manual rate under a newer copy of the mistyped one, and THB, with
  // only a derived 1.0 copy, has no rate at all.
  { name: 'skips-derived', selector: 'latestRateMap',
    input: { rates: [
      { date: '2026-05-13', currency: 'EUR', rate: 1.08, source: 'ECB' },
      { date: '2026-05-20', currency: 'EUR', rate: 1.09, source: 'ECB' },
      { date: '2026-05-10', currency: 'KRW', rate: 0.00073, source: 'manual' },
      { date: '2026-05-20', currency: 'KRW', rate: 0.0073, source: 'derived' },
      { date: '2026-05-14', currency: 'THB', rate: 1, source: 'derived' },
      { date: '2026-05-15', currency: 'JPY', rate: 0.0064, source: null },
    ] } },

  // ── #934: summary figures keep the currency's own decimals ──
  // The web oracle computes each `expected`, so these pin the SWIFT port to
  // the web's rounding: three decimals for the dinar, none for the yen.
  { name: 'dinar-point-keeps-the-fils', selector: 'netWorthByMonth',
    input: { txns: [], accounts: [acctOf({ id: 'a1', currency: 'BHD', balance: 1000.1234 })],
      ledgerId: 'personal', endMonth: '2026-05', n: 1, currency: 'BHD' } },
  { name: 'yen-point-is-whole', selector: 'netWorthByMonth',
    input: { txns: [], accounts: [acctOf({ id: 'a1', currency: 'JPY', balance: 1000.6 })],
      ledgerId: 'personal', endMonth: '2026-05', n: 1, currency: 'JPY' } },
  { name: 'dinar-net-and-fx-keep-the-fils', selector: 'netWorthExplained',
    input: { txns: [
        txOf({ id: 't1', kind: 'expense', amount: -0.002, date: '2026-05-10' }),
        txOf({ id: 't2', kind: 'transfer', amount: -0.001, date: '2026-05-11' }),
      ], accounts: [acctOf({ id: 'a1', currency: 'BHD', balance: 1000.006 })],
      ledgerId: 'personal', endMonth: '2026-05', n: 1, currency: 'BHD' } },
  { name: 'dinar-by-type', selector: 'netWorthByAccountType',
    input: { accounts: [acctOf({ id: 'a1', type: 'cash', currency: 'BHD', balance: 100.1234 })],
      ledgerId: 'personal', currency: 'BHD' } },
  { name: 'yen-by-type', selector: 'netWorthByAccountType',
    input: { accounts: [acctOf({ id: 'a1', type: 'cash', currency: 'JPY', balance: 100.6 })],
      ledgerId: 'personal', currency: 'JPY' } },
  { name: 'dinar-run-rate-keeps-the-fils', selector: 'monthForecast',
    input: { txns: [txOf({ id: 't1', amount: -1, date: '2026-05-02' })], scheduled: [],
      ledgerId: 'personal', month: '2026-05', today: '2026-05-03', currency: 'BHD' } },
  { name: 'yen-run-rate-is-whole', selector: 'monthForecast',
    input: { txns: [txOf({ id: 't1', amount: -1, date: '2026-05-02' })], scheduled: [],
      ledgerId: 'personal', month: '2026-05', today: '2026-05-03', currency: 'JPY' } },
  { name: 'dinar-budget-keeps-the-fils', selector: 'budgetProgress',
    input: { budget: budgetOf({ amount: 1.234, categoryIds: ['food'] }),
      txns: [txOf({ id: 't1', category: 'food', amount: -1.234, date: '2026-05-03' })],
      today: '2026-05-15', categories: [{ id: 'food', parentId: null }], currency: 'BHD' } },
  { name: 'yen-budget-is-whole', selector: 'budgetProgress',
    input: { budget: budgetOf({ amount: 1000.4, categoryIds: ['food'] }),
      txns: [txOf({ id: 't1', category: 'food', amount: -333, date: '2026-05-03' })],
      today: '2026-05-15', categories: [{ id: 'food', parentId: null }], currency: 'JPY' } },
  { name: 'dinar-value', selector: 'holdingValue',
    input: { h: holdOf({ currency: 'BHD', shares: 1, lastPrice: 1.234 }) } },
  { name: 'dinar-gain', selector: 'holdingGainLoss',
    input: { h: holdOf({ currency: 'BHD', shares: 1, costBasis: 0.0004, lastPrice: 1.234 }) } },
  { name: 'dinar-total-keeps-the-fils', selector: 'holdingsValueForAccount',
    input: { holdings: [holdOf({ id: 'h1', accountId: 'a1', currency: 'BHD', shares: 1, lastPrice: 1.234, costBasis: 0.0004 })],
      accountId: 'a1', currency: 'BHD' } },
  { name: 'dinar-fx-keeps-the-fils', selector: 'unrealizedFx',
    input: { account: acctOf({ id: 'a1', ledgerId: 'personal', currency: 'USD', balance: 1000.1234, openingBalanceBase: 900.001 }),
      txns: [txOf({ id: 't1', account: 'a1', amount: 100.001 })], currency: 'BHD' } },
];
