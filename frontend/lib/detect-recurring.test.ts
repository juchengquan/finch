// The cases of FinchCore's DetectRecurringTests.swift, and what is counted.

import { expect, test } from 'bun:test';
import { detectRecurring } from '@/lib/detect-recurring';
import type { ScheduledTemplate, Tx } from '@/lib/store';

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
