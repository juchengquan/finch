import { expect, test } from 'bun:test';
import { balanceChanges, isOpen, monthCash, monthOccurrences, postBlock, scheduledGroups, scheduledItem, shiftMonth, type ScheduledContext } from '@/lib/scheduled';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import type { AccountRow } from '@/shared/types/accounts';

const item = (over: Partial<ScheduledTemplate> = {}): ScheduledTemplate => ({
  id: 'x', ledgerId: 'personal', name: over.id ?? 'x', type: 'expense', amount: 10, frequency: 'monthly', dayOfMonth: 1,
  accountId: 'usd', account: 'USD', autoPost: 0, nextRun: '', lastRun: '', startDate: '2026-01-01', ...over,
});
const at = (today: string, posted: Record<string, 'done' | 'pending'> = {}, skips: Record<string, string[]> = {}): ScheduledContext =>
  ({ today, skips, posted: new Map(Object.entries(posted).map(([key, state]) => [key, state === 'pending'])) });
/** Every one of these dates of `id`, posted. */
const paid = (id: string, ...dates: string[]) => Object.fromEntries(dates.map((d) => [`${id}|${d}`, 'done' as const]));

const accounts = ['USD', 'EUR', 'JPY', 'KRW'].map((currency) => ({ id: currency.toLowerCase(), currency }) as AccountRow);
const rates = [
  { currency: 'EUR', date: '2026-04-10', rate: 1.1, source: 'ECB' },
  { currency: 'EUR', date: '2026-05-15', rate: 1.2, source: 'ECB' },
];
const cash = (items: ScheduledTemplate[], month: string, ctx: ScheduledContext, base = 'USD') =>
  monthCash(monthOccurrences(items, month, ctx), base, { accounts, rates });
const dates = (items: ScheduledTemplate[], month: string, ctx: ScheduledContext) =>
  monthOccurrences(items, month, ctx).map((o) => `${o.date.slice(8)} ${o.state}`);

test('a month and its days: several times a month, skipped, posted, foreign, varying, transfers and no rate', () => {
  const items = [
    item({ id: 'class', frequency: 'weekly', weekDay: 1, amount: 25 }), // Mondays: 4, 11, 18, 25
    item({ id: 'hotel', accountId: 'eur', amount: 100, dayOfMonth: 11 }),
    item({ id: 'pay', type: 'income', amount: 4200, dayOfMonth: 11 }),
    item({ id: 'power', amount: null, dayOfMonth: 11 }),
    item({ id: 'save', type: 'transfer', amount: 500, fromAccountId: 'usd', dayOfMonth: 20 }),
    item({ id: 'seoul', name: 'Seoul rent', accountId: 'krw', amount: 500000, dayOfMonth: 20 }),
  ];
  const month = cash(items, '2026-05', at('2026-05-12', { 'class|2026-05-04': 'done', 'class|2026-05-11': 'pending' }, { class: ['2026-05-18'] }));
  expect(Object.fromEntries(month.days)).toEqual({
    '2026-05-04': { moneyIn: 0, moneyOut: 25, others: 0 },
    // 25 and €100 at the rate of the 11th (1.10, from April), not at the newer 1.20.
    '2026-05-11': { moneyIn: 4200, moneyOut: 135, others: 1 },
    '2026-05-20': { moneyIn: 0, moneyOut: 0, others: 2 },
    '2026-05-25': { moneyIn: 0, moneyOut: 25, others: 0 },
  });
  expect([month.moneyIn, month.moneyOut]).toEqual([4200, 185]);
  expect(month.unrated).toEqual([{ id: 'seoul', name: 'Seoul rent', currency: 'KRW' }]);
});

test('the month is the sum of its days, in the base currency’s own units', () => {
  const daily = item({ id: 'd', frequency: 'daily', accountId: 'eur', amount: 0.33 });
  const month = cash([daily], '2026-05', at('2026-05-12'), 'JPY');
  expect(month.moneyOut).toBe([...month.days.values()].reduce((sum, day) => sum + day.moneyOut, 0));
  expect(Number.isInteger(month.moneyOut)).toBe(true);
  expect(month.days.size).toBe(31);
});

