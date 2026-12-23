// A purchase split across cards (several entries tied by `group_id`) is an
// ordinary set of transactions to the web now (#953): each member edits and
// deletes through the ordinary editors, deleting one leaves the siblings, and
// when one member is left its group link is cleared ("a group of one is not a
// group", native Decision 20). Only ledger-level guards remain: a ledger holding
// one half of a cross-ledger transfer can't be deleted or rebased.
//
// The DB here is shaped like an iOS file: the iOS-only columns are added and the
// rows iOS would write are staged directly.

import { test, expect, describe, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyMutation } from '@/backend/db/mutate';
import { seededDb } from '@/backend/db/core/test-utils';
import { auditLedger, postEntry, recomputeAccountFromPostings } from '@/backend/db/core/entries';
import type { Exec } from '@/backend/db/core/repo';
import type { Condition, Action } from '@/shared/types/rules';
import {
  _resetServerDbForTests,
  exportPackBytes,
  getServerDb,
  importPackBytes,
  withWrite,
} from '@/backend/db/core/server';

/** The account-leg posting id — what the client sends as a Tx.id. */
async function acctPosting(exec: Exec, entryId: string): Promise<string> {
  const [p] = await exec(
    'SELECT id FROM postings WHERE entry_id = ? AND account_id IS NOT NULL ORDER BY sort_order LIMIT 1',
    [entryId],
  );
  return String(p.id);
}

async function groupOf(exec: Exec, entryId: string): Promise<string | null> {
  const [row] = await exec('SELECT group_id FROM entries WHERE id = ?', [entryId]);
  return row?.group_id == null ? null : String(row.group_id);
}

/** A seeded DB with the iOS-written shapes:
 *  - `il-out` (personal, chk −50) / `il-in` (family, f-dbs +50): cross-ledger transfer
 *  - `grp-a` / `grp-b` / `grp-c`: one purchase paid with three cards
 *  - `plain-1`: an ordinary web row */
async function iosShapedDb(): Promise<Exec> {
  const { exec } = await seededDb();

  await exec('PRAGMA ignore_check_constraints = ON');
  for (const [ledgerId, catId] of [['personal', 'cat-il-p'], ['family', 'cat-il-f']]) {
    await exec(
      `INSERT INTO categories (id,ledger_id,parent_id,name,kind,icon,color,sort_order,system,created_at,updated_at)
       VALUES (?,?,NULL,'Between ledgers','equity',NULL,NULL,9003,'interledger',datetime('now'),datetime('now'))`,
      [catId, ledgerId],
    );
  }
  // One account leg against the ledger's interledger equity category, as iOS
  // writes it (the web's postEntry has no such kind, so staged in SQL).
  const halves = [
    ['il-out', 'personal', 'To Family', 'chk', -50, 'cat-il-p'],
    ['il-in', 'family', 'From Personal', 'f-dbs', 50, 'cat-il-f'],
  ] as const;
  for (const [id, ledgerId, description, accountId, amount, catId] of halves) {
    const [acct] = await exec('SELECT currency FROM accounts WHERE id = ?', [accountId]);
    const currency = String(acct.currency);
    await exec(
      `INSERT INTO entries (id,ledger_id,date,description,kind,status,confirmed_at,sealed,interledger_link_id,created_at,updated_at)
       VALUES (?,?,'2026-05-20',?,'interledger','confirmed',datetime('now'),0,'link-1',datetime('now'),datetime('now'))`,
      [id, ledgerId, description],
    );
    await exec(
      `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
       VALUES (?,?,?,NULL,?,?,?,1,0)`,
      [`${id}-acct`, id, accountId, amount, currency, amount],
    );
    await exec(
      `INSERT INTO postings (id,entry_id,account_id,category_id,amount,currency,amount_base,exchange_rate,sort_order)
       VALUES (?,?,NULL,?,?,?,?,1,1)`,
      [`${id}-eq`, id, catId, -amount, currency, -amount],
    );
    await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [id]); // the seal trigger checks it balances
    await recomputeAccountFromPostings(exec, accountId);
  }
  await exec('PRAGMA ignore_check_constraints = OFF');

  for (const [id, accountId, amount] of [
    ['grp-a', 'chk', -30], ['grp-b', 'cc', -20], ['grp-c', 'chk', -10],
  ] as const) {
    await postEntry(exec, {
      id, ledgerId: 'personal', date: '2026-05-21', description: 'Dinner',
      kind: 'expense', legs: [{ accountId, amount }],
      autoBalanceCategoryId: 'food', counterpartyId: null, skipRules: true,
    });
  }
  await exec("UPDATE entries SET group_id = 'grp-1' WHERE id IN ('grp-a','grp-b','grp-c')");

  await postEntry(exec, {
    id: 'plain-1', ledgerId: 'personal', date: '2026-05-22', description: 'Dinner',
    kind: 'expense', legs: [{ accountId: 'chk', amount: -12 }],
    autoBalanceCategoryId: 'food', counterpartyId: null, skipRules: true,
  });
  return exec;
}

