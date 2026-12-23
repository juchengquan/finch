import { test, expect } from 'bun:test';
import { generateInsights, type InsightCtx } from '@/lib/insights';
import type { Tx } from '@/shared/types/transactions';
import type { AccountRow } from '@/shared/types/accounts';
import type { BudgetRow } from '@/shared/types/budgets';

const tx = (over: Partial<Tx>): Tx => ({
  id: Math.random().toString(36).slice(2),
  merchant: 'm',
  category: 'food',
  amount: -10,
  account: 'cc',
  date: '2026-05-01',
  pending: false,
  ledgerId: 'personal',
  ...over,
});

const acct = (over: Partial<AccountRow>): AccountRow => ({
  id: 'cc',
  ledgerId: 'personal',
  name: 'cc',
  type: 'cash',
  currency: 'USD',
  balance: 0,
  openingBalance: 0,
  openingBalanceBase: 0,
  groupId: null,
  groupName: null,
  includeInNetWorth: 1,
  isActive: true,
  color: null,
  sortOrder: 0,
  lastReconciledAt: null,
  lastReconciledBalance: null,
  archivedAt: null,
  ...over,
});

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const baseCtx = (over: Partial<InsightCtx>): InsightCtx => ({
  transactions: [],
  categories: [],
  goals: [],
  accounts: [],
  ledgerId: 'personal',
  month: '',
  fmt: (n) => `$${n.toFixed(2)}`,
  weekdayName: (d) => WEEKDAYS[d] ?? '?',
  ...over,
});

test('empty context yields no insights (caller falls back to curated)', () => {
  expect(generateInsights(baseCtx({}))).toEqual([]);
});

test('spending trend compares this month to last', () => {
  const ctx = baseCtx({
    month: '2026-05',
    transactions: [
      tx({ category: 'food', amount: -100, date: '2026-04-10' }), // last month
      tx({ category: 'food', amount: -80, date: '2026-05-10' }), // this month
    ],
    categories: [{ id: 'food', name: 'Food' }],
  });
  const trend = generateInsights(ctx).find((i) => i.title.key === 'spendingDown' || i.title.key === 'spendingUp');
  expect(trend?.title.key).toBe('spendingDown');
  expect(trend?.title.params?.pct).toBe(20);
  expect(trend?.tone).toBe('pos');
});

const budget = (over: Partial<BudgetRow>): BudgetRow => ({
  id: 'b', ledgerId: 'personal', groupId: null, name: 'B', type: 'expense', amount: 100, saved: 0, carryForward: 0,
  frequency: 'monthly', startDate: '2026-01-01', endDate: null, isRecurring: 1, rollover: 0, rolloverLimit: null,
  pendingAmount: null, lastRolledPeriod: null, accountIds: [], categoryIds: [], warningPct: 80, notes: null, icon: null, color: null,
  ...over,
});

const overBudget = (over: Partial<InsightCtx>) =>
  generateInsights(baseCtx({ today: '2026-05-20', month: '2026-05', ...over })).find((i) => i.title.key === 'overBudget');

test('the budget furthest over its limit surfaces as a warning, under its own name', () => {
  const over = overBudget({
    transactions: [tx({ category: 'food', amount: -120 }), tx({ category: 'fun', amount: -60 })],
    budgets: [budget({ id: 'b1', name: 'Groceries', categoryIds: ['food'] }), budget({ id: 'b2', name: 'Going out', amount: 50, categoryIds: ['fun'] })],
  });
  expect(over?.tone).toBe('warn');
  expect(over?.title.params?.name).toBe('Groceries'); // 20 over beats 10 over
  expect(over?.body.params).toEqual({ spent: '$120.00', budget: '$100.00', over: '$20.00' });
});

test('a budget on several categories counts what is under them, in its own cycle', () => {
  const over = overBudget({
    categories: [{ id: 'shop', name: 'Shopping' }, { id: 'shoes', name: 'Shoes', parentId: 'shop' }, { id: 'home', name: 'Home' }],
    transactions: [
      tx({ category: 'shoes', amount: -70, date: '2026-05-18' }), tx({ category: 'home', amount: -50, date: '2026-05-19' }),
      tx({ category: 'home', amount: -999, date: '2026-05-01' }), // before this week
    ],
    budgets: [budget({ frequency: 'weekly', startDate: '2026-05-04', categoryIds: ['shop', 'home'] })],
  });
  expect(over?.body.params?.spent).toBe('$120.00');
});

test('a budget that has ended, or not started, is not over', () => {
  const spent = [tx({ amount: -500 })]; // May 1st
  expect(overBudget({ transactions: spent, budgets: [budget({ endDate: '2026-03-31' })] })).toBeUndefined();
  expect(overBudget({ transactions: spent, budgets: [budget({ isRecurring: 0, startDate: '2026-05-01', endDate: '2026-05-10' })] })).toBeUndefined();
  expect(overBudget({ transactions: [tx({ amount: -500, date: '2026-06-02' })], budgets: [budget({ startDate: '2026-06-01' })] })).toBeUndefined();
  // Its last day still counts.
  expect(overBudget({ transactions: spent, budgets: [budget({ endDate: '2026-05-20' })] })).toBeDefined();
});

