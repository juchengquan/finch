// A purchase split across cards (several entries tied by group_id) is locked:
// it comes only from iOS and the web can't change its postings, accounts, date or
// amounts, or delete it; bulk actions skip it and say how many; flag-only actions
// (cleared, reviewed, confirm, tags) still work. A transfer between ledgers used
// to be locked the same way; the web now writes and edits the pair (#951).
//
// The DB here is shaped like an iOS file: the iOS-only column is added and the
// rows iOS would write are staged directly.

import { test, expect, describe } from 'bun:test';
import { applyMutation } from '@/lib/db/mutate';
import { seededDb } from '@/lib/db/core/test-utils';
import { postEntry, recomputeAccountFromPostings } from '@/lib/db/core/entries';
import { isEntryLocked } from '@/lib/db/core/locked-entries';
import type { Exec } from '@/lib/db/core/repo';
import type { Condition, Action } from '@/lib/rules/types';

const LOCKED = 'error.locked.iosOnly';

/** The account-leg posting id — what the client sends as a Tx.id. */
async function acctPosting(exec: Exec, entryId: string): Promise<string> {
  const [p] = await exec(
    'SELECT id FROM postings WHERE entry_id = ? AND account_id IS NOT NULL ORDER BY sort_order LIMIT 1',
    [entryId],
  );
  return String(p.id);
}

/** A seeded DB with one of each iOS-only row:
 *  - `il-out` (personal, chk −50) / `il-in` (family, f-dbs +50): a cross-ledger transfer
 *  - `grp-a` (chk −30) / `grp-b` (cc −20): one purchase paid with two cards
 *  - `plain-1` (chk −12): an ordinary web row */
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

  for (const [id, accountId, amount] of [['grp-a', 'chk', -30], ['grp-b', 'cc', -20]] as const) {
    await postEntry(exec, {
      id, ledgerId: 'personal', date: '2026-05-21', description: 'Dinner',
      kind: 'expense', legs: [{ accountId, amount }],
      autoBalanceCategoryId: 'food', counterpartyId: null, skipRules: true,
    });
  }
  await exec("UPDATE entries SET group_id = 'grp-1' WHERE id IN ('grp-a','grp-b')");

  await postEntry(exec, {
    id: 'plain-1', ledgerId: 'personal', date: '2026-05-22', description: 'Dinner',
    kind: 'expense', legs: [{ accountId: 'chk', amount: -12 }],
    autoBalanceCategoryId: 'food', counterpartyId: null, skipRules: true,
  });
  return exec;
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
  exec: Exec, action: string, args: Record<string, unknown>, code = LOCKED,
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

const LOCKED_ROWS = [
  ['a purchase split across cards', 'grp-a'],
] as const;

describe('a cross-ledger transfer half is no longer locked (#951)', () => {
  test('isEntryLocked is false for both halves', async () => {
    const exec = await iosShapedDb();
    expect(await isEntryLocked(exec, 'il-out')).toBe(false);
    expect(await isEntryLocked(exec, 'il-in')).toBe(false);
  });

  test('deleteTransfer removes both halves, never one alone', async () => {
    const exec = await iosShapedDb();
    await applyMutation(exec, 'deleteTransfer', { id: await acctPosting(exec, 'il-out') });
    expect(await exec("SELECT id FROM entries WHERE id IN ('il-out','il-in')")).toHaveLength(0);
  });

  test('updateInterledgerTransfer changes the pair', async () => {
    const exec = await iosShapedDb();
    await applyMutation(exec, 'updateInterledgerTransfer', {
      id: 'il-out',
      patch: { fromAmount: 60, toAmount: 70 },
    });
    const rows = await exec(
      `SELECT p.amount FROM postings p JOIN entries e ON e.id = p.entry_id
        WHERE e.interledger_link_id = 'link-1' AND p.account_id IS NOT NULL ORDER BY p.amount`,
    );
    expect(rows.map((r) => Number(r.amount))).toEqual([-60, 70]);
  });
});

