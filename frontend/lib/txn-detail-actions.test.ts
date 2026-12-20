// Which actions a transaction's detail page offers (#918). A row made only on
// iPhone or Mac (half of a transfer between ledgers, or one card of a split
// purchase) offers no Split, Edit, Delete or "To refund": the server refuses all
// four. It says where to change it instead. Every other row offers what it did.

import { test, expect, describe } from 'bun:test';
import { createTranslator } from 'use-intl';
import en from '@/messages/en.json';
import zhCN from '@/messages/zh-CN.json';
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

const NOTHING_CHANGES: TxnDetailActions = {
  split: false, refund: false, toRefund: false, edit: false, delete: false, lockedNote: true,
};

// A cross-ledger half is unlocked (#951): editable and deletable, but not
// splittable (it is one transfer leg against an equity category, not a
// purchase), and it is neither an expense to refund nor an income to reclassify.
const INTERLEDGER: TxnDetailActions = {
  split: false, refund: false, toRefund: false, edit: true, delete: true, lockedNote: false,
};

describe('a row made on iPhone or Mac', () => {
  test('half of a transfer between ledgers offers Edit and Delete, and no lock note', async () => {
    const rows = await rowsByEntry();
    for (const id of Object.values(IOS_ROWS.halves)) {
      expect(txnDetailActions(rows.get(id)!)).toEqual(INTERLEDGER);
    }
  });

  test('a card of a split purchase still offers Refund (it adds a new row), and nothing else', async () => {
    const rows = await rowsByEntry();
    for (const id of IOS_ROWS.grid) {
      expect(txnDetailActions(rows.get(id)!)).toEqual({ ...NOTHING_CHANGES, refund: true });
    }
  });

  test('a split purchase paid back in, which would offer "To refund", offers it no more', async () => {
    const rows = await rowsByEntry();
    const income = rows.get('e-income')!;
    expect(txnDetailActions(income).toRefund).toBe(true);
    expect(txnDetailActions({ ...income, groupId: IOS_ROWS.group })).toEqual(NOTHING_CHANGES);
  });
});

describe('every other row offers what it did', () => {
  test('an expense: Split, Refund, Edit, Delete', async () => {
    const rows = await rowsByEntry();
    expect(txnDetailActions(rows.get(IOS_ROWS.plain)!)).toEqual({
      split: true, refund: true, toRefund: false, edit: true, delete: true, lockedNote: false,
    });
  });

  test('an income: Split, To refund, Edit, Delete', async () => {
    const rows = await rowsByEntry();
    expect(txnDetailActions(rows.get('e-income')!)).toEqual({
      split: true, refund: false, toRefund: true, edit: true, delete: true, lockedNote: false,
    });
  });

  test('a pending expense: no Refund until it posts', async () => {
    const rows = await rowsByEntry();
    expect(txnDetailActions(rows.get('e-pending')!)).toEqual({
      split: true, refund: false, toRefund: false, edit: true, delete: true, lockedNote: false,
    });
  });
});

test('the line says where to change it, in both languages', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const say = (locale: string, messages: Record<string, unknown>) => createTranslator({ locale, messages, namespace: 'txnDetail' } as any)('lockedNote');
  expect(say('en', en)).toBe('Made in finch on iPhone or Mac. Change it there.');
  expect(say('zh-CN', zhCN)).toBe('这笔记录是在 iPhone 或 Mac 上的 finch 中创建的，请在那里修改。');
});
