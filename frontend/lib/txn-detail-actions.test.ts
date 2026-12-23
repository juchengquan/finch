// Which actions a transaction offers besides changing its fields (#918, #953). A
// grouped purchase member is an ordinary entry; what only moves money, and what is
// paid from several accounts, can't be split.

import { test, expect, describe } from 'bun:test';
import { freshDb } from '@/backend/db/core/test-utils';
import { stageIosRowsScenario, IOS_ROWS } from '@/backend/db/core/ios-shaped';
import { postSimple } from '@/backend/db/core/entries';
import { projectState } from '@/backend/db/state';
import type { Tx } from '@/shared/types/transactions';
import { txnDetailActions } from './txn-detail-actions';

/** The iOS rows, plus an ordinary income and a pending expense. */
async function rowsByEntry(): Promise<Map<string, Tx>> {
  const { exec } = await freshDb();
  await stageIosRowsScenario(exec);
  await postSimple(exec, {
    id: 'e-income', ledgerId: 'l1', accountId: 'a1', amount: 500, date: '2026-05-05', time: '10:00',
    description: 'Salary', skipRules: true,
  });
  await postSimple(exec, {
    id: 'e-pending', ledgerId: 'l1', accountId: 'a1', amount: -8, date: '2026-05-06', time: '10:00',
    description: 'Bus', categoryId: 'c2', status: 'pending', skipRules: true,
  });
  const { transactions } = await projectState(exec);
  return new Map(transactions.map((tx) => [tx.entryId!, tx]));
}


describe('a row iOS wrote', () => {
  test('half of a transfer between ledgers offers neither', async () => {
    const rows = await rowsByEntry();
    for (const id of Object.values(IOS_ROWS.halves)) {
      expect(txnDetailActions(rows.get(id)!)).toEqual({ split: false, refund: false });
    }
  });

  test('a card of a split purchase offers what any expense does', async () => {
    const rows = await rowsByEntry();
    for (const id of IOS_ROWS.grid) {
      expect(txnDetailActions(rows.get(id)!)).toEqual({ split: true, refund: true });
    }
  });
});

describe('every other row offers what it did', () => {
  test('an expense: both', async () => {
    const rows = await rowsByEntry();
    expect(txnDetailActions(rows.get(IOS_ROWS.plain)!)).toEqual({ split: true, refund: true });
  });

  test('an income: Split', async () => {
    const rows = await rowsByEntry();
    expect(txnDetailActions(rows.get('e-income')!)).toEqual({ split: true, refund: false });
  });

  test('a pending expense: no Refund until it posts', async () => {
    const rows = await rowsByEntry();
    expect(txnDetailActions(rows.get('e-pending')!)).toEqual({ split: true, refund: false });
  });

  test('a transfer, and a purchase paid from two accounts: no Split, which the server refuses', async () => {
    const plain = (await rowsByEntry()).get(IOS_ROWS.plain)!;
    expect(txnDetailActions({ ...plain, kind: 'transfer', transferGroupId: 'x', accountLegCount: 2 })).toEqual({ split: false, refund: false });
    expect(txnDetailActions({ ...plain, accountLegCount: 2 })).toEqual({ split: false, refund: true });
  });

  test('an adjustment: neither', async () => {
    const rows = await rowsByEntry();
    const adjustment = { ...rows.get(IOS_ROWS.plain)!, kind: 'adjustment' as const };
    expect(txnDetailActions(adjustment)).toEqual({ split: false, refund: false });
  });
});