test('a goal, another ledger and a budget within its limit are not over', () => {
  const spent = [tx({ amount: -120 })];
  expect(overBudget({ transactions: spent, budgets: [budget({ amount: 120 })] })).toBeUndefined();
  expect(overBudget({ transactions: [tx({ amount: -120, ledgerId: 'travel' })], budgets: [budget({ ledgerId: 'travel' })] })).toBeUndefined();
  expect(overBudget({ transactions: [tx({ kind: 'income', amount: 500 })], budgets: [budget({ type: 'income' })] })).toBeUndefined();
});

test('pending insight reports count and total', () => {
  const ctx = baseCtx({ transactions: [tx({ pending: true, amount: -30 }), tx({ pending: true, amount: -20 })] });
  const p = generateInsights(ctx).find((i) => i.title.key === 'pending');
  expect(p?.title.params?.count).toBe(2);
  expect(p?.body.params?.total).toBe('$50.00');
});

test('goal progress picks the closest-to-funded goal', () => {
  const ctx = baseCtx({
    goals: [
      { id: 'g1', name: 'Car', target: 1000, saved: 100 },
      { id: 'g2', name: 'Trip', target: 1000, saved: 900 },
    ],
  });
  const g = generateInsights(ctx).find((i) => i.title.key === 'goalProgress');
  expect(g?.title.params?.name).toBe('Trip');
  expect(g?.title.params?.pct).toBe(90);
  expect(g?.tone).toBe('pos');
});

test('net-worth trend ignores transactions on excluded accounts', () => {
  const ctx = baseCtx({
    accounts: [
      acct({ id: 'chk', balance: 100, includeInNetWorth: 1 }),
      acct({ id: 'cc', balance: -500, includeInNetWorth: 0 }),
    ],
    transactions: [tx({ amount: -40, account: 'cc', date: '2026-05-10' })],
  });
  const nw = generateInsights(ctx).find((i) => i.title.key === 'netWorthDown' || i.title.key === 'netWorthUp');
  expect(nw).toBeUndefined();
});

test('net-worth trend reflects direction', () => {
  const ctx = baseCtx({
    accounts: [acct({ id: 'cc', balance: 100 })],
    transactions: [tx({ amount: -40, account: 'cc', date: '2026-05-10' })],
  });
  const nw = generateInsights(ctx).find((i) => i.title.key === 'netWorthDown' || i.title.key === 'netWorthUp');
  // ends at 100, opened at 140 → down over the period.
  expect(nw?.title.key).toBe('netWorthDown');
  expect(nw?.tone).toBe('warn');
});

test('caps the number of insights', () => {
  const ctx = baseCtx({
    transactions: [
      tx({ category: 'food', amount: -120, date: '2026-05-01' }),
      tx({ pending: true, amount: -20 }),
    ],
    categories: [{ id: 'food', name: 'Food' }],
    goals: [{ id: 'g1', name: 'Car', target: 1000, saved: 500 }],
    accounts: [acct({ id: 'cc', balance: 100 })],
  });
  expect(generateInsights(ctx, 2).length).toBe(2);
});

// 2026-05-01 is a Friday; 2026-05-02/03 are Sat/Sun. Use it as a basis for
// the day-of-week tests so we don't have to convert mentally per case.
const dayOfWeek = (date: string) => new Date(`${date}T00:00`).getDay();

test('weekendVsWeekday fires when weekend per-day spend ≥ 1.5× weekday', () => {
  // Four full weeks of data (2026-05-01 Fri … 2026-05-28 Thu). Every Sat+Sun
  // gets a $60 row; every Mon–Fri gets a $10 row. Per-day means: 60 vs 10 → 6×.
  const txns: Tx[] = [];
  for (let i = 0; i < 28; i++) {
    const d = new Date('2026-05-01T00:00');
    d.setDate(d.getDate() + i);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const dow = d.getDay();
    const amt = dow === 0 || dow === 6 ? -60 : -10;
    txns.push(tx({ date: iso, amount: amt, category: 'food' }));
  }
  const out = generateInsights(baseCtx({ transactions: txns }));
  const wk = out.find((i) => i.title.key === 'weekendVsWeekday');
  expect(wk).toBeDefined();
  expect(String(wk!.body.params?.ratio)).toMatch(/\d/);
});

test('weekendVsWeekday stays silent when weekend/weekday spend is balanced', () => {
  const txns: Tx[] = [];
  for (let i = 0; i < 28; i++) {
    const d = new Date('2026-05-01T00:00');
    d.setDate(d.getDate() + i);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    txns.push(tx({ date: iso, amount: -20, category: 'food' }));
  }
  expect(generateInsights(baseCtx({ transactions: txns })).find((i) => i.title.key === 'weekendVsWeekday')).toBeUndefined();
});