/** A ledger `side` holding one split purchase (two cards, one group_id) and
 *  no cross-ledger transfer. */
async function withSplitOnlyLedger(exec: Exec): Promise<void> {
  await applyMutation(exec, 'createLedger', { id: 'side', name: 'Side', base: 'USD' });
  await applyMutation(exec, 'createAccount', {
    id: 'side-chk', ledgerId: 'side', name: 'Side checking', type: 'savings', currency: 'USD',
  });
  for (const id of ['grp-s1', 'grp-s2']) {
    await postEntry(exec, {
      id, ledgerId: 'side', date: '2026-05-21', description: 'Lunch',
      kind: 'expense', legs: [{ accountId: 'side-chk', amount: -10 }],
      autoBalanceCategoryId: null, counterpartyId: null, skipRules: true,
    });
  }
  await exec("UPDATE entries SET group_id = 'grp-side' WHERE id IN ('grp-s1','grp-s2')");
}

/** entries + postings, every column, in a stable order. */
async function snapshot(exec: Exec, entryIds?: string[]): Promise<string> {
  const where = entryIds ? `WHERE id IN (${entryIds.map(() => '?').join(',')})` : '';
  const pWhere = entryIds ? `WHERE entry_id IN (${entryIds.map(() => '?').join(',')})` : '';
  const entries = await exec(`SELECT * FROM entries ${where} ORDER BY id`, entryIds ?? []);
  const postings = await exec(`SELECT * FROM postings ${pWhere} ORDER BY id`, entryIds ?? []);
  return JSON.stringify({ entries, postings });
}

async function expectRefused(
  exec: Exec, action: string, args: Record<string, unknown>, code: string,
): Promise<void> {
  const before = await snapshot(exec);
  let caught: unknown;
  try {
    await applyMutation(exec, action, args);
  } catch (err) {
    caught = err;
  }
  expect((caught as { code?: string } | undefined)?.code).toBe(code);
  expect(await snapshot(exec)).toBe(before);
}

describe('a member of a grouped purchase edits like any entry (#953)', () => {
  test('a header edit changes only that member and keeps group_id', async () => {
    const exec = await iosShapedDb();
    const id = await acctPosting(exec, 'grp-a');
    await applyMutation(exec, 'updateTransaction', { id, patch: { note: 'with friends' } });
    const [row] = await exec("SELECT notes FROM entries WHERE id = 'grp-a'");
    expect(String(row.notes)).toBe('with friends');
    expect(await groupOf(exec, 'grp-a')).toBe('grp-1');
    expect(await groupOf(exec, 'grp-b')).toBe('grp-1');
  });

  test('a money edit rebuilds only that member and keeps group_id', async () => {
    const exec = await iosShapedDb();
    const id = await acctPosting(exec, 'grp-a');
    await applyMutation(exec, 'updateTransaction', { id, patch: { amount: -35 } });
    expect(await groupOf(exec, 'grp-a')).toBe('grp-1');
    const [leg] = await exec(
      'SELECT amount FROM postings WHERE entry_id = ? AND account_id IS NOT NULL',
      ['grp-a'],
    );
    expect(Number(leg.amount)).toBe(-35);
  });

  test('setTransactionSplits works on a member and keeps group_id', async () => {
    const exec = await iosShapedDb();
    const id = await acctPosting(exec, 'grp-a');
    await applyMutation(exec, 'setTransactionSplits', {
      id,
      splits: [
        { categoryId: 'food', amount: -20 },
        { categoryId: 'shop', amount: -10 },
      ],
    });
    expect(await groupOf(exec, 'grp-a')).toBe('grp-1');
    const cats = await exec(
      'SELECT category_id FROM postings WHERE entry_id = ? AND account_id IS NULL ORDER BY sort_order',
      ['grp-a'],
    );
    expect(cats.map((r) => String(r.category_id))).toEqual(['food', 'shop']);
  });

  test('bulkRecategorize includes members and keeps group_id', async () => {
    const exec = await iosShapedDb();
    const outcome = await applyMutation(exec, 'bulkRecategorize', {
      ids: [await acctPosting(exec, 'grp-a'), await acctPosting(exec, 'plain-1')],
      categoryId: 'shop',
    });
    expect(outcome.skippedLocked).toBe(0);
    for (const entryId of ['grp-a', 'plain-1']) {
      const [cat] = await exec(
        'SELECT category_id AS c FROM postings WHERE entry_id = ? AND account_id IS NULL',
        [entryId],
      );
      expect(String(cat.c)).toBe('shop');
    }
    expect(await groupOf(exec, 'grp-a')).toBe('grp-1');
  });
});