test('items that start or end inside the month count only from and up to those days', () => {
  const ctx = at('2026-05-12');
  const weekly = { frequency: 'weekly', weekDay: 1, amount: 25 } as const;
  expect(cash([item({ ...weekly, startDate: '2026-05-12' })], '2026-05', ctx).moneyOut).toBe(50); // 18, 25
  expect(cash([item({ ...weekly, endDate: '2026-05-11T09:00' })], '2026-05', ctx).moneyOut).toBe(50); // 4, 11
  expect(cash([item({ frequency: 'once', startDate: '2026-05-30' })], '2026-05', ctx).moneyOut).toBe(10);
  expect(cash([item({ frequency: 'once', startDate: '2026-05-30' })], '2026-06', ctx).moneyOut).toBe(0);
});

test('past and future months hold what is scheduled in them, and a month end takes the last day', () => {
  const rent = item({ id: 'rent', dayOfMonth: 31, amount: 1850 });
  const ctx = at('2026-05-12', paid('rent', '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'));
  expect(dates([rent], '2026-02', ctx)).toEqual(['28 done']);
  expect(dates([rent], '2026-04', ctx)).toEqual(['30 done']);
  expect(dates([rent], '2027-02', ctx)).toEqual(['28 upcoming']);
  for (const month of ['2026-02', '2026-04', '2027-02']) expect(cash([rent], month, ctx).moneyOut).toBe(1850);
  expect(cash([rent], '2025-12', ctx).moneyOut).toBe(0);
  const quarterly = item({ frequency: 'quarterly', startDate: '2025-11-30' });
  expect(['2026-01', '2026-02', '2026-03', '2026-05'].map((m) => dates([quarterly], m, ctx).length)).toEqual([0, 1, 0, 1]);
});

test('a plan’s dates stop with its payments; a skipped one is made up at the end', () => {
  const plan = item({ id: 'p', installmentTotal: 4, startDate: '2026-04-01' });
  const ctx = at('2026-05-12', paid('p', '2026-04-01', '2026-05-01'));
  const months = ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'];
  const shown = (c: ScheduledContext) => months.map((m) => dates([plan], m, c)[0] ?? '');
  expect(shown(ctx)).toEqual(['01 done', '01 done', '01 upcoming', '01 upcoming', '', '']);
  expect(shown({ ...ctx, skips: { p: ['2026-06-01'] } })).toEqual(['01 done', '01 done', '01 skipped', '01 upcoming', '01 upcoming', '']);
  expect(cash([plan], '2026-08', ctx).moneyOut).toBe(0);
  // The engine's other cap, over several dates of one month.
  const thrice = item({ id: 't', frequency: 'weekly', weekDay: 1, startDate: '2026-05-04', maxExecutions: 3 });
  expect(dates([thrice], '2026-05', at('2026-05-12', paid('t', '2026-05-04')))).toEqual(['04 done', '11 overdue', '18 upcoming']);
});

test('each date’s state: overdue is still owed, lapsed is older than the last one settled', () => {
  const weekly = item({ id: 'w', frequency: 'weekly', weekDay: 1, amount: null, startDate: '2026-05-04' });
  expect(dates([weekly], '2026-05', at('2026-05-18'))).toEqual(['04 overdue', '11 overdue', '18 upcoming', '25 upcoming']);
  expect(dates([weekly], '2026-05', at('2026-05-20', { 'w|2026-05-11': 'pending' }))).toEqual(['04 lapsed', '11 pending', '18 overdue', '25 upcoming']);
  // Posted wins over a skip.
  const ctx = at('2026-05-05', { 'w|2026-05-04': 'done' }, { w: ['2026-05-04', '2026-05-11'] });
  expect(dates([weekly], '2026-05', ctx)).toEqual(['04 done', '11 skipped', '18 upcoming', '25 upcoming']);
  expect((['upcoming', 'overdue', 'lapsed', 'pending', 'done', 'skipped'] as const).filter(isOpen)).toEqual(['upcoming', 'overdue', 'lapsed']);
});

