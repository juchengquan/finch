// What Activity and Pending list, count and total (#1039).

import { describe, expect, test } from 'bun:test';
import { actionIds, activityFeed, activityRows, filterActivity, needsReview, NO_FILTER, type ActivityFilter } from '@/lib/activity';
import type { Tx } from '@/lib/store';
import { makeTx } from './dom.fixtures';

const TODAY = '2026-12-22';
const tx = (id: string, over: Partial<Tx> = {}) => makeTx({ id, entryId: `e-${id}`, ...over });

/** One purchase of 244.30, paid from two accounts: one entry, a leg per account. */
const costco = (over: Partial<Tx> = {}) => [
  tx('cc', { entryId: 'e-costco', merchant: 'Costco', amount: -180, nativeAmount: -180, account: 'chk', accountLegCount: 2, date: '2026-12-13', ...over }),
  tx('ev', { entryId: 'e-costco', merchant: 'Costco', amount: -64.3, nativeAmount: -64.3, account: 'sav', accountLegCount: 2, date: '2026-12-13', ...over }),
];
/** 500 moved between two accounts. The incoming leg is listed first. */
const transfer = (over: Partial<Tx> = {}, arrives = 500) => {
  const leg = { entryId: 'e-tr', transferGroupId: 'e-tr', kind: 'transfer', category: null, merchant: 'Transfer', accountLegCount: 2, date: '2026-12-06' } as const;
  return [tx('in', { ...leg, account: 'sav', amount: arrives, ...over }), tx('out', { ...leg, account: 'chk', amount: -500, ...over })];
};

const rowsOf = (txns: Tx[]) => activityRows(txns, 'personal');
const filtered = (txns: Tx[], filter: Partial<ActivityFilter>) => filterActivity(rowsOf(txns), { ...NO_FILTER, ...filter }, {});
const feedOf = (txns: Tx[], filter: Partial<ActivityFilter> = {}, limit = Infinity) => activityFeed(filtered(txns, filter), limit, TODAY);