describe('deleting a grouped member (#953)', () => {
  test('takes only that entry; the siblings keep their ids and the group', async () => {
    const exec = await iosShapedDb();
    await applyMutation(exec, 'deleteTransaction', { id: await acctPosting(exec, 'grp-a') });
    expect(await exec("SELECT id FROM entries WHERE id = 'grp-a'")).toHaveLength(0);
    const left = await exec(
      "SELECT id FROM entries WHERE group_id = 'grp-1' ORDER BY id",
    );
    expect(left.map((r) => String(r.id))).toEqual(['grp-b', 'grp-c']);
  });

  test('clears group_id when one member is left', async () => {
    const exec = await iosShapedDb();
    await applyMutation(exec, 'deleteTransaction', { id: 'grp-a' });
    expect(await groupOf(exec, 'grp-b')).toBe('grp-1');
    await applyMutation(exec, 'deleteTransaction', { id: 'grp-b' });
    expect(await groupOf(exec, 'grp-c')).toBeNull();
    expect(await exec("SELECT id FROM entries WHERE id = 'grp-c'")).toHaveLength(1);
  });

  test('clears group_id when a two-member group loses one', async () => {
    const exec = await iosShapedDb();
    await withSplitOnlyLedger(exec);
    await applyMutation(exec, 'deleteTransaction', { id: 'grp-s1' });
    expect(await groupOf(exec, 'grp-s2')).toBeNull();
  });

  test('deleteTransactionSkippingOccurrence clears group_id the same way', async () => {
    const exec = await iosShapedDb();
    await withSplitOnlyLedger(exec);
    await applyMutation(exec, 'deleteTransactionSkippingOccurrence', { id: 'grp-s1', today: '2026-06-01' });
    expect(await exec("SELECT id FROM entries WHERE id = 'grp-s1'")).toHaveLength(0);
    expect(await groupOf(exec, 'grp-s2')).toBeNull();
  });

  test('deleteTransfer on a grouped member takes only that member and clears a group of one', async () => {
    const exec = await iosShapedDb();
    await applyMutation(exec, 'deleteTransfer', { id: 'grp-a' });
    expect(await exec("SELECT id FROM entries WHERE id = 'grp-a'")).toHaveLength(0);
    expect(await exec("SELECT id FROM entries WHERE group_id = 'grp-1' ORDER BY id")).toHaveLength(2);
    await applyMutation(exec, 'deleteTransfer', { id: 'grp-b' });
    expect(await groupOf(exec, 'grp-c')).toBeNull();
  });

  test('deleteInterledgerTransfer on a grouped member does the same', async () => {
    const exec = await iosShapedDb();
    await withSplitOnlyLedger(exec);
    await applyMutation(exec, 'deleteInterledgerTransfer', { id: 'grp-s1' });
    expect(await exec("SELECT id FROM entries WHERE id = 'grp-s1'")).toHaveLength(0);
    expect(await groupOf(exec, 'grp-s2')).toBeNull();
  });
});

test('backfillRule applies to grouped members and keeps their group', async () => {
  const exec = await iosShapedDb();
  const condition: Condition = { field: 'merchant', op: 'contains', value: 'Dinner' };
  const actions: Action[] = [{ type: 'set_category', categoryId: 'shop' }];
  await applyMutation(exec, 'createRule', {
    id: 'r-dinner', ledgerId: 'personal', name: 'Dinner→shop', condition, actions,
  });
  const outcome = await applyMutation(exec, 'backfillRule', { id: 'r-dinner' });
  expect(outcome.skippedLocked).toBe(0);
  for (const entryId of ['grp-a', 'grp-b', 'grp-c', 'plain-1']) {
    const [cat] = await exec(
      'SELECT category_id AS c FROM postings WHERE entry_id = ? AND account_id IS NULL',
      [entryId],
    );
    expect({ entryId, cat: String(cat.c) }).toEqual({ entryId, cat: 'shop' });
  }
  for (const entryId of ['grp-a', 'grp-b', 'grp-c']) {
    expect(await groupOf(exec, entryId)).toBe('grp-1');
  }
  expect(await groupOf(exec, 'plain-1')).toBeNull();
});

