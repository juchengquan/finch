// What Activity and Pending list, count and total (#1039).

import { describe, expect, test } from 'bun:test';
import {
  ACTIVITY_SORTS, actionIds, activityFeed, activityRows, filterActivity, filterCount, needsReview, NO_FILTER, recategorizableIds, shownInPart, type ActivityFilter,
} from '@/lib/activity';
import { rowsAt, transactionMonth } from '@/lib/month-cash';
import type { Tx } from '@/shared/types/transactions';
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

describe('one account', () => {
  const pair = [tx('half', { kind: 'interledger', category: null, amount: -70, interledgerLinkId: 'l' })];
  const all = [...costco(), ...transfer({}, 498), ...pair, tx('grid-a', { groupId: 'g', account: 'chk', amount: -10 }), tx('grid-b', { groupId: 'g', account: 'sav', amount: -20 })];
  const of = (accountId: string, filter: Partial<ActivityFilter> = {}) => filtered(all, { accountId, ...filter }).map((r) => [r.tx.id, r.tx.amount, r.total]);

  test('leaves its own part of each row, and that is what is totalled', () => {
    expect(of('chk')).toEqual([['half', -70, -70], ['grid-a', -10, -10], ['cc', -180, -180], ['out', -500, -500]]);
    expect(of('sav')).toEqual([['grid-b', -20, -20], ['ev', -64.3, -64.3], ['in', 498, 498]]);
    const [month] = feedOf(all, { accountId: 'sav' }).sections;
    expect([month.moneyIn, month.moneyOut]).toEqual([498, -84.3]);
  });
  test('amounts and direction are then its part’s too', () => {
    expect(of('sav', { minAmount: 60, maxAmount: 70 })).toEqual([['ev', -64.3, -64.3]]);
    expect(of('sav', { direction: 'in' })).toEqual([['in', 498, 498]]);
    expect(of('chk', { direction: 'in' })).toEqual([]);
  });
  test('a row says when it is only a part: acting on it acts on the whole entry', () => {
    const rows = filtered(all, { accountId: 'sav' });
    // The other card of an iOS purchase is an entry of its own, so that one isn't.
    expect(rows.map((r) => [r.tx.id, shownInPart(r)])).toEqual([['grid-b', false], ['ev', true], ['in', true]]);
    expect(filtered(all, {}).some(shownInPart)).toBe(false);
    expect(filtered(all, { direction: 'in' }).map(shownInPart)).toEqual([true]);
  });
});

describe('more filters', () => {
  test('a category takes those under it, and any part of a split', () => {
    const tree = [{ id: 'food', parentId: null }, { id: 'veg', parentId: 'food' }, { id: 'root', parentId: 'veg' }, { id: 'shop', parentId: null }];
    const part = (categoryId: string | null, amount: number) => ({ id: `s-${categoryId}`, categoryId, amount, amountBase: amount, description: null });
    const rows = rowsOf([
      tx('top'), tx('deep', { category: 'root' }), tx('other', { category: 'shop' }), tx('none', { category: null }),
      tx('split', { category: 'shop', amount: -90, splits: [part('shop', -60), part('root', -30)] }),
    ]);
    const of = (categoryId: string) => filterActivity(rows, { ...NO_FILTER, categoryId }, { tree }).map((r) => [r.tx.id, r.total]);
    expect(of('food')).toEqual([['top', -58.2], ['deep', -58.2], ['split', -90]]);
    expect(of('root').map(([id]) => id)).toEqual(['deep', 'split']);
    expect(of('shop').map(([id]) => id)).toEqual(['other', 'split']);
  });
  test('tags: any of them, or all', () => {
    const txns = [tx('a', { tags: ['x'] }), tx('b', { tags: ['x', 'y'] }), tx('c')];
    expect(filtered(txns, { tagIds: ['x', 'y'] }).map((r) => r.tx.id)).toEqual(['a', 'b']);
    expect(filtered(txns, { tagIds: ['x', 'y'], tagsMatch: 'all' }).map((r) => r.tx.id)).toEqual(['b']);
  });
  test('a merchant: linked to it, or only named after it', () => {
    const rows = rowsOf([tx('linked', { merchant: 'TGT 123', counterpartyId: 'm1' }), tx('named', { merchant: ' target' }), tx('else', { merchant: 'Target', counterpartyId: 'm2' })]);
    const merchants = [{ id: 'm1', name: 'Target' }, { id: 'm2', name: 'Other' }];
    expect(filterActivity(rows, { ...NO_FILTER, merchantId: 'm1' }, { merchants }).map((r) => r.tx.id)).toEqual(['linked', 'named']);
  });
  test('status, and money out of both sides of a transfer', () => {
    const txns = [tx('p', { pending: true }), tx('done'), ...transfer()];
    expect(filtered(txns, { status: 'pending' }).map((r) => r.tx.id)).toEqual(['p']);
    expect(filtered(txns, { status: 'posted' }).map((r) => r.tx.id)).toEqual(['done', 'out']);
    expect(filtered(txns, { direction: 'out', status: 'posted' }).map((r) => [r.tx.id, r.legs.length, r.total])).toEqual([['done', 1, -58.2], ['out', 1, -500]]);
  });
  test('how many are on: each once, and not the search or the review queue', () => {
    expect(filterCount({ ...NO_FILTER, query: 'x', review: true, tagsMatch: 'all' })).toBe(0);
    expect(filterCount({ ...NO_FILTER, minAmount: 0, tagIds: ['a', 'b'], accountId: 'chk', fromDate: '2026-01-01', direction: 'in' })).toBe(5);
  });
});

