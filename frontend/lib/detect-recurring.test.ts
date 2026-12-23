// The cases of FinchCore's DetectRecurringTests.swift, and what is counted.

import { expect, test } from 'bun:test';
import { detectRecurring } from '@/lib/detect-recurring';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import type { Tx } from '@/shared/types/transactions';

let n = 0;
const charge = (merchant: string, amount: number, date: string, over: Partial<Tx> = {}): Tx => ({
  id: `t${++n}`, merchant, category: 'food', amount, account: 'a1', date, pending: false, ledgerId: 'l1', kind: 'expense', ...over,
});
const monthly = (merchant: string, amount: number, over: Partial<Tx> = {}) =>
  ['2026-03-03', '2026-04-03', '2026-05-03', '2026-06-03'].map((d) => charge(merchant, amount, d, over));
const detect = (txns: Tx[], scheduled: ScheduledTemplate[] = [], today = '2026-06-20') => detectRecurring(txns, 'l1', today, scheduled);

test('a monthly charge is found, a one-off is not', () => {
  const out = detect([...monthly('Netflix', -15.99), charge('Random Shop', -42.1, '2026-05-10')]);
  expect(out).toEqual([{
    id: 'm:netflix', merchantName: 'Netflix', averageAmount: 15.99, averageAccountAmount: 15.99, cadence: 'monthly',
    monthlyEstimate: 15.99, occurrences: 4, lastDate: '2026-06-03', nextEstimatedDate: '2026-07-04',
    isScheduled: false, accountId: 'a1', categoryId: 'food',
  }]);
});

test('irregular gaps, and one that stopped long ago, are not', () => {
  expect(detect(['2026-06-01', '2026-06-02', '2026-06-19'].map((d) => charge('Cafe', -5, d)))).toEqual([]);
  expect(detect(['2025-01-05', '2025-02-05', '2025-03-05'].map((d) => charge('OldGym', -20, d)))).toEqual([]);
});

test('one that has a scheduled item says so: by a charge it posted, or by its name', () => {
  expect(detect(monthly('Rent', -1000, { sourceTemplateId: 'tmpl' }))[0].isScheduled).toBe(true);
  expect(detect(monthly('Spotify', -11.99), [{ name: ' spotify ' } as ScheduledTemplate])[0].isScheduled).toBe(true);
});

test('the usual account and category', () => {
  const txns = monthly('Netflix', -15.99, { category: 'ent' });
  txns[2].account = 'a2';
  expect(detect(txns)[0]).toMatchObject({ accountId: 'a1', categoryId: 'ent' });
});

test('a charge in another currency is steady in that one, shown in base and posted in the account’s', () => {
  const txns = monthly('Netflix JP', -9.69, { currency: 'JPY', nativeAmount: -1490, accountAmount: -9.69 });
  expect(detect(txns)[0]).toMatchObject({ averageAmount: 9.69, monthlyEstimate: 9.69, averageAccountAmount: 9.69 });
});

test('a purchase paid from two accounts is one charge of its whole amount', () => {
  const txns = ['2026-03-14', '2026-04-14', '2026-05-14'].flatMap((d, i) => [
    charge('Streamly', -30, d, { entryId: `e${i}` }), charge('Streamly', -20, d, { entryId: `e${i}`, account: 'a2' }),
  ]);
  expect(detect(txns, [], '2026-05-20')[0]).toMatchObject({ occurrences: 3, averageAmount: 50 });
});

test('pending rows, refunds, transfers and other ledgers do not count', () => {
  for (const over of [{ pending: true }, { kind: 'refund' as const }, { kind: 'transfer' as const }, { ledgerId: 'l2' }]) {
    expect(detect(monthly('X', -10, over))).toEqual([]);
  }
});

// ---- The thresholds, a step on each side, as Selectors.swift has them ----