describe('ledger-level guards remain, and only for cross-ledger halves', () => {
  test('deleting a ledger that holds a half is refused', async () => {
    const exec = await iosShapedDb();
    await expectRefused(exec, 'deleteLedger', { id: 'family' }, 'error.locked.ledgerDelete');
    await expectRefused(exec, 'deleteLedger', { id: 'personal' }, 'error.locked.ledgerDelete');
  });

  test('rebasing a ledger that holds a half is refused', async () => {
    const exec = await iosShapedDb();
    await expectRefused(exec, 'changeLedgerBase', { ledgerId: 'personal', newBase: 'EUR' }, 'error.locked.ledgerBase');
  });

  test('a ledger with only grouped purchases can be deleted', async () => {
    const exec = await iosShapedDb();
    await withSplitOnlyLedger(exec);
    await applyMutation(exec, 'deleteLedger', { id: 'side' });
    expect(await exec("SELECT id FROM ledgers WHERE id = 'side'")).toHaveLength(0);
    expect(await exec("SELECT id FROM entries WHERE group_id = 'grp-side'")).toHaveLength(0);
  });

  test('a ledger with only grouped purchases can be rebased, and the group survives', async () => {
    const exec = await iosShapedDb();
    await withSplitOnlyLedger(exec);
    await applyMutation(exec, 'changeLedgerBase', { ledgerId: 'side', newBase: 'EUR' });
    const rows = await exec("SELECT id, group_id FROM entries WHERE group_id = 'grp-side' ORDER BY id");
    expect(rows.map((r) => String(r.id))).toEqual(['grp-s1', 'grp-s2']);
    const [ledger] = await exec("SELECT base_currency FROM ledgers WHERE id = 'side'");
    expect(String(ledger.base_currency)).toBe('EUR');
    // The postings were actually re-locked to the new base: -10 USD became
    // about -9.20 EUR at 2026-05-21 (1 EUR ≈ 1.087 USD), not left at -10.
    const postings = await exec(
      `SELECT p.entry_id AS entry_id, p.account_id, p.amount, p.amount_base
         FROM postings p JOIN entries e ON e.id = p.entry_id
        WHERE e.group_id = 'grp-side' AND p.account_id IS NOT NULL ORDER BY p.entry_id`,
    );
    expect(postings).toHaveLength(2);
    for (const p of postings) {
      expect(Number(p.amount)).toBe(-10); // the account's own currency is unchanged
      expect(Number(p.amount_base)).toBeCloseTo(-9.2, 1);
    }
    expect(await auditLedger(exec)).toEqual([]);
  });

  test('a cross-ledger half is still refused by the generic edit and split paths', async () => {
    const exec = await iosShapedDb();
    const id = await acctPosting(exec, 'il-out');
    await expectRefused(exec, 'updateTransaction', { id, patch: { note: 'hello' } }, 'error.interledger.editAsPair');
    await expectRefused(exec, 'setTransactionSplits', { id, splits: [] }, 'error.interledger.editAsPair');
  });

  test('deleteTransaction on a half still takes the pair', async () => {
    const exec = await iosShapedDb();
    await applyMutation(exec, 'deleteTransaction', { id: await acctPosting(exec, 'il-out') });
    expect(await exec("SELECT id FROM entries WHERE id IN ('il-out','il-in')")).toHaveLength(0);
  });
});

describe('a .finch pack with a grouped purchase', () => {
  let tmpDir: string;
  let originalDir: string | undefined;
  let originalInterval: string | undefined;

  beforeEach(async () => {
    originalDir = process.env.FINCH_DB_DIR;
    originalInterval = process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-group-pack-'));
    process.env.FINCH_DB_DIR = tmpDir;
    process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
    _resetServerDbForTests();
  });

  afterEach(async () => {
    _resetServerDbForTests();
    if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
    else process.env.FINCH_DB_DIR = originalDir;
    if (originalInterval === undefined) delete process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
    else process.env.FINCH_BACKUP_MIN_INTERVAL_MS = originalInterval;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  test('exports, reopens, and audits clean with the group intact', async () => {
    await getServerDb();
    await withWrite(async (exec) => {
      for (const [id, accountId, amount] of [
        ['pack-a', 'chk', -30], ['pack-b', 'cc', -20],
      ] as const) {
        await postEntry(exec, {
          id, ledgerId: 'personal', date: '2026-05-21', description: 'Dinner',
          kind: 'expense', legs: [{ accountId, amount }],
          autoBalanceCategoryId: 'food', counterpartyId: null, skipRules: true,
        });
      }
      await exec("UPDATE entries SET group_id = 'grp-pack' WHERE id IN ('pack-a','pack-b')");
    });

    const { bytes } = await exportPackBytes();
    _resetServerDbForTests();
    const result = await importPackBytes(bytes);
    expect(result.ok).toBe(true);

    const db = await getServerDb();
    const rows = await db.exec("SELECT id FROM entries WHERE group_id = 'grp-pack' ORDER BY id");
    expect(rows.map((r) => String(r.id))).toEqual(['pack-a', 'pack-b']);
    expect(await auditLedger(db.exec)).toEqual([]);
  });
});