describe.each(LOCKED_ROWS)('%s is refused, and nothing changes', (_label, entryId) => {
  test('updateTransaction, even a note-only patch', async () => {
    const exec = await iosShapedDb();
    const id = await acctPosting(exec, entryId);
    await expectRefused(exec, 'updateTransaction', { id, patch: { note: 'hello' } });
    await expectRefused(exec, 'updateTransaction', { id, patch: { amount: -99 } });
    await expectRefused(exec, 'updateTransaction', { id, patch: { date: '2026-06-01' } });
  });

  test('updateTransaction addressed by entry id', async () => {
    const exec = await iosShapedDb();
    await expectRefused(exec, 'updateTransaction', { id: entryId, patch: { note: 'hello' } });
  });

  test('deleteTransaction', async () => {
    const exec = await iosShapedDb();
    await expectRefused(exec, 'deleteTransaction', { id: await acctPosting(exec, entryId) });
  });

  test('setTransactionSplits', async () => {
    const exec = await iosShapedDb();
    await expectRefused(exec, 'setTransactionSplits', {
      id: await acctPosting(exec, entryId),
      splits: [],
    });
  });

  test('deleteTransactionSkippingOccurrence', async () => {
    const exec = await iosShapedDb();
    await expectRefused(exec, 'deleteTransactionSkippingOccurrence', {
      id: await acctPosting(exec, entryId),
      today: '2026-06-01',
    });
  });

  test('updateTransfer', async () => {
    const exec = await iosShapedDb();
    await expectRefused(exec, 'updateTransfer', {
      id: await acctPosting(exec, entryId),
      patch: { date: '2026-06-01' },
    });
  });

  test('deleteTransfer', async () => {
    const exec = await iosShapedDb();
    await expectRefused(exec, 'deleteTransfer', { id: await acctPosting(exec, entryId) });
  });
});

describe.each(LOCKED_ROWS)('flag-only actions still work on %s', (_label, entryId) => {
  test('cleared, reviewed, tags, confirm', async () => {
    const exec = await iosShapedDb();
    const id = await acctPosting(exec, entryId);
    await applyMutation(exec, 'setCleared', { id, cleared: true });
    await applyMutation(exec, 'setReviewed', { id, reviewed: true });
    await applyMutation(exec, 'setTransactionTags', { id, tagIds: [] });
    await applyMutation(exec, 'confirmTransaction', { id });
    const [p] = await exec('SELECT cleared_at FROM postings WHERE id = ?', [id]);
    const [e] = await exec('SELECT reviewed_at FROM entries WHERE id = ?', [entryId]);
    expect(p.cleared_at).not.toBeNull();
    expect(e.reviewed_at).not.toBeNull();
  });
});

test('bulkRecategorize changes only the unlocked rows and reports how many it skipped', async () => {
  const exec = await iosShapedDb();
  const lockedBefore = await snapshot(exec, ['il-out', 'grp-a']);
  const ids = [
    await acctPosting(exec, 'il-out'),
    await acctPosting(exec, 'grp-a'),
    await acctPosting(exec, 'plain-1'),
  ];
  const outcome = await applyMutation(exec, 'bulkRecategorize', { ids, categoryId: 'shop' });
  // Only the split purchase is locked; the cross-ledger half is skipped like an
  // adjustment (it books against an equity category, so there is nothing to
  // recategorize), not counted.
  expect(outcome.skippedLocked).toBe(1);
  expect(await snapshot(exec, ['il-out', 'grp-a'])).toBe(lockedBefore);
  const [cat] = await exec(
    'SELECT category_id AS c FROM postings WHERE entry_id = ? AND account_id IS NULL',
    ['plain-1'],
  );
  expect(String(cat.c)).toBe('shop');
});

test('bulkRecategorize counts a locked row once, however many of its ids are sent', async () => {
  const exec = await iosShapedDb();
  // The account-leg posting id and the entry id both resolve to grp-a.
  const outcome = await applyMutation(exec, 'bulkRecategorize', {
    ids: [await acctPosting(exec, 'grp-a'), 'grp-a'],
    categoryId: 'shop',
  });
  expect(outcome.skippedLocked).toBe(1);
});