test('an old date unskipped has lapsed and leaves the plan’s next payment where it was, because no load books it', () => {
  const weekly = item({ id: 'w', frequency: 'weekly', weekDay: 1, startDate: '2026-11-02' });
  const settled = paid('w', '2026-11-02', '2026-11-16', '2026-11-23');
  const ctx = at('2026-11-24', settled);
  expect(dates([weekly], '2026-11', { ...ctx, skips: { w: ['2026-11-09'] } })).toEqual(['02 done', '09 skipped', '16 done', '23 done', '30 upcoming']);
  expect(dates([weekly], '2026-11', ctx)).toEqual(['02 done', '09 lapsed', '16 done', '23 done', '30 upcoming']);
  expect(scheduledItem(weekly, ctx).due).toEqual({ date: '2026-11-30', overdue: false });

  const plan = item({ id: 'p', installmentTotal: 3, dayOfMonth: 2, startDate: '2026-10-02' });
  const three = at('2026-12-22', paid('p', '2026-11-02', '2026-12-02'));
  const months = ['2026-10', '2026-11', '2026-12', '2027-01'];
  expect(months.map((m) => dates([plan], m, three))).toEqual([['02 lapsed'], ['02 done'], ['02 done'], ['02 upcoming']]);
  expect(months.map((m) => dates([plan], m, { ...three, skips: { p: ['2026-10-02'] } }))).toEqual([['02 skipped'], ['02 done'], ['02 done'], ['02 upcoming']]);
});

test('an auto-post item owes nothing before the day it was first covered, and everything after', () => {
  const old = item({ id: 'a', autoPost: 1, startDate: '2026-01-01', autoPostSince: '2026-10-15' });
  const ctx = at('2026-12-22');
  expect(['2026-10', '2026-11', '2026-12'].map((m) => dates([old], m, ctx))).toEqual([['01 lapsed'], ['01 overdue'], ['01 overdue']]);
  expect(scheduledItem(old, ctx).due).toEqual({ date: '2026-11-01', overdue: true });
  // A later payment is a later floor; and it says nothing of an item confirmed by hand.
  expect(scheduledItem(old, at('2026-12-22', paid('a', '2026-12-01'))).due).toEqual({ date: '2027-01-01', overdue: false });
  expect(scheduledItem({ ...old, autoPost: 0 }, ctx).due).toEqual({ date: '2026-01-01', overdue: true });
});

test('refused dates: only those that can still be posted', () => {
  const t = item({ id: 'w', dayOfMonth: 1, startDate: '2026-08-01', refused: ['2026-08-01', '2026-09-01', '2026-10-01'] });
  const refused = (over: Partial<ScheduledTemplate>, ctx: ScheduledContext) => scheduledItem({ ...t, ...over }, ctx).refused;
  const ctx = at('2026-12-22', paid('w', '2026-08-01', '2026-12-01'));
  expect(refused({}, ctx)).toEqual(['2026-09-01', '2026-10-01']);
  // Its day moved, so the calendar has none of them; its plan is paid, so none is owed.
  expect(refused({ dayOfMonth: 5 }, ctx)).toEqual([]);
  expect(refused({ installmentTotal: 2 }, ctx)).toEqual([]);
});

test('posted by hand, an old date stays in sight without taking a payment or counting as money', () => {
  const splits = [{ accountId: 'usd', account: '', pct: 100, abs: null, label: '' }];
  const plan = item({ id: 'p', type: 'income', splits, installmentTotal: 3, dayOfMonth: 2, startDate: '2026-10-02' });
  const ctx = at('2026-12-22', paid('p', '2026-11-02', '2026-12-02'));
  expect(['2026-10', '2027-01', '2027-02'].map((m) => dates([plan], m, ctx))).toEqual([['02 lapsed'], ['02 upcoming'], []]);
  expect(scheduledItem(plan, ctx).due).toEqual({ date: '2027-01-02', overdue: false });
  expect(cash([plan], '2026-10', ctx)).toMatchObject({ moneyIn: 0, days: new Map([['2026-10-02', { moneyIn: 0, moneyOut: 0, others: 1 }]]) });
  // Nor is it there once the plan has no payment left for it.
  expect(dates([plan], '2026-10', at('2027-01-05', paid('p', '2026-11-02', '2026-12-02', '2027-01-02')))).toEqual([]);
});