describe('one row per transaction', () => {
  test('a purchase paid from two accounts is one row with the whole amount', () => {
    const rows = rowsOf(costco());
    expect(rows).toHaveLength(1);
    expect([rows[0].tx.amount, rows[0].total]).toEqual([-244.3, -244.3]);
    expect(rows[0].legs.map((l) => l.account)).toEqual(['chk', 'sav']);
    expect(actionIds(rows[0])).toEqual(['cc']);
  });

  test('so is one the iOS app keeps as an entry per card; both entries are behind it', () => {
    const rows = rowsOf([
      tx('a', { groupId: 'g', amount: -100, category: 'food', tags: ['x'], reviewedAt: '2026-12-02' }),
      tx('b', { groupId: 'g', amount: -40, category: 'veg', tags: ['y'], reviewedAt: null }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].tx.amount).toBe(-140);
    expect(rows[0].tx.tags).toEqual(['x', 'y']);
    expect(actionIds(rows[0])).toEqual(['a', 'b']);
    // One card nobody has looked at is enough.
    expect(needsReview(rows[0])).toBe(true);
    expect(rows[0].tx.reviewedAt).toBeNull();
  });

  test('its cards stay apart when one is confirmed or dated differently', () => {
    const cards = (over: Partial<Tx>) => rowsOf([tx('a', { groupId: 'g' }), tx('b', { groupId: 'g', ...over })]);
    expect(cards({ pending: true })).toHaveLength(2);
    expect(cards({ date: '2026-12-01' })).toHaveLength(2);
  });

  test('a transfer is one row, drawn as the money that left', () => {
    const [row] = rowsOf(transfer());
    expect(row.tx.id).toBe('out');
    expect(row.legs.map((l) => l.id)).toEqual(['out', 'in']);
    expect(row.total).toBe(0);
  });

  test('newest first by day and time, one ledger only', () => {
    const rows = rowsOf([
      tx('old', { date: '2026-12-01' }), tx('noon', { time: '12:00' }), tx('late', { time: '18:30' }),
      tx('untimed', { time: undefined }), tx('else', { ledgerId: 'family' }),
    ]);
    expect(rows.map((r) => r.tx.id)).toEqual(['late', 'noon', 'untimed', 'old']);
  });
});

describe('sections', () => {
  test('due and upcoming go by today, not the cached kind, and count a purchase or transfer once', () => {
    const { due, upcoming, sections } = feedOf([
      ...costco({ pending: true }),
      ...transfer({ pending: true }),
      tx('arrived', { pending: true, pendingKind: 'upcoming', date: TODAY }),
      tx('later', { pending: true, pendingKind: 'due', date: '2026-12-23' }),
      tx('posted'),
    ]);
    expect(due.map((r) => r.tx.id)).toEqual(['arrived', 'cc', 'out']);
    expect(upcoming.map((r) => r.tx.id)).toEqual(['later']);
    expect(sections.flatMap((s) => s.txns.map((r) => r.tx.id))).toEqual(['posted']);
  });

  test('pending rows are never paged and are in no month', () => {
    const { due, sections, remaining } = feedOf(
      [tx('a'), tx('b'), tx('c', { date: '2026-11-30' }), tx('p', { pending: true, date: '2026-01-01' })], {}, 1,
    );
    expect(due).toHaveLength(1);
    expect(sections.map((s) => s.month)).toEqual(['2026-12']);
    expect(remaining).toBe(2);
    // The month is whole even though its second row isn't drawn yet.
    expect(sections[0].moneyOut).toBe(-116.4);
  });
});

describe('month totals', () => {
  const history = [
    tx('pay', { kind: 'income', amount: 4000, category: null }),
    tx('shop', { amount: -100, tags: ['work'] }),
    ...costco({ tags: ['work'] }),
    ...transfer(),
  ];
  const december = (filter: Partial<ActivityFilter> = {}) => {
    const [month] = feedOf(history, filter).sections;
    return [month.moneyIn, month.moneyOut];
  };

  test('a transfer the list holds both sides of is in neither', () => {
    expect(december()).toEqual([4000, -344.3]);
  });
  test('what an exchange cost is left over from one', () => {
    const [month] = feedOf(transfer({}, 498)).sections;
    expect([month.moneyIn, month.moneyOut]).toEqual([0, -2]);
  });
  test('they follow the filter', () => {
    expect(december({ tagIds: ['work'] })).toEqual([0, -344.3]);
    expect(december({ minAmount: 200, maxAmount: 300 })).toEqual([0, -244.3]);
  });
  test('money in only: the side of a transfer that arrived is on its own, and counts', () => {
    expect(december({ direction: 'in' })).toEqual([4500, 0]);
    expect(feedOf(history, { direction: 'in' }).sections[0].txns.map((r) => r.tx.id)).toEqual(['pay', 'in']);
  });
});

describe('filters', () => {
  test('the amount is the one on the row: the whole purchase, not a card’s share', () => {
    expect(filtered(costco(), { minAmount: 200 })).toHaveLength(1);
    expect(filtered(costco(), { maxAmount: 200 })).toHaveLength(0);
  });
  test('limits in another currency are compared with the amount as it is printed in it', () => {
    const spent = tx('t', { amount: -16.97 });
    const amountIn = (amount: number, currency: string) => (currency === 'JPY' ? Math.round(amount / 0.0064) : null);
    const kept = (filter: Partial<ActivityFilter>) => filterActivity(rowsOf([spent]), { ...NO_FILTER, amountCurrency: 'JPY', ...filter }, { amountIn }).length;
    // Printed as 2,652 yen, which is 16.9728 dollars.
    expect([kept({ minAmount: 1000 }), kept({ minAmount: 2652, maxAmount: 2652 }), kept({ minAmount: 2653 }), kept({ maxAmount: 1000 })]).toEqual([1, 1, 0, 0]);
    // No rate: nothing to compare with, so nothing is hidden.
    expect(kept({ amountCurrency: 'KWD', minAmount: 1000 })).toBe(1);
  });
  test('dates include both ends', () => {
    const three = ['2026-12-01', '2026-12-02', '2026-12-03'].map((date) => tx(date, { date }));
    expect(filtered(three, { fromDate: '2026-12-02', toDate: '2026-12-02' }).map((r) => r.date)).toEqual(['2026-12-02']);
  });
  test('search reads names of categories and tags, on any part of a purchase', () => {
    const grid = rowsOf([tx('a', { groupId: 'g', category: 'food' }), tx('b', { groupId: 'g', category: 'veg' })]);
    expect(filterActivity(grid, { ...NO_FILTER, query: 'vegeta' }, { categories: { veg: 'Vegetables' } })).toHaveLength(1);
  });
  test('needs review: posted rows only', () => {
    const rows = [tx('new'), tx('seen', { reviewedAt: '2026-12-20' }), tx('p', { pending: true })];
    expect(filtered(rows, { review: true }).map((r) => r.tx.id)).toEqual(['new']);
  });
});
