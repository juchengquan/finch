import { test, expect } from 'bun:test';
import { cycleWindow, budgetProgress } from '@/lib/select';
import type { Tx } from '@/lib/store';
import type { BudgetRow } from '@/lib/db/domain/budgets/types';

const tx = (p: Partial<Tx> & { amount: number; date: string }): Tx => ({
  id: Math.random().toString(36).slice(2),
  merchant: 'M',
  category: null,
  account: 'chk',
  ledgerId: 'personal',
  ...p,
});

const budget = (p: Partial<BudgetRow>): BudgetRow => ({
  id: 'bgt-1',
  ledgerId: 'personal',
  groupId: null,
  notes: null,
  icon: null,
  color: null,
  name: 'B',
  type: 'expense',
  amount: 500,
  saved: 0,
  carryForward: 0,
  frequency: 'monthly',
  startDate: '2026-05-01',
  endDate: null,
  isRecurring: 1,
  rollover: 0,
  rolloverLimit: null,
  pendingAmount: null,
  lastRolledPeriod: null,
  accountIds: [],
  categoryIds: [],
  warningPct: 80,
  ...p,
});

test('cycleWindow monthly anchors on the start day-of-month', () => {
  expect(cycleWindow('monthly', '2026-01-15', '2026-05-20')).toEqual({ from: '2026-05-15', to: '2026-06-14' });
});

test('cycleWindow weekly steps in 7-day periods from the start', () => {
  expect(cycleWindow('weekly', '2026-05-01', '2026-05-20')).toEqual({ from: '2026-05-15', to: '2026-05-21' });
});

test('cycleWindow daily is a single day', () => {
  expect(cycleWindow('daily', '2026-05-01', '2026-05-20')).toEqual({ from: '2026-05-20', to: '2026-05-20' });
});

test('cycleWindow clamps day across short months (Jan 31 → Feb)', () => {
  // Anchor is the 31st; the next occurrence clamps to Feb 28, so Feb 15 still
  // sits in the period that started Jan 31 and ends the day before (Feb 27).
  expect(cycleWindow('monthly', '2026-01-31', '2026-02-15')).toEqual({ from: '2026-01-31', to: '2026-02-27' });
});

test('cycleWindow non-recurring spans start..end', () => {
  expect(cycleWindow('monthly', '2026-01-15', '2026-05-20', '2026-12-31', 0)).toEqual({
    from: '2026-01-15',
    to: '2026-12-31',
  });
});

test('cycleWindow before the start date clamps to the first period', () => {
  expect(cycleWindow('monthly', '2026-06-01', '2026-05-20')).toEqual({ from: '2026-06-01', to: '2026-06-30' });
});

test('budgetProgress (expense) sums matching outflows in the window', () => {
  const b = budget({ categoryIds: ['food'], amount: 500 });
  const txns: Tx[] = [
    tx({ amount: -100, date: '2026-05-10', category: 'food' }),
    tx({ amount: -50, date: '2026-05-18', category: 'food' }),
    tx({ amount: -30, date: '2026-05-12', category: 'transport' }), // wrong category
    tx({ amount: 20, date: '2026-05-12', category: 'food' }), // inflow ignored for expense
    tx({ amount: -40, date: '2026-04-30', category: 'food' }), // before window
    tx({ amount: -200, date: '2026-05-15', category: 'food', pending: true }), // pending excluded
  ];
  const p = budgetProgress(b, txns, '2026-05-20');
  expect(p.from).toBe('2026-05-01');
  expect(p.to).toBe('2026-05-31');
  expect(p.used).toBe(150);
  expect(p.base).toBe(500);
  expect(p.remaining).toBe(350);
  expect(p.pct).toBe(30);
  expect(p.over).toBe(false);
});

test('budgetProgress respects the account filter and carry-forward', () => {
  const b = budget({ categoryIds: ['food'], accountIds: ['chk'], amount: 200, carryForward: 50 });
  const txns: Tx[] = [
    tx({ amount: -120, date: '2026-05-10', category: 'food', account: 'chk' }),
    tx({ amount: -300, date: '2026-05-11', category: 'food', account: 'sav' }), // other account
  ];
  const p = budgetProgress(b, txns, '2026-05-20');
  expect(p.used).toBe(120);
  expect(p.base).toBe(250); // 200 + 50 carry
  expect(p.over).toBe(false);
});

test('budgetProgress counts only the matching split portion', () => {
  const b = budget({ categoryIds: ['food'], amount: 500 });
  const txns: Tx[] = [
    tx({
      amount: -100,
      date: '2026-05-10',
      category: null,
      splits: [
        { id: 's1', categoryId: 'food', amount: -60, amountBase: -60, description: null },
        { id: 's2', categoryId: 'fun', amount: -40, amountBase: -40, description: null },
      ],
    }),
  ];
  expect(budgetProgress(b, txns, '2026-05-20').used).toBe(60);
});

test('budgetProgress (recurring income) sums matching inflows', () => {
  const b = budget({ type: 'income', categoryIds: ['salary'], amount: 5000 });
  const txns: Tx[] = [
    tx({ amount: 5000, date: '2026-05-01', category: 'salary' }),
    tx({ amount: -200, date: '2026-05-02', category: 'salary' }), // outflow ignored for income
  ];
  const p = budgetProgress(b, txns, '2026-05-20');
  expect(p.used).toBe(5000);
  expect(p.pct).toBe(100);
});

