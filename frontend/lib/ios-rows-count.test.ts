// How transfers between ledgers and grid purchases count in totals (#904). Each
// test is one of the owner's decisions, run on the rows the parity fixtures use
// (shared/select.fixtures.ts), so the web side of each fixture is pinned here too.
//
// The `personal` May: pay 500, a plain Market 30 (food), a grid purchase of 100
// (60 food on a1 + 40 transport on a2), a transfer out to the Family ledger
// (−100 on a1) and one in from it (+40 on a1), plus Family's own half.

import { test, expect, describe } from 'bun:test';
import {
  monthlyCashflow, budgetProgress, selectTransfers, netWorthExplained,
  weeklyDigest, suggestCategory, byPurchase, recentExpenses,
} from '@/shared/select';
import { generateInsights } from '@/lib/insights';
import {
  IOS_ROWS, IOS_ACCOUNTS, IOS_CATEGORIES, INSIGHT_ROWS,
  GRID_2X2, SPLIT_PURCHASE, GRID_SPLIT_AND_SINGLE, GRID_SMALLER_FIRST,
} from '@/shared/select.fixtures';
import type { BudgetRow } from '@/shared/types/budgets';
import type { Tx } from '@/shared/types/transactions';

const budget = (over: Partial<BudgetRow>): BudgetRow => ({
  id: 'b1', ledgerId: 'personal', groupId: null, name: 'B', notes: null, icon: null, color: null,
  type: 'expense', amount: 500, saved: 0, carryForward: 0, frequency: 'monthly',
  startDate: '2026-01-01', endDate: null, isRecurring: 1, rollover: 0, rolloverLimit: null,
  pendingAmount: null, lastRolledPeriod: null, accountIds: [], categoryIds: [], warningPct: 80, ...over,
});

describe('1. cashflow', () => {
  test('a transfer between ledgers is neither income nor expense', () => {
    const may = monthlyCashflow(IOS_ROWS, 'personal', '2026-05', 1)[0];
    expect(may).toEqual({ m: 'May', inc: 500, exp: 130 }); // 30 + the grid's 100
  });
});

describe('2. budgets', () => {
  test('an expense budget on the account ignores the transfer out', () => {
    const p = budgetProgress(budget({ accountIds: ['a1'] }), IOS_ROWS, '2026-05-15');
    expect(p.used).toBe(90); // 30 + the grid's 60 on a1
  });

  test('an income goal on the account ignores the transfer in', () => {
    const p = budgetProgress(
      budget({ type: 'income' as BudgetRow['type'], isRecurring: 0, amount: 2000, saved: 100, accountIds: ['a1'] }),
      IOS_ROWS, '2026-05-15');
    expect(p.used).toBe(600); // saved 100 + pay 500
  });
});

describe('3. transfers list', () => {
  test("lists this ledger's halves, marked as between ledgers, and not the other ledger's", () => {
    const list = selectTransfers(IOS_ROWS, IOS_ACCOUNTS, 'personal');
    expect(list).toEqual([
      { id: 'il-in', date: '2026-05-12', time: null, amount: 40, toAmount: 40, fromCurrency: 'USD', toCurrency: 'USD',
        fromAccountId: null, toAccountId: 'a1', fromName: 'Family · Joint', toName: 'Checking', note: null,
        betweenLedgers: true },
      { id: 'il-out', date: '2026-05-06', time: null, amount: 100, toAmount: 100, fromCurrency: 'USD', toCurrency: 'USD',
        fromAccountId: 'a1', toAccountId: null, fromName: 'Checking', toName: 'Family · Joint', note: null,
        betweenLedgers: true },
    ]);
  });

  test('an ordinary transfer is not marked', () => {
    const rows: Tx[] = [
      { id: 'o', entryId: 'tg', merchant: 'm', category: null, amount: -5, account: 'a1', date: '2026-05-01', ledgerId: 'personal', kind: 'transfer', transferGroupId: 'tg' },
      { id: 'i', entryId: 'tg', merchant: 'm', category: null, amount: 5, account: 'a2', date: '2026-05-01', ledgerId: 'personal', kind: 'transfer', transferGroupId: 'tg' },
    ];
    expect(selectTransfers(rows, IOS_ACCOUNTS, 'personal')[0]).not.toHaveProperty('betweenLedgers');
  });
});