test('what can be given another category: not a transfer, split, adjustment, or purchase on several accounts', () => {
  const split = [{ id: 's1', categoryId: 'a', amount: -1, amountBase: -1, description: null }, { id: 's2', categoryId: 'b', amount: -1, amountBase: -1, description: null }];
  const ids = (...txns: Tx[]) => rowsOf(txns).flatMap(recategorizableIds);
  expect(ids(tx('e'), tx('i', { kind: 'income' }), tx('r', { kind: 'refund' }), tx('p', { pending: true }))).toEqual(['e', 'i', 'r', 'p']);
  expect(ids(...transfer(), ...costco(), tx('s', { splits: split }), tx('a', { kind: 'adjustment' }), tx('x', { kind: 'interledger' }))).toEqual([]);
  // Of an iOS purchase, the cards that have a single category.
  expect(ids(tx('a', { groupId: 'g' }), tx('b', { groupId: 'g', splits: split }), tx('c', { groupId: 'g' }))).toEqual(['a', 'c']);
});

describe('sorting', () => {
  const txns = [
    tx('d1', { date: '2026-12-20', amount: -10 }), tx('d2', { date: '2026-12-10', amount: 300, kind: 'income' }), tx('d3', { date: '2026-12-05', amount: -10 }),
    tx('n1', { date: '2026-11-20', amount: -200 }), tx('n2', { date: '2026-11-10', amount: -5 }), tx('wait', { date: '2026-12-01', pending: true, amount: -999 }),
  ];
  const order = (sort: (typeof ACTIVITY_SORTS)[number], byMonth: boolean, limit = Infinity) => {
    const feed = activityFeed(rowsOf(txns), limit, TODAY, { sort, byMonth });
    expect(feed.due.map((r) => r.tx.id)).toEqual(['wait']);
    return [feed.sections.map((s) => s.txns.map((r) => r.tx.id).join(' ')), feed.list.map((r) => r.tx.id).join(' '), feed.remaining];
  };
  test('by month: within each month by size, months newest first; oldest turns them round', () => {
    expect(order('newest', true)).toEqual([['d1 d2 d3', 'n1 n2'], '', 0]);
    expect(order('oldest', true)).toEqual([['n2 n1', 'd3 d2 d1'], '', 0]);
    expect(order('largest', true)).toEqual([['d2 d1 d3', 'n1 n2'], '', 0]);
    expect(order('smallest', true)).toEqual([['d1 d3 d2', 'n2 n1'], '', 0]);
  });
  test('as one list: over all of it, paged', () => {
    expect(order('largest', false)).toEqual([[], 'd2 n1 d1 d3 n2', 0]);
    expect(order('smallest', false, 2)).toEqual([[], 'n2 d1', 3]);
  });
  test('a page that ends inside a month doesn’t change that month’s totals', () => {
    for (const sort of ACTIVITY_SORTS) {
      for (const section of activityFeed(rowsOf(txns), 1, TODAY, { sort }).sections) {
        const whole = activityFeed(rowsOf(txns), Infinity, TODAY, { sort }).sections.find((s) => s.month === section.month)!;
        expect([section.moneyIn, section.moneyOut]).toEqual([whole.moneyIn, whole.moneyOut]);
      }
    }
  });
});

describe('the calendar', () => {
  const txns = [
    ...costco(), ...transfer({}, 498), tx('pay', { kind: 'income', amount: 4000, date: '2026-12-13' }), tx('back', { kind: 'refund', amount: 20.1, date: '2026-12-13' }),
    tx('a', { amount: -0.1, date: '2026-12-01' }), tx('b', { amount: -0.2, date: '2026-12-01' }), tx('wait', { pending: true, amount: -7, date: '2026-12-13' }),
    tx('nov', { amount: -5, date: '2026-11-30' }),
  ];
  test('a month’s totals are the list’s, under any filter', () => {
    const filters: Partial<ActivityFilter>[] = [{}, { accountId: 'sav' }, { accountId: 'chk' }, { direction: 'in' }, { direction: 'out' }, { minAmount: 50 }, { status: 'pending' }];
    for (const filter of filters) {
      const rows = filtered(txns, filter);
      for (const month of ['2026-12', '2026-11', '2026-10']) {
        const said = transactionMonth(rows, month, (r) => r.total);
        const section = activityFeed(rows, Infinity, TODAY).sections.find((s) => s.month === month);
        expect({ filter, month, sums: [said.moneyIn, Math.abs(said.moneyOut)] }).toEqual({ filter, month, sums: [section?.moneyIn ?? 0, section ? Math.abs(section.moneyOut) : 0] });
      }
    }
  });
  test('a day has its rows, pending ones too, split by direction', () => {
    const { days, pending } = transactionMonth(rowsOf(txns), '2026-12', (r) => r.total);
    expect(pending).toBe(1);
    expect(days.get('2026-12-13')).toEqual({ moneyIn: 4020.1, moneyOut: 251.3, others: 0, count: 4 });
    expect(days.get('2026-12-01')).toEqual({ moneyIn: 0, moneyOut: 0.3, others: 0, count: 2 });
    // What the exchange cost.
    expect(days.get('2026-12-06')).toEqual({ moneyIn: 0, moneyOut: 2, others: 0, count: 1 });
    expect(transactionMonth(rowsOf(transfer()), '2026-12', (r) => r.total).days.get('2026-12-06')).toEqual({ moneyIn: 0, moneyOut: 0, others: 1, count: 1 });
  });
  test('the rows under it are the day’s, or the month’s', () => {
    const rows = rowsOf(txns);
    expect(rowsAt(rows, { month: '2026-12', day: '2026-12-01' }).map((r) => r.tx.id)).toEqual(['a', 'b']);
    expect(rowsAt(rows, { month: '2026-11', day: null }).map((r) => r.tx.id)).toEqual(['nov']);
  });
});