test('budgetProgress (one-shot income/goal) = saved offset + matched inflows', () => {
  const b = budget({ type: 'income', isRecurring: 0, amount: 30000, saved: 12000, startDate: '2026-01-15', categoryIds: ['salary'] });
  const txns: Tx[] = [
    tx({ amount: 3000, date: '2026-05-01', category: 'salary' }),  // matched inflow
    tx({ amount: 500, date: '2026-05-02', category: 'other' }),    // wrong category, ignored
    tx({ amount: -400, date: '2026-05-03', category: 'salary' }),  // outflow ignored for income
  ];
  const p = budgetProgress(b, txns, '2026-05-20');
  expect(p.used).toBe(15000); // 12000 saved offset + 3000 matched inflow
  expect(p.base).toBe(30000);
  expect(p.pct).toBe(50);
});

// CATEGORIES_LEVEL3_PLAN §4.2: a budget on a parent category catches
// transactions categorised on its descendants when `categories` is passed.
test('budgetProgress with categories[] recursively matches descendants', () => {
  const b = budget({ type: 'expense', categoryIds: ['food'], amount: 500 });
  const txns: Tx[] = [
    tx({ amount: -10, date: '2026-05-01', category: 'food' }),
    tx({ amount: -20, date: '2026-05-02', category: 'food-coffee' }),
    tx({ amount: -30, date: '2026-05-03', category: 'food-coffee-espresso' }),
    tx({ amount: -100, date: '2026-05-04', category: 'rent' }), // unrelated
  ];
  const cats = [
    { id: 'food',                  parentId: null },
    { id: 'food-coffee',           parentId: 'food' },
    { id: 'food-coffee-espresso',  parentId: 'food-coffee' },
    { id: 'rent',                  parentId: null },
  ];
  // With categories: the budget catches food + food-coffee + the espresso leaf.
  const recursive = budgetProgress(b, txns, '2026-05-20', cats);
  expect(recursive.used).toBe(60); // 10 + 20 + 30
  // Without categories: legacy behaviour, only the direct `food` row matches.
  const direct = budgetProgress(b, txns, '2026-05-20');
  expect(direct.used).toBe(10);
});

// --- a turnover time (parity with iOS BudgetCycleTimeTests) -----------------

test('cycleWindow with a start time turns the cycle over at that moment', () => {
  // 09:00 on the 1st is still the PREVIOUS cycle; 09:30 is the new one.
  expect(cycleWindow('monthly', '2026-05-01', '2026-08-01 09:00', null, 1, '09:30')).toEqual({
    from: '2026-07-01', to: '2026-08-01', fromTime: '09:30', toTime: '09:30',
  });
  expect(cycleWindow('monthly', '2026-05-01', '2026-08-01 09:30', null, 1, '09:30')).toEqual({
    from: '2026-08-01', to: '2026-09-01', fromTime: '09:30', toTime: '09:30',
  });
});

test("cycleWindow treats '00:00' as no time at all", () => {
  // Midnight IS the untimed behaviour, and the sheet saves "00:00" for any budget
  // whose time the user never touched — so it must not take the timed branch,
  // whose `to` is the next start day rather than the last day.
  expect(cycleWindow('monthly', '2026-05-01', '2026-08-15', null, 1, '00:00'))
    .toEqual(cycleWindow('monthly', '2026-05-01', '2026-08-15'));
});

test('budgetProgress splits spending at the turnover moment', () => {
  const b = budget({ id: 'b-t', frequency: 'monthly', startDate: '2026-05-01', startTime: '09:30', amount: 300 });
  const txns = [
    tx({ amount: -10, date: '2026-08-01', time: '09:00' }),   // before -> July's cycle
    tx({ amount: -20, date: '2026-08-01', time: '10:00' }),   // after  -> August's
    tx({ amount: -40, date: '2026-09-01', time: '09:00' }),   // before September's -> still August's
    tx({ amount: -80, date: '2026-09-01', time: '09:30' }),   // at it -> September's
  ];
  expect(budgetProgress(b, txns, '2026-08-15 12:00').used).toBe(60);
});

test('budgetProgress keeps a dinar base and remaining to the fils', () => {
  const b = budget({ amount: 1.234 });
  const p = budgetProgress(b, [tx({ amount: -1.234, date: '2026-05-03' })], '2026-05-15', [], 'BHD');
  expect(p.base).toBe(1.234);      // r2 would give 1.23
  expect(p.used).toBe(1.234);
  expect(p.remaining).toBe(0);     // r2 on 1.23 - 1.234 would read -0.00
});

test('budgetProgress rounds a yen base to whole yen', () => {
  const b = budget({ amount: 1000.4 });
  const p = budgetProgress(b, [tx({ amount: -333, date: '2026-05-03' })], '2026-05-15', [], 'JPY');
  expect(p.base).toBe(1000);       // r2 would give 1000.4
  expect(p.remaining).toBe(667);
});