test('split income counts, and changes the accounts, by its shares: 60% and 30% is 90%', () => {
  const split = (accountId: string, pct: number, abs: number | null = null) => ({ accountId, account: '', pct, abs, label: '' });
  const bonus = item({ id: 'b', type: 'income', amount: 1000, startDate: '2026-05-20', dayOfMonth: 20, splits: [split('usd', 60), split('eur', 30)] });
  const ctx = at('2026-05-12');
  expect(cash([bonus], '2026-05', ctx).moneyIn).toBe(960); // 600 + €300 at 1.20
  expect(balanceChanges(bonus, '2026-05-20', { accounts, rates })).toEqual([
    { accountId: 'usd', amount: 600, currency: 'USD' }, { accountId: 'eur', amount: 300, currency: 'EUR' },
  ]);
  const fixed = item({ ...bonus, splits: [split('usd', 60, 250), split('eur', 0)] });
  expect(cash([fixed], '2026-05', ctx).moneyIn).toBe(250);
  // One share without a rate: the server refuses all of it.
  const won = item({ ...bonus, name: 'Bonus', splits: [split('usd', 60), split('krw', 30)] });
  expect(cash([won], '2026-05', ctx)).toMatchObject({ moneyIn: 0, unrated: [{ id: 'b', name: 'Bonus', currency: 'KRW' }] });
});

test('what a post changes: money out of one account, a transfer in both, each in its currency', () => {
  const fx = { accounts, rates };
  expect(balanceChanges(item({ amount: 25 }), '2026-05-20', fx)).toEqual([{ accountId: 'usd', amount: -25, currency: 'USD' }]);
  const move = (to: string) => item({ type: 'transfer', amount: 120, fromAccountId: 'usd', accountId: to });
  expect(balanceChanges(move('eur'), '2026-05-20', fx)).toEqual([
    { accountId: 'usd', amount: -120, currency: 'USD' }, { accountId: 'eur', amount: 100, currency: 'EUR' },
  ]);
  expect(balanceChanges(move('krw'), '2026-05-20', fx)[1]).toEqual({ accountId: 'krw', amount: null, currency: 'KRW' });
});

test('next due: today is not overdue, a posted, pending or skipped date is passed over', () => {
  const rent = item({ id: 'r', startDate: '2026-05-01' });
  const due = (ctx: ScheduledContext) => scheduledItem(rent, ctx).due;
  const paidToMay = paid('r', '2026-05-01');
  expect(due(at('2026-06-01', paidToMay))).toEqual({ date: '2026-06-01', overdue: false });
  expect(due(at('2026-06-02', paidToMay))).toEqual({ date: '2026-06-01', overdue: true });
  expect(due(at('2026-06-02', { ...paidToMay, 'r|2026-06-01': 'pending' }))).toEqual({ date: '2026-07-01', overdue: false });
  expect(due(at('2026-05-20', paidToMay, { r: ['2026-06-01'] }))).toEqual({ date: '2026-07-01', overdue: false });
  // Waiting for its first date, however far off.
  expect(scheduledItem(item({ startDate: '2029-02-01' }), at('2026-05-20')).due).toEqual({ date: '2029-02-01', overdue: false });
});

