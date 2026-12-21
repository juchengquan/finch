// Which actions a transaction's detail page offers (#918, #953). Every row is
// editable and deletable now; a grouped purchase member is an ordinary entry,
// and a cross-ledger half is changed as a pair but cannot be split.

import { test, expect, describe } from 'bun:test';
import { freshDb } from './db/core/test-utils';
import { stageIosRowsScenario, IOS_ROWS } from './db/core/ios-shaped';
import { postSimple } from './db/core/entries';
import { projectState } from './db/state';
import type { Tx } from '@/lib/store';
import { txnDetailActions, type TxnDetailActions } from './txn-detail-actions';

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

// A cross-ledger half: editable and deletable, but not splittable (it is one
// transfer leg against an equity category, not a purchase), and it is neither
// an expense to refund nor an income to reclassify.
const INTERLEDGER: TxnDetailActions = {
  split: false, refund: false, toRefund: false, edit: true, delete: true,
};

describe('a row iOS wrote', () => {
  test('half of a transfer between ledgers offers Edit and Delete only', async () => {
    const rows = await rowsByEntry();
    for (const id of Object.values(IOS_ROWS.halves)) {
      expect(txnDetailActions(rows.get(id)!)).toEqual(INTERLEDGER);
    }
  });

  test('a card of a split purchase offers what any expense does', async () => {
    const rows = await rowsByEntry();
    for (const id of IOS_ROWS.grid) {
      expect(txnDetailActions(rows.get(id)!)).toEqual({
        split: true, refund: true, toRefund: false, edit: true, delete: true,
      });
    }
  });

  test('a grouped income can still be reclassified as a refund', async () => {
    const rows = await rowsByEntry();
    const income = rows.get('e-income')!;
    expect(txnDetailActions(income).toRefund).toBe(true);
    expect(txnDetailActions({ ...income, groupId: IOS_ROWS.group }).toRefund).toBe(true);
  });
});

describe('every other row offers what it did', () => {
  test('an expense: Split, Refund, Edit, Delete', async () => {
    const rows = await rowsByEntry();
    expect(txnDetailActions(rows.get(IOS_ROWS.plain)!)).toEqual({
      split: true, refund: true, toRefund: false, edit: true, delete: true,
    });
  });

  test('an income: Split, To refund, Edit, Delete', async () => {
    const rows = await rowsByEntry();
    expect(txnDetailActions(rows.get('e-income')!)).toEqual({
      split: true, refund: false, toRefund: true, edit: true, delete: true,
    });
  });

  test('a pending expense: no Refund until it posts', async () => {
    const rows = await rowsByEntry();
    expect(txnDetailActions(rows.get('e-pending')!)).toEqual({
      split: true, refund: false, toRefund: false, edit: true, delete: true,
    });
  });

  test('an adjustment: Edit and Delete only — Split is not offered', async () => {
    const rows = await rowsByEntry();
    const adjustment = { ...rows.get(IOS_ROWS.plain)!, kind: 'adjustment' as const };
    expect(txnDetailActions(adjustment)).toEqual({
      split: false, refund: false, toRefund: false, edit: true, delete: true,
    });
  });
});
