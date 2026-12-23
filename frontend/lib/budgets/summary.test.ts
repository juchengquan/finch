import { expect, test } from 'bun:test';
import { budgetDay, budgetDaysLeft, budgetFigures, budgetPhase, endsBefore, budgetTone, sharedLimit, summarizeBudgets } from './summary';
import { budgetProgress, cycleWindow } from '@/shared/select';
import type { BudgetRow } from '@/shared/types/budgets';
import type { Tx } from '@/shared/types/transactions';

const TODAY = '2026-12-22';

const budget = (id: string, over: Partial<BudgetRow> = {}): BudgetRow => ({
  id, ledgerId: 'personal', groupId: null, notes: null, icon: null, color: null, name: id, type: 'expense', amount: 100,
  saved: 0, carryForward: 0, frequency: 'monthly', startDate: '2026-09-01', endDate: null, isRecurring: 1, rollover: 0,
  rolloverLimit: null, pendingAmount: null, lastRolledPeriod: null, accountIds: [], categoryIds: [id], warningPct: 80, ...over,
});
const goal = (id: string, over: Partial<BudgetRow> = {}) => budget(id, { type: 'income', isRecurring: 0, amount: 2000, ...over });
/** Money spent in the category the budget of the same name follows. */
const spend = (category: string, amount: number, over: Partial<Tx> = {}): Tx => ({
  id: `${category}-${amount}-${over.date ?? ''}`, merchant: 'M', category, account: 'chk', ledgerId: 'personal', amount: -amount, date: '2026-12-10', ...over,
});
const summary = (budgets: BudgetRow[], txns: Tx[] = [], { today = TODAY, currency = 'USD' } = {}) =>
  summarizeBudgets(budgetFigures(budgets, txns, today, [], currency), today, currency);
const NOTHING_LEFT_OUT = { spending: 0, spendingOver: 0, income: 0, notRunning: 0 };

test('summary: monthly, weekly and yearly budgets — only the commonest period is added up, and the rest is counted out', () => {
  const s = summary(
    [budget('food', { amount: 600 }), budget('rent', { amount: 1500 }), budget('coffee', { frequency: 'weekly', amount: 20 }), budget('insurance', { frequency: 'yearly', amount: 1200 })],
    [spend('food', 464.2), spend('rent', 1850), spend('coffee', 25, { date: TODAY }), spend('insurance', 300)],
  );
  expect(s.spending).toEqual({ period: 'monthly', used: 2314.2, base: 2100, remaining: -214.2, pct: 110, overCount: 1 });
  expect(s.leftOut).toEqual({ spending: 2, spendingOver: 1, income: 0, notRunning: 0 });
  expect(s.income).toBeNull();
});

test('summary: a tie goes to monthly, then to the shorter period, whatever the order or the amounts', () => {
  const of = (...frequencies: string[]) => {
    const budgets = frequencies.map((frequency, i) => budget(`${frequency}${i}`, { frequency, amount: 100 * (i + 1) }));
    const [a, b] = [summary(budgets), summary(budgets.toReversed())];
    expect(a).toEqual(b);
    return a.spending!.period;
  };
  expect(of('daily', 'monthly')).toBe('monthly');
  expect(of('weekly', 'daily')).toBe('daily');
  expect(of('yearly', 'monthly')).toBe('monthly');
  expect(of('yearly', 'weekly')).toBe('weekly');
  expect(of('quarterly', 'biweekly')).toBe('biweekly');
  // No tie: the commonest wins, also over monthly.
  expect(of('yearly', 'monthly', 'yearly')).toBe('yearly');
});

test('summary: only income goals', () => {
  const s = summary([goal('salary', { saved: 650 }), goal('bonus', { amount: 500 })], [spend('salary', -100), spend('bonus', -20)]);
  expect(s).toEqual({ spending: null, income: { period: 'once', used: 770, base: 2500, remaining: 1730, pct: 31 }, leftOut: NOTHING_LEFT_OUT });
});

test('summary: nothing over, and no budgets at all', () => {
  const s = summary([budget('food', { amount: 600 }), budget('fun')], [spend('food', 100), spend('fun', 100)]);
  // Exactly at the limit is not over.
  expect(s).toEqual({ spending: { period: 'monthly', used: 200, base: 700, remaining: 500, pct: 29, overCount: 0 }, income: null, leftOut: NOTHING_LEFT_OUT });
  expect(summary([])).toEqual({ spending: null, income: null, leftOut: NOTHING_LEFT_OUT });
});