const ymd = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);
const START = Date.parse('2024-01-01') / 86_400_000;
/** Charges with these gaps between them, looked at `later` days after the last. */
const spaced = (gaps: number[], { amounts = [], later = 0 }: { amounts?: number[]; later?: number } = {}) => {
  let day = START;
  const days = [day, ...gaps.map((gap) => (day += gap))];
  return detect(days.map((d, i) => charge('Shop', -(amounts[i] ?? 10), ymd(d))), [], ymd(day + later))[0];
};

test('which gap is which cadence, and what it comes to a month', () => {
  const cadences = Object.fromEntries([5, 6, 8, 9, 11, 12, 16, 17, 25, 26, 35, 36, 79, 80, 100, 101, 349, 350, 380, 381]
    .map((gap) => { const r = spaced([gap, gap]); return [gap, r ? `${r.cadence} ${r.monthlyEstimate}` : null]; }));
  expect(cadences).toEqual({
    5: null, 6: 'weekly 42.86', 8: 'weekly 42.86', 9: null, 11: null, 12: 'biweekly 21.43', 16: 'biweekly 21.43', 17: null,
    25: null, 26: 'monthly 10', 35: 'monthly 10', 36: null, 79: null, 80: 'quarterly 3.33', 100: 'quarterly 3.33', 101: null,
    349: null, 350: 'yearly 0.83', 380: 'yearly 0.83', 381: null,
  });
});

test('the usual gap is the median, in whole days; the next date is that far on', () => {
  expect(spaced([8, 7])).toMatchObject({ cadence: 'weekly', nextEstimatedDate: ymd(START + 15 + 7) });
  expect(spaced([30, 31, 28])).toMatchObject({ nextEstimatedDate: ymd(START + 89 + 30) });
  // Two on one day have no gap between them, and are two charges.
  expect(spaced([30, 0, 30])).toMatchObject({ occurrences: 4, cadence: 'monthly' });
});

test('one gap may be 40% off the usual one, not more', () => {
  expect([42, 43, 18, 17].map((odd) => !!spaced([30, 30, odd]))).toEqual([true, false, true, false]);
});

test('it is over once 1.6 of the usual gaps have passed', () => {
  expect([48, 49].map((later) => !!spaced([30, 30], { later }))).toEqual([true, false]);
  // 11.2 days, cut to 11.
  expect([11, 12].map((later) => !!spaced([7, 7], { later }))).toEqual([true, false]);
});

test('amounts that vary by 35% of their mean are too different', () => {
  // The deviation of 10 − d, 10 and 10 + d is d × √(2/3).
  expect([4.28, 4.29].map((d) => !!spaced([30, 30], { amounts: [10 - d, 10, 10 + d] }))).toEqual([true, false]);
  expect(spaced([30, 30], { amounts: [9, 10, 12] })).toMatchObject({ averageAmount: 10.33 });
});

test('two charges are not enough, and the dearest a month comes first, equals by name', () => {
  expect(spaced([30])).toBeUndefined();
  const out = detect([...monthly('Zoo', -5), ...monthly('Gym', -40), ...monthly('Ads', -5)]);
  expect(out.map((r) => r.merchantName)).toEqual(['Gym', 'Ads', 'Zoo']);
});

test('one merchant under two spellings is one, under its last name; a linked one goes by the link', () => {
  const [a, b, c] = ['2026-04-03', '2026-05-03', '2026-06-03'];
  expect(detect([charge('NETFLIX', -9, a), charge(' netflix ', -9, b), charge('Netflix', -9, c)])[0]).toMatchObject({ id: 'm:netflix', merchantName: 'Netflix', occurrences: 3 });
  const linked = (name: string, date: string) => charge(name, -9, date, { counterpartyId: 'cp1' });
  expect(detect([linked('A', a), linked('B', b), linked('C', c)])[0]).toMatchObject({ id: 'cp:cp1', merchantName: 'C' });
  expect(detect([charge('', -9, a), charge(' ', -9, b), charge('', -9, c)])).toEqual([]);
});
