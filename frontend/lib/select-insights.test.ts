// The figures Insights shows side by side: savings rate, spending by category, and
// that every card counting the same thing gets the same number.

import { test, expect, describe } from 'bun:test';
import { incomeCategoryFlow, monthlySpending, savingsRate, spendingByCategory } from '@/lib/select';
import { generateInsights } from '@/lib/insights';
import { makeTx } from '@/lib/dom.fixtures';
import type { Tx } from '@/lib/store';

let n = 0;
const spend = (category: string | null, amount: number, over: Partial<Tx> = {}) =>
  makeTx({ id: `s${n++}`, category, amount: -amount, nativeAmount: -amount, ...over });
const refund = (category: string | null, amount: number, over: Partial<Tx> = {}) =>
  makeTx({ id: `r${n++}`, category, amount, nativeAmount: amount, kind: 'refund', ...over });
const earn = (amount: number, over: Partial<Tx> = {}) =>
  makeTx({ id: `i${n++}`, category: 'salary', amount, nativeAmount: amount, kind: 'income', ...over });

const DEC = '2026-12';

describe('savingsRate', () => {
  test('the part of the income that was not spent', () => {
    expect(savingsRate([earn(4000), spend('rent', 1000)], 'personal', DEC)).toEqual({ income: 4000, spent: 1000, rate: 0.75 });
  });

  test('below zero when more was spent than earned', () => {
    const { rate } = savingsRate([earn(4200), spend('rent', 4426.09)], 'personal', DEC);
    expect(rate).toBeCloseTo(-0.0538, 4);
  });

  test('a month with no income has no rate, whatever was spent', () => {
    expect(savingsRate([spend('rent', 50)], 'personal', DEC)).toEqual({ income: 0, spent: 50, rate: null });
    expect(savingsRate([], 'personal', DEC).rate).toBeNull();
    expect(savingsRate([earn(100, { date: '2026-11-30' })], 'personal', DEC).rate).toBeNull();
    expect(savingsRate([earn(100)], 'personal', '').rate).toBeNull();
  });

  test('a refund lowers what was spent and is not income', () => {
    expect(savingsRate([earn(100), spend('food', 60), refund('food', 20)], 'personal', DEC)).toEqual({ income: 100, spent: 40, rate: 0.6 });
  });

  test('pending rows, transfers, corrections and other ledgers do not count', () => {
    const txns = [
      earn(100), spend('food', 30),
      earn(900, { pending: true }), spend('food', 900, { pending: true }),
      spend(null, 500, { kind: 'transfer' }), spend(null, 500, { kind: 'interledger' }), earn(500, { kind: 'adjustment' }),
      earn(900, { ledgerId: 'travel' }), spend('food', 900, { ledgerId: 'travel' }),
    ];
    expect(savingsRate(txns, 'personal', DEC)).toEqual({ income: 100, spent: 30, rate: 0.7 });
  });
});

describe('spendingByCategory', () => {
  test('largest first, each with its part of the whole', () => {
    const { total, rows } = spendingByCategory([spend('food', 25), spend('rent', 75)], 'personal', DEC);
    expect(total).toBe(100);
    expect(rows).toEqual([
      { categoryId: 'rent', spent: 75, share: 0.75 },
      { categoryId: 'food', spent: 25, share: 0.25 },
    ]);
  });

  test('a split purchase counts in each of its categories', () => {
    const shop = spend('food', 100, {
      splits: [
        { id: 'a', categoryId: 'food', amount: -70, amountBase: -70, note: null },
        { id: 'b', categoryId: 'home', amount: -30, amountBase: -30, note: null },
      ] as unknown as Tx['splits'],
    });
    expect(spendingByCategory([shop], 'personal', DEC).rows.map((r) => [r.categoryId, r.spent])).toEqual([['food', 70], ['home', 30]]);
  });

  test('a refund comes off its category', () => {
    const { total, rows } = spendingByCategory([spend('food', 60), refund('food', 20)], 'personal', DEC);
    expect([total, rows[0].spent]).toEqual([40, 40]);
  });

  test('a category that got more back than it spent is listed last, and the rows still add up', () => {
    const { total, rows } = spendingByCategory([spend('food', 60), refund('clothes', 20)], 'personal', DEC);
    expect(total).toBe(40);
    expect(rows).toEqual([
      { categoryId: 'food', spent: 60, share: 1 },
      { categoryId: 'clothes', spent: -20, share: null },
    ]);
  });

  test('money without a category is a row, so nothing is missing from the total', () => {
    const { total, rows } = spendingByCategory([spend('food', 60), spend(null, 15.5)], 'personal', DEC);
    expect(total).toBe(75.5);
    expect(rows.at(-1)).toMatchObject({ categoryId: null, spent: 15.5 });
  });

  test('pending rows, transfers and other months are left out; an empty month is empty', () => {
    const txns = [
      spend('food', 9, { pending: true }), spend(null, 9, { kind: 'transfer' }), spend('food', 9, { date: '2026-11-30' }),
      spend('food', 9, { ledgerId: 'travel' }),
    ];
    expect(spendingByCategory(txns, 'personal', DEC)).toEqual({ total: 0, rows: [] });
    expect(spendingByCategory(txns, 'personal', '')).toEqual({ total: 0, rows: [] });
  });
});

describe('cards that count the same thing agree', () => {
  const txns = [
    earn(1000), spend('food', 200.1), spend('rent', 300.2), spend(null, 50), refund('clothes', 40), refund('food', 0.1),
    spend('food', 100, { date: '2026-11-15' }),
  ];
  const spent = 510.2;

  test('monthly spending, savings rate, categories and money flow', () => {
    expect(monthlySpending(txns, 'personal', DEC, 6).at(-1)!.v).toBe(spent);
    expect(savingsRate(txns, 'personal', DEC).spent).toBe(spent);
    const byCategory = spendingByCategory(txns, 'personal', DEC);
    expect(byCategory.total).toBe(spent);
    expect(byCategory.rows.reduce((s, r) => s + r.spent, 0)).toBeCloseTo(spent, 6);
    const flow = incomeCategoryFlow(txns, [], 'personal', DEC, 6);
    expect(flow.saved).toBe(1000 - spent);
    expect(flow.categories.map((c) => c.id)).toEqual(['rent', 'food', '__uncategorized__']);
  });

  test('the highlights', () => {
    const tips = generateInsights({
      transactions: txns, categories: [{ id: 'rent', name: 'Rent' }], goals: [], accounts: [], ledgerId: 'personal', month: DEC,
      fmt: (v) => v.toFixed(2), weekdayName: String,
    });
    expect(tips.find((i) => i.title.key === 'spendingUp')?.body.params).toEqual({ cur: '510.20', prev: '100.00' });
    // The part the card and Breakdown print: 300.2 of the 550.2 spent before refunds.
    const pct = Math.round(spendingByCategory(txns, 'personal', DEC).rows[0].share! * 100);
    expect(tips.find((i) => i.title.key === 'topCategory')?.body.params).toEqual({ amount: '300.20', pct });
  });
});