test('summary: spending from a foreign-currency account counts in the ledger’s base currency', () => {
  const ramen = spend('food', 8.04, { account: 'yen', currency: 'JPY', nativeAmount: -1200, accountAmount: -1200 });
  expect(summary([budget('food')], [ramen]).spending).toMatchObject({ used: 8.04, base: 100, remaining: 91.96 });
  expect(summary([budget('food', { accountIds: ['yen'] })], [ramen, spend('food', 5)]).spending).toMatchObject({ used: 8.04 });
  // And the totals keep the base currency's own digits.
  const dinars = summary([budget('food', { amount: 10.005 }), budget('fun', { amount: 0.25 })], [spend('food', 1.125)], { currency: 'KWD' });
  expect(dinars.spending).toMatchObject({ used: 1.125, base: 10.255, remaining: 9.13 });
});

test('summary: a budget that started, or ends, in the middle of its period counts in full while it runs', () => {
  const s = summary([
    budget('new', { startDate: '2026-12-15' }),
    budget('ending', { endDate: TODAY }),
    budget('starting', { startDate: TODAY }),
    budget('later', { startDate: '2026-12-23' }),
    budget('over-now', { endDate: '2026-12-21' }),
    goal('past', { endDate: '2026-11-30', saved: 50 }),
  ]);
  expect(s.spending).toMatchObject({ base: 300 });
  expect(s.income).toBeNull();
  expect(s.leftOut).toEqual({ spending: 0, spendingOver: 0, income: 0, notRunning: 3 });
  expect(['2026-12-22', '2026-12-23', '2027-01-01'].map((day) => budgetPhase({ startDate: '2026-12-23', endDate: '2026-12-31' }, day))).toEqual(['upcoming', 'running', 'ended']);
});

test('summary: what rolled over is part of the limit, and a staged amount waits', () => {
  const s = summary([budget('food', { rollover: 1, carryForward: 40 }), budget('fun', { pendingAmount: 900 })], [spend('food', 130)]);
  expect(s.spending).toEqual({ period: 'monthly', used: 130, base: 240, remaining: 110, pct: 54, overCount: 0 });
});

test('summary: one-time budgets are added up only when none repeats; repeating income only without a goal', () => {
  const trip = budget('trip', { isRecurring: 0, amount: 900 });
  expect(summary([trip, budget('party', { isRecurring: 0 })]).spending).toMatchObject({ period: 'once', base: 1000 });
  const mixed = summary([trip, budget('party', { isRecurring: 0 }), budget('coffee', { frequency: 'weekly', amount: 20 })]);
  expect(mixed.spending).toMatchObject({ period: 'weekly', base: 20 });
  expect(mixed.leftOut.spending).toBe(2);
  const wages = goal('wages', { isRecurring: 1, amount: 4000 });
  expect(summary([wages]).income).toMatchObject({ period: 'monthly', base: 4000 });
  // Income that is left out is counted as income, also when its period is the spending's.
  expect(summary([wages, goal('car'), budget('food')])).toMatchObject({
    spending: { period: 'monthly', base: 100 }, income: { period: 'once', base: 2000 }, leftOut: { ...NOTHING_LEFT_OUT, income: 1 },
  });
});

test('the card adds up exactly what the rows print', () => {
  const budgets = [budget('a', { amount: 0.1 }), budget('b', { amount: 0.2 }), budget('c', { amount: 33.33, carryForward: 1.11 })];
  const txns = [spend('a', 0.3), spend('b', 0.1), spend('c', 12.34)];
  const rows = budgetFigures(budgets, txns, TODAY, [], 'USD');
  rows.forEach((r) => expect(r.progress).toEqual(budgetProgress(r.budget, txns, TODAY, [], 'USD')));
  const s = summarizeBudgets(rows, TODAY, 'USD').spending!;
  expect([s.used, s.base, s.remaining]).toEqual([12.74, 34.74, 22]);
  expect(s.overCount).toBe(rows.filter((r) => r.progress.over).length);
});