describe('4. net worth explained', () => {
  test('a transfer between ledgers has its own bucket, not FX', () => {
    const may = netWorthExplained(IOS_ROWS, IOS_ACCOUNTS, 'personal', '2026-05', 1)[0];
    expect(may).toEqual({ m: '2026-05', income: 500, expense: 130, adjustment: 0, interledger: -60, fx: 0, net: 310 });
  });
});

describe('5. grid purchases split their categories by amount', () => {
  test('the collapsed purchase carries each card\'s categories', () => {
    const grid = byPurchase(IOS_ROWS).find((t) => t.groupId === 'grp1')!;
    expect(grid.amount).toBe(-100);
    expect(grid.category).toBe('food'); // the largest share, as the projection picks
    expect(grid.splits?.map((s) => [s.categoryId, s.amountBase])).toEqual([['food', -60], ['transport', -40]]);
  });

  test('a purchase paid from two cards keeps its one set of splits', () => {
    const splits = [
      { id: 's1', categoryId: 'food', amount: -70, amountBase: -70, description: null },
      { id: 's2', categoryId: 'fun', amount: -30, amountBase: -30, description: null },
    ];
    const legs: Tx[] = [
      { id: 'p1', entryId: 'e', merchant: 'm', category: 'food', amount: -60, account: 'a1', date: '2026-05-01', kind: 'expense', splits },
      { id: 'p2', entryId: 'e', merchant: 'm', category: 'food', amount: -40, account: 'a2', date: '2026-05-01', kind: 'expense', splits },
    ];
    expect(byPurchase(legs)[0].splits).toEqual(splits);
  });

  const sharesOf = (t: Tx) => t.splits?.map((s) => [s.categoryId, s.amountBase]);

  test('one share per category: a 2×2 grid reads as the same split purchase', () => {
    const [grid] = byPurchase(GRID_2X2);
    expect(sharesOf(grid)).toEqual([['food', -60], ['transport', -40]]);
    expect(grid.category).toBe('food');
    const vote = suggestCategory(GRID_2X2, 'personal', 'Market');
    expect(vote).toEqual({ categoryId: 'food', count: 1, confidence: 0.5 });
    expect(vote).toEqual(suggestCategory(SPLIT_PURCHASE, 'personal', 'Market'));
  });

  test('the category is the largest category, not the largest piece', () => {
    const [grid] = byPurchase(GRID_SPLIT_AND_SINGLE);
    expect(sharesOf(grid)).toEqual([['food', -65], ['transport', -35]]);
    expect(grid.category).toBe('food');
  });

  test('the category is the largest share, whichever card comes first', () => {
    expect(byPurchase(GRID_SMALLER_FIRST)[0].category).toBe('transport');
  });

  test('weekly digest: top categories', () => {
    const d = weeklyDigest(IOS_ROWS, 'personal', '2026-05-18')!;
    expect(d.topCategories).toEqual([{ categoryId: 'food', amount: 60 }, { categoryId: 'transport', amount: 40 }]);
    expect(d.txCount).toBe(1);
  });

  test('category suggestion: the grid votes for each of its categories', () => {
    expect(suggestCategory(IOS_ROWS, 'personal', 'Market')).toEqual({ categoryId: 'food', count: 2, confidence: 2 / 3 });
  });

  test('the Saturday card reads the grid purchase by category', () => {
    const cards = generateInsights({
      transactions: INSIGHT_ROWS,
      categories: IOS_CATEGORIES.map((c) => ({ id: c.id, name: c.name })),
      goals: [], accounts: IOS_ACCOUNTS, ledgerId: 'personal', month: '2026-05',
      fmt: (n) => n.toFixed(2), weekdayName: (d) => String(d),
    });
    const sat = cards.find((c) => c.title.key === 'topCategoryByWeekday')!;
    // Food 60 of Saturday's 130 (60 food + 50 transport + 20 fun).
    expect(sat.body.params).toEqual({ pct: 46, day: '6', name: 'Food' });
  });
});

describe('6. quick-add chips', () => {
  test('a grid purchase is left out, as a purchase paid from two cards is', () => {
    // A chip writes one card and one category; the grid spans two of each.
    expect(recentExpenses(IOS_ROWS, 'personal', 5)).toEqual([
      { merchant: 'Market', amount: 30, currency: 'USD', accountId: 'a1', categoryId: 'food' },
    ]);
  });
});
