// The count on a category's, tag's or merchant's row and the list that row opens are
// the same purchases, by the same rule.

import { test, expect } from 'bun:test';
import { makeTx } from './dom.fixtures';
import { filedCounts, filedTotals, filedTransactions, type FiledKind } from '@/lib/filed';
import type { Tx } from '@/shared/types/transactions';

const share = (categoryId: string, amountBase: number) => ({ id: categoryId, categoryId, amount: amountBase, amountBase, description: null });
const merchants = [{ id: 'm1', name: 'Target' }, { id: 'm2', name: 'Uber' }];

const txns: Tx[] = [
  makeTx({ id: 'plain', category: 'food', tags: ['biz'], amount: -10 }),
  // One purchase paid from two accounts: two rows, one entry.
  makeTx({ id: 'two-a', entryId: 'two', category: 'food', tags: ['biz'], amount: -30, date: '2026-12-10' }),
  makeTx({ id: 'two-b', entryId: 'two', category: 'food', tags: ['biz'], amount: -20, date: '2026-12-10', account: 'sav' }),
  makeTx({ id: 'split', category: 'food', amount: -100, date: '2026-12-05', splits: [share('food', -70), share('home', -30)] }),
  // An iOS purchase split by card and by category: an entry per card.
  makeTx({ id: 'grid-a', groupId: 'g', category: 'food', amount: -60, date: '2026-12-01', splits: [share('food', -40), share('home', -20)] }),
  makeTx({ id: 'grid-b', groupId: 'g', category: 'food', amount: -40, date: '2026-12-01', splits: [share('food', -30), share('home', -10)] }),
  makeTx({ id: 'wait', category: 'food', tags: ['biz'], pending: true }),
  makeTx({ id: 'other-ledger', category: 'food', tags: ['biz'], ledgerId: 'travel' }),
  makeTx({ id: 'linked', category: 'ride', merchant: 'UBER *TRIP', counterpartyId: 'm2', amount: -8 }),
  // Named like a merchant, linked to one that is gone.
  makeTx({ id: 'named', category: 'ride', merchant: 'uber ', counterpartyId: 'gone', amount: -9, date: '2026-11-30' }),
  makeTx({ id: 'out', entryId: 'tr', kind: 'transfer', category: null, merchant: 'Transfer to Savings', tags: ['biz'], amount: -500 }),
  makeTx({ id: 'in', entryId: 'tr', kind: 'transfer', category: null, merchant: 'Transfer to Savings', tags: ['biz'], amount: 500, account: 'sav' }),
];

test('every count is the length of the list it opens', () => {
  const ids: [FiledKind, string[]][] = [['category', ['food', 'home', 'ride', 'none']], ['tag', ['biz', 'none']], ['merchant', ['m1', 'm2']]];
  for (const [kind, all] of ids) {
    const counts = filedCounts(kind, txns, 'personal', merchants);
    for (const id of all) {
      expect([kind, id, filedTransactions(kind, id, txns, 'personal', merchants).posted.length]).toEqual([kind, id, counts.get(id) ?? 0]);
    }
  }
  expect(Object.fromEntries(filedCounts('category', txns, 'personal'))).toEqual({ food: 4, home: 2, ride: 2 });
  expect(Object.fromEntries(filedCounts('tag', txns, 'personal'))).toEqual({ biz: 3 });
  expect(filedCounts('merchant', txns, 'personal', merchants).get('m2')).toBe(2);
});

test('a category page shows only that category’s part, and its rows open the whole transaction', () => {
  const amounts = (id: string) => filedTransactions('category', id, txns, 'personal').posted.map((t) => [t.id, t.amount]);
  expect(amounts('food')).toEqual([['plain', -10], ['two-a', -50], ['split', -70], ['grid-a', -70]]);
  expect(amounts('home')).toEqual([['split', -30], ['grid-a', -30]]);
  // Titled by the page's own category, not by the largest part's.
  expect(filedTransactions('category', 'home', txns, 'personal').posted.map((t) => t.category)).toEqual(['home', 'home']);
});

test('pending rows are kept apart, other ledgers out', () => {
  const { pending, posted } = filedTransactions('tag', 'biz', txns, 'personal');
  expect(pending.map((t) => t.id)).toEqual(['wait']);
  expect(posted.map((t) => t.id)).not.toContain('other-ledger');
  expect(filedCounts('tag', txns, 'travel').get('biz')).toBe(1);
});

test('a tagged transfer is one row with its amount, and counts for nothing in the total', () => {
  const { posted } = filedTransactions('tag', 'biz', txns, 'personal');
  expect(posted.find((t) => t.entryId === 'tr')).toMatchObject({ id: 'out', amount: -500 });
  expect(filedTotals(posted)).toEqual({ total: -60, average: -30 });
  expect(filedTotals([])).toEqual({ total: 0, average: null });
});

test('a tagged transfer to another ledger counts in full: that money left this one', () => {
  const half = makeTx({ id: 'half', kind: 'interledger', category: null, interledgerLinkId: 'link', tags: ['biz'], amount: -107 });
  const { posted } = filedTransactions('tag', 'biz', [half, makeTx({ id: 'other-half', kind: 'interledger', interledgerLinkId: 'link', tags: ['biz'], amount: 107, ledgerId: 'travel' })], 'personal');
  expect(posted.map((t) => t.id)).toEqual(['half']);
  expect(filedTotals(posted)).toEqual({ total: -107, average: -107 });
});