test('sharedLimit: only budgets of one kind over one period have a total', () => {
  const total = (...budgets: BudgetRow[]) => sharedLimit(budgetFigures(budgets, [], TODAY, [], 'USD'), TODAY, 'USD');
  const of = (...budgets: BudgetRow[]) => total(...budgets)?.limit ?? null;
  expect(of(budget('a'), budget('b', { carryForward: 5 }))).toBe(205);
  expect(of(budget('a'), budget('b', { frequency: 'weekly' }))).toBeNull();
  // Both say 'monthly', but a goal and a one-time budget don't repeat.
  expect(of(budget('a'), goal('b'))).toBeNull();
  expect(of(budget('a'), budget('b', { isRecurring: 0 }))).toBeNull();
  // The same period, but a limit and a target.
  expect(of(budget('a'), goal('b', { isRecurring: 1 }))).toBeNull();
  expect(of(goal('a'), goal('b'))).toBe(4000);
  expect(of()).toBeNull();
  // Only those running today, as on the card, and it says how many aren't.
  const ended = budget('old', { endDate: '2026-11-30' });
  const later = budget('new', { startDate: '2027-01-01', frequency: 'weekly', amount: 300 });
  expect(total(budget('a'), ended, later, budget('b', { amount: 240 }))).toEqual({ limit: 340, notRunning: 2 });
  expect(summary([budget('a'), ended, later, budget('b', { amount: 240 })]).spending!.base).toBe(340);
  expect(total(ended, later)).toBeNull();
});

test('days left counts today: all of the month on its first day, 1 on its last', () => {
  // As the app does: the period of a date, and the time of day beside it.
  const left = (day: string, startTime: string | null = null, time = '12:00') =>
    budgetDaysLeft(cycleWindow('monthly', '2026-12-01', day, null, 1, startTime), `${day} ${time}`);
  expect(left('2026-12-01')).toBe(31);
  expect(left('2026-12-22')).toBe(10);
  expect(left('2026-12-31')).toBe(1);
  expect(left('2027-01-01')).toBe(31);
  expect(budgetDaysLeft({ to: '2026-12-31' }, '2027-01-01')).toBe(0);
  // Across the days clocks change.
  expect(budgetDaysLeft({ to: '2026-11-30' }, '2026-10-20')).toBe(42);
  // Turning over at 09:30 on Jan 1: a 31-day cycle never has 32 days left.
  const jan1 = cycleWindow('monthly', '2026-12-01', '2027-01-01', null, 1, '09:30');
  expect(jan1).toMatchObject({ from: '2026-12-01', to: '2027-01-01' });
  expect(budgetDaysLeft(jan1, '2026-12-01 09:30')).toBe(31);
  expect(left('2026-12-31', '09:30')).toBe(1);
  // On the day itself there is one left until the time comes, and none from then on.
  expect(['00:00', '09:29', '09:30', '16:45'].map((time) => left('2027-01-01', '09:30', time))).toEqual([1, 1, 0, 0]);
  expect(left('2026-12-31', '00:00')).toBe(1);
});

test('an ended budget keeps the figures of its last day; one that ends inside its period is known', () => {
  const ended = budget('food', { endDate: '2026-11-30' });
  const txns = [spend('food', 80, { date: '2026-11-10' }), spend('food', 130)];
  expect(budgetFigures([ended], txns, TODAY, [], 'USD')[0].progress).toMatchObject({ from: '2026-11-01', used: 80, over: false });
  expect(budgetDay(ended, TODAY)).toBe('2026-11-30');
  expect([budget('a'), budget('b', { endDate: TODAY }), budget('c', { startDate: '2027-01-01' })].map((b) => budgetDay(b, TODAY))).toEqual([TODAY, TODAY, TODAY]);
  const december = { to: '2026-12-31' };
  expect(['2026-12-24', '2026-12-31', '2027-02-01', null].map((endDate) => endsBefore({ endDate }, december))).toEqual([true, false, false, false]);
});

test('budgetTone: 70 is amber, 90 still is, over is red, and income never warns', () => {
  const of = (pct: number, over = false) => budgetTone('expense', { pct, over });
  expect([of(69), of(70), of(90), of(91), of(100, true)]).toEqual(['success', 'warning', 'warning', 'destructive', 'destructive']);
  expect(budgetTone('income', { pct: 130, over: false })).toBe('success');
});

test('summary: a percentage on the half rounds away from zero, on the card as on the row', () => {
  // More refunded than spent: −12.5% of the budget.
  const rows = budgetFigures([budget('food', { amount: 80 })], [spend('food', -10, { kind: 'refund' })], TODAY, [], 'USD');
  expect(rows[0].progress.pct).toBe(-13);
  expect(summarizeBudgets(rows, TODAY, 'USD').spending!.pct).toBe(-13);
});
