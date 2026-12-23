import { test, expect } from 'bun:test';
import { cycleWindow, budgetProgress, budgetCycleHistory, budgetMatchedTransactions } from '@/shared/select';
import type { Tx } from '@/shared/types/transactions';
import type { BudgetRow } from '@/shared/types/budgets';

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

test('cycleWindow computes every month from the original anchor after a short month', () => {
  // Jan 31 anchor: Feb clamps to 28, but March returns to the 31st rather than
  // drifting to Mar 28 forever.
  expect(cycleWindow('monthly', '2026-01-31', '2026-02-15')).toEqual({ from: '2026-01-31', to: '2026-02-27' });
  expect(cycleWindow('monthly', '2026-01-31', '2026-02-28')).toEqual({ from: '2026-02-28', to: '2026-03-30' });
  expect(cycleWindow('monthly', '2026-01-31', '2026-03-31')).toEqual({ from: '2026-03-31', to: '2026-04-29' });
  // Quarterly anchors too: Jan 31 → Apr 30 → Jul 31 (anchor re-clamped each time).
  expect(cycleWindow('quarterly', '2026-01-31', '2026-05-15')).toEqual({ from: '2026-04-30', to: '2026-07-30' });
});

test('budgetCycleHistory steps each window from the original anchor', () => {
  const b = budget({ id: 'b-anchor', frequency: 'monthly', startDate: '2026-01-31', amount: 500 });
  const pts = budgetCycleHistory(b, [], '2026-04-15');
  expect(pts.map((p) => ({ from: p.from, to: p.to }))).toEqual([
    { from: '2026-01-31', to: '2026-02-27' },
    { from: '2026-02-28', to: '2026-03-30' },
    { from: '2026-03-31', to: '2026-04-29' },
  ]);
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


// ---------------------------------------------------------------------------
// budgetCycleHistory — trailing cycles for the budget detail page's chart
// (mirrors iOS BudgetHistoryTests / BudgetCycleTimeTests).
// ---------------------------------------------------------------------------

test('budgetCycleHistory monthly: 4 cycles with partial and over-cap spending', () => {
  const b = budget({ type: 'expense', amount: 100, startDate: '2026-01-01', categoryIds: ['food'] });
  const txns: Tx[] = [
    tx({ amount: -60, date: '2026-01-15', category: 'food' }),
    tx({ amount: -80, date: '2026-02-10', category: 'food' }),
    tx({ amount: -120, date: '2026-03-05', category: 'food' }), // over cap
    tx({ amount: -30, date: '2026-04-02', category: 'food' }),  // current cycle
    tx({ amount: -999, date: '2026-03-06', category: 'rent' }), // wrong category
    tx({ amount: -50, date: '2025-12-31', category: 'food' }),  // before start
  ];
  const pts = budgetCycleHistory(b, txns, '2026-04-20');
  expect(pts.map((p) => p.from)).toEqual(['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01']);
  expect(pts.map((p) => p.to)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  expect(pts.map((p) => p.used)).toEqual([60, 80, 120, 30]);
  expect(pts.map((p) => p.base)).toEqual([100, 100, 100, 100]);
  expect(pts.map((p) => p.over)).toEqual([false, false, true, false]);
  expect(pts.map((p) => p.isCurrent)).toEqual([false, false, false, true]);
});

test('budgetCycleHistory weekly steps by seven days', () => {
  const b = budget({ frequency: 'weekly', startDate: '2026-06-01', amount: 50, categoryIds: ['food'] });
  const txns: Tx[] = [tx({ amount: -5, date: '2026-06-02', category: 'food' })];
  const pts = budgetCycleHistory(b, txns, '2026-06-16');
  expect(pts.map((p) => p.from)).toEqual(['2026-06-01', '2026-06-08', '2026-06-15']);
  expect(pts.map((p) => p.to)).toEqual(['2026-06-07', '2026-06-14', '2026-06-21']);
  expect(pts.map((p) => p.used)).toEqual([5, 0, 0]);
  expect(pts.map((p) => p.isCurrent)).toEqual([false, false, true]);
});

test('budgetCycleHistory rollover budget: past cycles plain amount, current includes carry-forward', () => {
  const b = budget({
    type: 'expense', amount: 100, startDate: '2026-03-01', categoryIds: ['food'],
    rollover: 1, carryForward: 25,
  });
  const txns: Tx[] = [
    tx({ amount: -90, date: '2026-03-12', category: 'food' }),
    tx({ amount: -30, date: '2026-04-02', category: 'food' }),
  ];
  const pts = budgetCycleHistory(b, txns, '2026-04-10');
  expect(pts).toHaveLength(2);
  expect(pts.map((p) => p.base)).toEqual([100, 125]); // 25 carry-forward only on the current bar
  expect(pts.map((p) => p.used)).toEqual([90, 30]);
  expect(pts.map((p) => p.over)).toEqual([false, false]);
});

test('budgetCycleHistory income goal sums inflows and never reports over', () => {
  const b = budget({
    type: 'income', amount: 5000, startDate: '2026-02-01', isRecurring: 1, categoryIds: ['salary'],
  });
  const txns: Tx[] = [
    tx({ amount: 4000, date: '2026-02-10', category: 'salary', kind: 'income' }),
    tx({ amount: 4500, date: '2026-03-10', category: 'salary', kind: 'income' }),
    tx({ amount: 6000, date: '2026-04-10', category: 'salary', kind: 'income' }), // > target, still not "over"
    tx({ amount: -500, date: '2026-04-11', category: 'salary', kind: 'expense' }), // outflow ignored
    tx({ amount: 300, date: '2026-04-12', category: 'other', kind: 'income' }),    // wrong category
  ];
  const pts = budgetCycleHistory(b, txns, '2026-04-20');
  expect(pts.map((p) => p.from)).toEqual(['2026-02-01', '2026-03-01', '2026-04-01']);
  expect(pts.map((p) => p.used)).toEqual([4000, 4500, 6000]);
  expect(pts.map((p) => p.base)).toEqual([5000, 5000, 5000]);
  expect(pts.map((p) => p.over)).toEqual([false, false, false]);
  expect(pts.map((p) => p.isCurrent)).toEqual([false, false, true]);
});

test('budgetCycleHistory applies filter scopes (account, category + descendants, tag, merchant, split)', () => {
  const b = budget({
    type: 'expense', amount: 200, startDate: '2026-03-01', categoryIds: ['food'],
    accountIds: ['chk'], tagIds: ['work'], counterpartyIds: ['c1'],
  });
  const cats = [
    { id: 'food', parentId: null },
    { id: 'food-coffee', parentId: 'food' },
    { id: 'fun', parentId: null },
  ];
  const txns: Tx[] = [
    tx({ amount: -20, date: '2026-03-02', account: 'chk', category: 'food', tags: ['work'], counterpartyId: 'c1' }),
    tx({ amount: -15, date: '2026-03-03', account: 'chk', category: 'food-coffee', tags: ['work'], counterpartyId: 'c1' }),
    tx({
      amount: -100, date: '2026-03-04', account: 'chk', category: null, tags: ['work'], counterpartyId: 'c1',
      splits: [
        { id: 's1', categoryId: 'food', amount: -30, amountBase: -30, description: null },
        { id: 's2', categoryId: 'fun', amount: -70, amountBase: -70, description: null },
      ],
    }),
    tx({ amount: -40, date: '2026-03-05', account: 'sav', category: 'food', tags: ['work'], counterpartyId: 'c1' }), // wrong account
    tx({ amount: -25, date: '2026-03-06', account: 'chk', category: 'food', tags: ['misc'], counterpartyId: 'c1' }), // wrong tag
    tx({ amount: -25, date: '2026-03-07', account: 'chk', category: 'food', counterpartyId: 'c1' }),                 // missing tag
    tx({ amount: -25, date: '2026-03-08', account: 'chk', category: 'food', tags: ['work'], counterpartyId: 'c2' }), // wrong merchant
    tx({ amount: -25, date: '2026-03-09', account: 'chk', category: 'food', tags: ['work'], counterpartyId: 'c1', ledgerId: 'family' }),
    tx({ amount: -25, date: '2026-03-10', account: 'chk', category: 'food', tags: ['work'], counterpartyId: 'c1', pending: true }),
    tx({ amount: -25, date: '2026-03-11', account: 'chk', category: 'food', tags: ['work'], counterpartyId: 'c1', kind: 'transfer' }),
  ];
  const pts = budgetCycleHistory(b, txns, '2026-03-20', cats);
  expect(pts).toHaveLength(1);
  expect(pts[0].used).toBe(65); // 20 + 15 + 30 split share
});

test('budgetCycleHistory income goals count incoming transfer legs; expense excludes transfers', () => {
  const transfer = tx({ amount: 200, account: 'sav', category: null, kind: 'transfer', date: '2026-03-10' });
  const spend = tx({ amount: -40, account: 'sav', category: 'food', kind: 'expense', date: '2026-03-11' });
  const income = budget({ type: 'income', amount: 500, startDate: '2026-03-01', isRecurring: 1, accountIds: ['sav'] });
  expect(budgetCycleHistory(income, [transfer, spend], '2026-03-15')[0].used).toBe(200);
  const expense = budget({ type: 'expense', amount: 500, startDate: '2026-03-01', isRecurring: 1, accountIds: ['sav'] });
  expect(budgetCycleHistory(expense, [transfer, spend], '2026-03-15')[0].used).toBe(40);
});

test('budgetCycleHistory empty for one-shot or future start; one cycle when created this cycle', () => {
  expect(budgetCycleHistory(budget({ isRecurring: 0 }), [], '2026-05-15')).toEqual([]);
  expect(budgetCycleHistory(budget({ startDate: '2026-09-01' }), [], '2026-05-15')).toEqual([]);
  const pts = budgetCycleHistory(budget({ startDate: '2026-05-01' }), [], '2026-05-15');
  expect(pts).toHaveLength(1);
  expect(pts[0].from).toBe('2026-05-01');
  expect(pts[0].isCurrent).toBe(true);
});

test('budgetCycleHistory caps at the trailing cycles, keeping the latest', () => {
  const pts = budgetCycleHistory(budget({ startDate: '2025-01-01' }), [], '2026-05-15', [], 6);
  expect(pts).toHaveLength(6);
  expect(pts[0].from).toBe('2025-12-01');
  expect(pts[pts.length - 1].from).toBe('2026-05-01');
});

test('budgetCycleHistory rounds a dinar base to the fils', () => {
  const pts = budgetCycleHistory(budget({ amount: 1.234, startDate: '2026-03-01' }), [], '2026-04-10', [], 6, 'BHD');
  expect(pts.map((p) => p.base)).toEqual([1.234, 1.234]);
});

test('budgetCycleHistory honours a turnover time and agrees with budgetProgress', () => {
  const b = budget({ frequency: 'monthly', startDate: '2026-05-01', startTime: '09:30', amount: 300 });
  const txns: Tx[] = [
    tx({ amount: -10, date: '2026-08-01', time: '09:00' }), // before turnover -> July
    tx({ amount: -20, date: '2026-08-01', time: '10:00' }), // after -> August
  ];
  const today = '2026-08-15 12:00';
  const header = budgetProgress(b, txns, today);
  const history = budgetCycleHistory(b, txns, today);
  const current = history[history.length - 1];
  expect(current.isCurrent).toBe(true);
  expect(current.from).toBe(header.from);
  expect(current.to).toBe(header.to);
  expect(current.used).toBe(header.used);
  expect(current.used).toBe(20);
  const july = history.find((p) => p.from === '2026-07-01')!;
  expect(july.used).toBe(10);
  expect(july.to).toBe('2026-08-01');
  expect(july.fromTime).toBe('09:30');
  expect(july.toTime).toBe('09:30');

  // "00:00" reads as untimed, exactly as cycleWindow does.
  const midnight = budgetCycleHistory(budget({ startDate: '2026-05-01', startTime: '00:00' }), [], '2026-08-15');
  expect(midnight[midnight.length - 1].to).toBe('2026-08-31');
  expect(midnight[midnight.length - 1].fromTime).toBeUndefined();
});

test('budgetMatchedTransactions returns the explicit window\'s matches, newest first', () => {
  const b = budget({ amount: 100, startDate: '2026-03-01', categoryIds: ['food'] });
  const txns: Tx[] = [
    tx({ id: '1', amount: -50, date: '2026-03-10', category: 'food' }),
    tx({ id: '2', amount: -120, date: '2026-04-05', category: 'food' }),
    tx({ id: '3', amount: -10, date: '2026-05-02', category: 'food' }),
  ];
  expect(budgetMatchedTransactions(b, txns, { from: '2026-04-01', to: '2026-04-30' }).map((t) => t.id)).toEqual(['2']);
  const p = budgetProgress(b, txns, '2026-05-15');
  expect(budgetMatchedTransactions(b, txns, p).map((t) => t.id)).toEqual(['3']);
});

test('budgetCycleHistory reaches the header window at cycleWindow\'s step guard', () => {
  // 2012-01-01 + 5000 daily steps = 2025-09-09; the chart must not stop one step early.
  const b = budget({ frequency: 'daily', startDate: '2012-01-01', amount: 10, categoryIds: ['food'] });
  const today = '2025-09-09';
  const header = budgetProgress(b, [], today);
  const history = budgetCycleHistory(b, [], today);
  const last = history[history.length - 1];
  expect(header.from).toBe('2025-09-09');
  expect(last.from).toBe(header.from);
  expect(last.isCurrent).toBe(true);
});

test('budgetCycleHistory stops at the header cycle across a turnover boundary', () => {
  const b = budget({ frequency: 'monthly', startDate: '2026-05-01', startTime: '09:30', amount: 300 });
  // Bare date reads as midnight — before the 09:30 turnover, so still July's cycle.
  const before = budgetCycleHistory(b, [], '2026-08-01');
  const beforeLast = before[before.length - 1];
  expect(beforeLast.from).toBe('2026-07-01');
  expect(beforeLast.isCurrent).toBe(true);
  expect(beforeLast.from).toBe(budgetProgress(b, [], '2026-08-01').from);

  // Exactly at the turnover it is August's cycle.
  const at = budgetCycleHistory(b, [], '2026-08-01 09:30');
  const atLast = at[at.length - 1];
  expect(atLast.from).toBe('2026-08-01');
  expect(atLast.isCurrent).toBe(true);
  expect(atLast.from).toBe(budgetProgress(b, [], '2026-08-01 09:30').from);
});

test('budgetCycleHistory income goal ignores expense carry-forward', () => {
  const b = budget({
    type: 'income', amount: 5000, startDate: '2026-03-01', isRecurring: 1,
    carryForward: 300, categoryIds: ['salary'],
  });
  const pts = budgetCycleHistory(b, [], '2026-04-10');
  expect(pts.map((p) => p.base)).toEqual([5000, 5000]);
});

test('budgetMatchedTransactions orders newest first and enforces sign', () => {
  const b = budget({ amount: 100, startDate: '2026-04-01', categoryIds: ['food'] });
  const txns: Tx[] = [
    tx({ id: 'b', amount: -20, date: '2026-04-05', time: '08:00', category: 'food' }),
    tx({ id: 'a', amount: -30, date: '2026-04-05', time: '14:00', category: 'food' }),
    tx({ id: 'c', amount: -10, date: '2026-04-02', time: '12:00', category: 'food' }),
    tx({ id: 'inflow', amount: 50, date: '2026-04-06', category: 'food' }), // inflow excluded for expense
  ];
  const win = { from: '2026-04-01', to: '2026-04-30' };
  expect(budgetMatchedTransactions(b, txns, win).map((t) => t.id)).toEqual(['a', 'b', 'c']);

  const goal = budget({ type: 'income', amount: 500, startDate: '2026-04-01', isRecurring: 1, categoryIds: ['salary'] });
  const incomeTxns: Tx[] = [
    tx({ id: 'in', amount: 120, date: '2026-04-03', category: 'salary', kind: 'income' }),
    tx({ id: 'out', amount: -40, date: '2026-04-04', category: 'salary' }), // outflow excluded for income
  ];
  expect(budgetMatchedTransactions(goal, incomeTxns, win).map((t) => t.id)).toEqual(['in']);
});

// ---------------------------------------------------------------------------
// Refunds (#1052). The figures are pinned for both apps in select.fixtures.ts
// (`refund-*`); here is what a refund does to one budget, in one place.
// ---------------------------------------------------------------------------

const refunded = (amount: number, date: string, p: Partial<Tx> = {}) => tx({ amount, date, category: 'food', kind: 'refund', ...p });
const bought = (amount: number, date: string, p: Partial<Tx> = {}) => tx({ amount: -amount, date, category: 'food', kind: 'expense', ...p });

test('budgetProgress: a refund lowers what a spending budget has used', () => {
  const b = budget({ categoryIds: ['food'], amount: 400 });
  const used = (...txns: Tx[]) => budgetProgress(b, txns, '2026-05-20');
  expect(used(bought(300, '2026-05-03'), refunded(300, '2026-05-10'))).toMatchObject({ used: 0, remaining: 400, pct: 0, over: false });
  expect(used(bought(300, '2026-05-03'), refunded(100, '2026-05-10'))).toMatchObject({ used: 200, remaining: 200, pct: 50 });
  expect(used(bought(450, '2026-05-03'))).toMatchObject({ over: true });
  expect(used(bought(450, '2026-05-03'), refunded(100, '2026-05-10'))).toMatchObject({ used: 350, over: false });
  // Not confirmed yet, or not for this budget.
  expect(used(bought(300, '2026-05-03'), refunded(300, '2026-05-10', { pending: true })).used).toBe(300);
  expect(used(bought(300, '2026-05-03'), refunded(300, '2026-05-10', { category: 'transport' })).used).toBe(300);
});

test('budgetProgress goes below zero when more was refunded than spent', () => {
  const b = budget({ categoryIds: ['food'], amount: 400 });
  const p = budgetProgress(b, [bought(20, '2026-05-03'), refunded(120, '2026-05-10')], '2026-05-20');
  expect(p).toMatchObject({ used: -100, base: 400, remaining: 500, pct: -25, over: false });
  // Ties round away from zero, as Swift's .rounded() does.
  expect(budgetProgress(b, [refunded(10, '2026-05-10')], '2026-05-20').pct).toBe(-3);
  expect(budgetProgress(b, [bought(10, '2026-05-10')], '2026-05-20').pct).toBe(3);
});

test('a refund counts in the period of its own date, not the purchase\'s', () => {
  const b = budget({ categoryIds: ['food'], amount: 100, startDate: '2026-03-01' });
  const txns = [bought(300, '2026-03-28'), refunded(300, '2026-04-02'), bought(40, '2026-04-10')];
  const points = budgetCycleHistory(b, txns, '2026-04-20');
  expect(points.map((p) => [p.used, p.over])).toEqual([[300, true], [-260, false]]);
  expect(budgetProgress(b, txns, '2026-04-20').used).toBe(-260);
});

test('budgetMatchedTransactions lists the refunds, so the rows add up to the figure', () => {
  const b = budget({ categoryIds: ['food'], amount: 400 });
  const txns = [
    bought(300, '2026-05-03', { id: 'jacket' }),
    refunded(100, '2026-05-10', { id: 'back' }),
    refunded(50, '2026-05-11', { id: 'later', pending: true }),
    refunded(70, '2026-05-12', { id: 'bus', category: 'transport' }),
    tx({ id: 'gift', amount: 20, date: '2026-05-13', category: 'food', kind: 'income' }),
  ];
  const p = budgetProgress(b, txns, '2026-05-20');
  const rows = budgetMatchedTransactions(b, txns, p);
  expect(rows.map((t) => t.id)).toEqual(['back', 'jacket']);
  expect(-rows.reduce((sum, t) => sum + t.amount, 0)).toBe(p.used);
});