test('ended: finished, past its end, a one-off that is done, or nothing left but skipped dates', () => {
  const ended = (t: ScheduledTemplate, ctx: ScheduledContext) => {
    const { due, ended: why } = scheduledItem(t, ctx);
    expect(due).toBeNull();
    return why;
  };
  expect(ended(item({ id: 'p', installmentTotal: 1, startDate: '2026-05-01' }), at('2026-05-12', paid('p', '2026-05-01')))).toEqual({ why: 'complete' });
  expect(ended(item({ id: 'e', startDate: '2026-04-01', endDate: '2026-04-30' }), at('2026-05-12', paid('e', '2026-04-01')))).toEqual({ why: 'ended', date: '2026-04-30' });
  expect(ended(item({ id: 'o', frequency: 'once', startDate: '2026-05-20' }), at('2026-05-12', paid('o', '2026-05-20')))).toEqual({ why: 'ended', date: '2026-05-20' });
  expect(ended(item({ id: 'o', frequency: 'once', startDate: '2026-05-20' }), at('2026-05-12', {}, { o: ['2026-05-20'] }))).toEqual({ why: 'nothingLeft' });
  expect(ended(item({ id: 'l', startDate: '2026-05-01', endDate: '2026-05-31' }), at('2026-05-12', paid('l', '2026-05-01')))).toEqual({ why: 'nothingLeft' });
  // Past its end, but its last date was never settled: still owed.
  expect(scheduledItem(item({ id: 'e', startDate: '2026-03-01', endDate: '2026-04-30' }), at('2026-05-12', paid('e', '2026-03-01'))).due).toEqual({ date: '2026-04-01', overdue: true });
});

test('the list: by next due month across a year end, overdue in its own month, ended last', () => {
  const ctx = at('2026-12-22', { ...paid('rent', '2026-12-01'), ...paid('gym', '2026-12-15'), ...paid('old', '2026-11-01') });
  const groups = scheduledGroups([
    item({ id: 'gym', dayOfMonth: 15, startDate: '2026-12-15' }),
    item({ id: 'old', startDate: '2026-11-01', endDate: '2026-11-30' }),
    item({ id: 'rent', startDate: '2026-12-01' }),
    item({ id: 'also-15', dayOfMonth: 15, startDate: '2027-01-15' }),
    item({ id: 'power', amount: null, startDate: '2026-11-18', dayOfMonth: 18 }),
    item({ id: 'music', dayOfMonth: 25, startDate: '2026-12-25' }),
  ].map((t) => scheduledItem(t, ctx)));
  expect(groups.map((g) => [g.month, ...g.items.map((i) => i.template.id)])).toEqual([
    ['2026-11', 'power'], ['2026-12', 'music'], ['2027-01', 'rent', 'also-15', 'gym'], [null, 'old'],
  ]);
  expect(groups[0].items[0].due!.overdue).toBe(true);
});

test('an item knows what waits to be confirmed, and the skips that still matter', () => {
  const t = item({ id: 'r' });
  const ctx = at('2026-05-12', { 'r|2026-04-01': 'pending', 'r|2026-05-01': 'pending', 'rr|2026-05-01': 'pending' }, { r: ['2026-03-01', '2026-06-01', '2026-07-01'] });
  expect(scheduledItem(t, ctx)).toMatchObject({ pending: ['2026-04-01', '2026-05-01'], skipping: ['2026-06-01', '2026-07-01'], lastSkip: '2026-07-01' });
  // The one just passed is still this cycle's (May 1 is nearer than June 1).
  expect(scheduledItem(t, at('2026-05-03', {}, { r: ['2026-03-01', '2026-05-01'] })).skipping).toEqual(['2026-05-01']);
  expect(scheduledItem(t, at('2026-05-03', {}, { r: ['2026-03-01'] }))).toMatchObject({ skipping: [], lastSkip: '2026-03-01' });
});

test('Post is not offered without a fixed amount, or for a transfer from nowhere', () => {
  expect(postBlock(item())).toBeNull();
  // Without an amount it is posted from the add form, which asks for it.
  expect(postBlock(item({ amount: null }))).toBeNull();
  expect(postBlock(item({ type: 'transfer', amount: null, fromAccountId: 'usd' }))).toBeNull();
  expect(postBlock(item({ type: 'transfer' }))).toBe('missingAccount');
  expect(postBlock(item({ type: 'transfer', fromAccountId: 'usd' }))).toBeNull();
});

test('shiftMonth crosses years both ways', () => {
  expect([shiftMonth('2026-12', 1), shiftMonth('2026-01', -1), shiftMonth('2026-05', 0)]).toEqual(['2027-01', '2025-12', '2026-05']);
});