test('backfillRule skips a locked row, applies to the rest, and reports the skip', async () => {
  const exec = await iosShapedDb();
  const condition: Condition = { field: 'merchant', op: 'contains', value: 'Dinner' };
  const actions: Action[] = [{ type: 'set_category', categoryId: 'shop' }];
  await applyMutation(exec, 'createRule', {
    id: 'r-dinner', ledgerId: 'personal', name: 'Dinner→shop', condition, actions,
  });
  const lockedBefore = await snapshot(exec, ['grp-a', 'grp-b']);
  const outcome = await applyMutation(exec, 'backfillRule', { id: 'r-dinner' });
  // grp-a and grp-b match; the interledger half is never a rule candidate.
  expect(outcome.skippedLocked).toBe(2);
  expect(await snapshot(exec, ['grp-a', 'grp-b'])).toBe(lockedBefore);
  const [cat] = await exec(
    'SELECT category_id AS c FROM postings WHERE entry_id = ? AND account_id IS NULL',
    ['plain-1'],
  );
  expect(String(cat.c)).toBe('shop');
});

test('deleting a ledger that holds a cross-ledger transfer is refused', async () => {
  const exec = await iosShapedDb();
  await expectRefused(exec, 'deleteLedger', { id: 'family' }, 'error.locked.ledgerDelete');
  await expectRefused(exec, 'deleteLedger', { id: 'personal' }, 'error.locked.ledgerDelete');
});

test("changing a ledger's base currency is refused while it holds locked rows", async () => {
  const exec = await iosShapedDb();
  await expectRefused(exec, 'changeLedgerBase', { ledgerId: 'personal', newBase: 'EUR' }, 'error.locked.ledgerBase');
});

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

test("changing the base currency of a ledger holding only split purchases is refused", async () => {
  const exec = await iosShapedDb();
  await withSplitOnlyLedger(exec);
  await expectRefused(exec, 'changeLedgerBase', { ledgerId: 'side', newBase: 'EUR' }, 'error.locked.ledgerBase');
});

test('a ledger with only split purchases (no cross-ledger transfer) can still be deleted', async () => {
  const exec = await iosShapedDb();
  await withSplitOnlyLedger(exec);
  await applyMutation(exec, 'deleteLedger', { id: 'side' });
  expect(await exec("SELECT id FROM ledgers WHERE id = 'side'")).toHaveLength(0);
  expect(await exec("SELECT id FROM entries WHERE group_id = 'grp-side'")).toHaveLength(0);
});

test('reconcileAccount with an adjustment leaves the locked rows untouched', async () => {
  const exec = await iosShapedDb();
  const before = await snapshot(exec, ['il-out', 'grp-a']);
  await applyMutation(exec, 'setCleared', { id: await acctPosting(exec, 'il-out'), cleared: true });
  const afterClear = await snapshot(exec, ['il-out', 'grp-a']);
  await applyMutation(exec, 'reconcileAccount', {
    accountId: 'chk', statementBalance: 1234.56, statementDate: '2026-06-01', postAdjustment: true,
  });
  expect(await snapshot(exec, ['il-out', 'grp-a'])).toBe(afterClear);
  expect(afterClear).not.toBe(before); // the clear itself did land
});

test('deleting an account that holds a locked row is refused by its existing guard', async () => {
  const exec = await iosShapedDb();
  await expectRefused(exec, 'deleteAccount', { id: 'cc' }, 'error.account.hasTransactions');
});

describe('a row the web made is never locked', () => {
  test('a plain row edits and deletes, and bulk recategorise skips nothing', async () => {
    const { exec } = await seededDb();
    await postEntry(exec, {
      id: 'web-1', ledgerId: 'personal', date: '2026-05-22', description: 'Coffee',
      kind: 'expense', legs: [{ accountId: 'chk', amount: -4 }],
      autoBalanceCategoryId: 'food', counterpartyId: null, skipRules: true,
    });
    const id = await acctPosting(exec, 'web-1');
    await applyMutation(exec, 'updateTransaction', { id, patch: { note: 'oat' } });
    const outcome = await applyMutation(exec, 'bulkRecategorize', { ids: [id], categoryId: 'shop' });
    expect(outcome.skippedLocked).toBe(0);
    await applyMutation(exec, 'deleteTransaction', { id });
    expect(await exec("SELECT id FROM entries WHERE id = 'web-1'")).toHaveLength(0);
    await applyMutation(exec, 'deleteLedger', { id: 'family' });
  });
});