test('topCategoryByWeekday surfaces the dominant category on its weekday', () => {
  // Saturdays in May 2026 are 5/2, 5/9, 5/16, 5/23, 5/30.
  const saturdays = ['2026-05-02', '2026-05-09', '2026-05-16', '2026-05-23', '2026-05-30'];
  const rows = saturdays.flatMap((d) => [
    tx({ date: d, amount: -50, category: 'dining' }),
    tx({ date: d, amount: -10, category: 'groceries' }),
  ]);
  // Sanity-check the dates land on Saturday in the test runner's tz.
  expect(saturdays.every((d) => dayOfWeek(d) === 6)).toBe(true);
  const out = generateInsights(
    baseCtx({
      transactions: rows,
      categories: [
        { id: 'dining', name: 'Dining out' },
        { id: 'groceries', name: 'Groceries' },
      ],
    }),
  );
  const card = out.find((i) => i.title.key === 'topCategoryByWeekday');
  expect(card?.title.params?.day).toBe('Saturday');
  expect(card?.title.params?.name).toBe('Dining out');
  // 250/300 = 83.3%
  expect([83, 84]).toContain(Number(card?.body.params?.pct));
});

test('endOfMonthBump fires when days 23-31 outspend earlier-month days per capita', () => {
  // Three months of history; each month has a single $300 end-of-month rent on
  // the 25th and $30 of food per day on days 1-22. Per-day: end 37.5 vs early
  // 30 isn't enough. Push it: rent moved up to $1000.
  const txns: Tx[] = [];
  for (const m of ['2026-03', '2026-04', '2026-05']) {
    txns.push(tx({ date: `${m}-25`, amount: -1000, category: 'rent' }));
    for (let d = 1; d <= 22; d++) {
      txns.push(tx({ date: `${m}-${String(d).padStart(2, '0')}`, amount: -10, category: 'food' }));
    }
  }
  const out = generateInsights(baseCtx({ transactions: txns }));
  expect(out.find((i) => i.title.key === 'endOfMonthBump')).toBeDefined();
});

test('endOfMonthBump stays silent without ≥ 3 months of history', () => {
  const txns: Tx[] = [
    tx({ date: '2026-05-25', amount: -1000, category: 'rent' }),
    tx({ date: '2026-05-10', amount: -10, category: 'food' }),
  ];
  expect(generateInsights(baseCtx({ transactions: txns })).find((i) => i.title.key === 'endOfMonthBump')).toBeUndefined();
});

test('quietestDay fires when one weekday is reliably below half the daily average', () => {
  // 5 rows on each non-Tuesday weekday, 0 on Tuesday → 30 rows, well above
  // the 25-row floor. Tuesday's total of 0 is the unique min; daily mean is
  // (30 × $10) / 7 ≈ $42.86, so the ratio is 0 < 0.5.
  const samplesByDow: Record<number, string[]> = {
    0: ['2026-05-03', '2026-05-10', '2026-05-17', '2026-05-24', '2026-05-31'], // Sun
    1: ['2026-05-04', '2026-05-11', '2026-05-18', '2026-05-25', '2026-04-27'], // Mon
    3: ['2026-05-06', '2026-05-13', '2026-05-20', '2026-05-27', '2026-04-29'], // Wed
    4: ['2026-05-07', '2026-05-14', '2026-05-21', '2026-05-28', '2026-04-30'], // Thu
    5: ['2026-05-01', '2026-05-08', '2026-05-15', '2026-05-22', '2026-05-29'], // Fri
    6: ['2026-05-02', '2026-05-09', '2026-05-16', '2026-05-23', '2026-05-30'], // Sat
  };
  const txns: Tx[] = [];
  for (const dates of Object.values(samplesByDow))
    for (const d of dates) txns.push(tx({ date: d, amount: -10, category: 'food' }));
  const out = generateInsights(baseCtx({ transactions: txns }));
  const card = out.find((i) => i.title.key === 'quietestDay');
  expect(card?.title.params?.day).toBe('Tuesday');
  expect(card?.tone).toBe('pos');
});

test('quietestDay stays silent below 25 expense rows', () => {
  const txns = Array.from({ length: 10 }, () => tx({ date: '2026-05-04', amount: -10 }));
  expect(generateInsights(baseCtx({ transactions: txns })).find((i) => i.title.key === 'quietestDay')).toBeUndefined();
});

// Regression for the /insights page TypeError: `topCategoryByWeekday` does
// `byDay[dow][t.category] = …`, where `byDay` is pre-populated for dows
// 0–6. A transaction with an unparseable date yields `dow = NaN`, and
// `byDay[NaN]` is undefined — the next access threw "Cannot read
// properties of undefined (reading 'food')". The fix skips NaN rows
// before the bucket lookup.
test('malformed/empty transaction dates are skipped, not crashed on', () => {
  const txns: Tx[] = [
    tx({ date: '', amount: -50, category: 'food' }),
    tx({ date: 'not-a-date', amount: -30, category: 'food' }),
    tx({ date: '2026-05-23', amount: -200, category: 'food' }),
  ];
  expect(() => generateInsights(baseCtx({ transactions: txns }))).not.toThrow();
});
