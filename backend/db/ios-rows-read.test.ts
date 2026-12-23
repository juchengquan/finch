// The web reads the rows only iOS writes (#885): a transfer between two ledgers
// (two `kind = 'interledger'` halves tied by `interledger_link_id`) and a
// purchase split across cards (entries tied by `group_id`). They show, add up
// and audit the way iOS does; the cross-engine side of each is in the parity
// fixtures (scripts/export-fixtures.ts). Every reader is also run on a ledger
// the web made, where the two columns are there and empty.

import { test, expect, describe } from 'bun:test';
import { freshDb, seededDb } from './core/test-utils';
import { stageIosRowsScenario, stageMalformedInterledgerHalves, IOS_ROWS } from './core/ios-shaped';
import { projectState } from './state';
import { listTransactions } from './queries/transactions';
import { listTransfers } from './queries/transfers';
import { listLedgers } from './queries/ledgers';
import { transactionExportRows } from './queries/export';
import { categorySpend as categorySpendSql, monthlyByCategory } from './queries/categories';
import { auditLedger, type EntryKind } from './core/entries';
import type { TxKind } from '@/shared/types/rules';
import { categorySpend, byPurchase, purchaseKey, selectTransfers, budgetProgress } from '@/shared/select';
import { rollBudgetsIfDue } from '@/backend/budgets/rollover';
import type { Exec } from './core/repo';
import type { Tx } from '@/shared/types/transactions';

async function iosDb(): Promise<Exec> {
  const { exec } = await freshDb();
  await stageIosRowsScenario(exec);
  return exec;
}

const byId = (txns: Tx[]) => new Map(txns.map((t) => [t.entryId!, t]));

describe('the projection', () => {
  test('carries group_id and interledger_link_id, and kind interledger', async () => {
    const { transactions } = await projectState(await iosDb());
    const rows = byId(transactions);
    const out = rows.get(IOS_ROWS.halves.out)!;
    expect(out.kind).toBe('interledger');
    expect(out.interledgerLinkId).toBe(IOS_ROWS.link);
    expect(out.groupId).toBeUndefined();
    // The equity leg is not a category, as on iOS: the half has none.
    expect(out.category).toBeNull();
    expect(rows.get(IOS_ROWS.halves.in)!.ledgerId).toBe('l2');
    for (const id of IOS_ROWS.grid) {
      expect(rows.get(id)!.groupId).toBe(IOS_ROWS.group);
      expect(rows.get(id)!.interledgerLinkId).toBeUndefined();
    }
    expect(rows.get(IOS_ROWS.plain)!.groupId).toBeUndefined();
  });

  test('listTransactions carries the same fields', async () => {
    const rows = byId(await listTransactions(await iosDb(), { ledgerId: 'l1' }));
    expect(rows.get(IOS_ROWS.halves.out)!.interledgerLinkId).toBe(IOS_ROWS.link);
    expect(rows.get('g-b')!.groupId).toBe(IOS_ROWS.group);
  });

  test('a web-made ledger, its two columns empty, still projects', async () => {
    const { exec } = await seededDb();
    const { transactions } = await projectState(exec);
    expect(transactions.length).toBeGreaterThan(0);
    expect(transactions.every((t) => t.groupId === undefined && t.interledgerLinkId === undefined)).toBe(true);
    expect((await listTransactions(exec, { ledgerId: 'personal' })).length).toBeGreaterThan(0);
  });
});

test('a split purchase counts once in the purchase grouping', async () => {
  const { transactions } = await projectState(await iosDb());
  const grid = transactions.filter((t) => t.groupId === IOS_ROWS.group);
  expect(grid).toHaveLength(2);
  expect(new Set(grid.map(purchaseKey)).size).toBe(1);
  const merged = byPurchase(transactions).filter((t) => t.groupId === IOS_ROWS.group);
  expect(merged).toHaveLength(1);
  expect(merged[0].amount).toBe(-50);
});

describe('the ledger switcher count', () => {
  test('counts a split purchase once, and each half of a transfer in its own ledger', async () => {
    const counts = Object.fromEntries((await listLedgers(await iosDb())).map((l) => [l.id, l.txns]));
    // l1: Coffee, its half of the transfer, and the two-card purchase as one.
    expect(counts).toEqual({ l1: 3, l2: 1 });
  });

  test('on a web-made ledger, with no group_id set, counts every entry but opening balances', async () => {
    const { exec } = await seededDb();
    const raw = await exec(
      "SELECT ledger_id AS id, COUNT(*) AS n FROM entries WHERE kind != 'opening' GROUP BY ledger_id",
    );
    expect(raw.length).toBeGreaterThan(0);
    const counts = new Map((await listLedgers(exec)).map((l) => [l.id, l.txns]));
    for (const r of raw) expect(counts.get(String(r.id))).toBe(Number(r.n));
  });
});

test("the transfers list shows each ledger's interledger half, as selectTransfers does (#904)", async () => {
  const exec = await iosDb();
  const { transactions, accounts } = await projectState(exec);
  for (const ledger of ['l1', 'l2']) {
    const list = await listTransfers(exec, ledger);
    expect(list).toHaveLength(1);
    expect(list[0].betweenLedgers).toBe(true);
    expect(list).toEqual(selectTransfers(transactions, accounts, ledger));
  }
  const [out] = await listTransfers(exec, 'l1');
  expect([out.fromName, out.toName, out.toAccountId]).toEqual(['Checking', 'Travel · Travel Card', null]);
});

test('a budget on the account: the bar and the rollover both leave the transfer out (#904)', async () => {
  const exec = await iosDb();
  await exec(
    `INSERT INTO budgets
       (id, ledger_id, name, kind, amount, carry_forward, frequency, start_date,
        is_recurring, rollover, rollover_limit, account_ids, category_ids,
        warning_pct, created_at, updated_at)
     VALUES ('b-a1', 'l1', 'Checking', 'expense', 500, 0, 'monthly', '2026-05-01',
             1, 1, NULL, '["a1"]', '[]', 80, '2026-01-01', '2026-01-01')`,
  );
  const { transactions, budgets } = await projectState(exec);
  const may = budgetProgress(budgets.find((b) => b.id === 'b-a1')!, transactions, '2026-05-15');
  expect(may.used).toBe(55); // coffee 25 + the grid's 30 on a1, not the 100 sent to Travel
  await rollBudgetsIfDue(exec, '2026-06-02');
  const [row] = await exec("SELECT carry_forward FROM budgets WHERE id = 'b-a1'");
  expect(Number(row.carry_forward)).toBe(500 - may.used);
});

test('category spend leaves interledger halves out, server and client alike', async () => {
  const exec = await iosDb();
  const sql = await categorySpendSql(exec, 'l1');
  expect(sql).toEqual({ c1: 55, c2: 20 });
  const { transactions } = await projectState(exec);
  expect(categorySpend(transactions, 'l1')).toEqual(sql);
  expect(await monthlyByCategory(exec, 'l1', '2026-05')).toEqual([
    { id: 'c1', name: 'Food', spent: 55 },
    { id: 'c2', name: 'Transport', spent: 20 },
  ]);
});

test('the CSV export names an interledger half by its kind', async () => {
  const rows = await transactionExportRows(await iosDb(), { ledgerId: 'l1' });
  const half = rows.find((r) => r.date === '2026-05-02')!;
  expect(half.kind).toBe('interledger');
  expect(half.category).toBe(''); // the equity leg is not a category
  expect(half.amount).toBe(-100);
});

test('reading interledger rows keeps the rules engine off them', () => {
  // Checked by `tsc`: the rules engine's kinds stay without 'interledger',
  // though the entry write path and `Tx['kind']` now have it (the web can
  // create the pair: domain/transfers/mutations.ts).
  const entryKind: EntryKind = 'interledger';
  // @ts-expect-error a rule can't test for or set it either
  const ruleKind: TxKind = 'interledger';
  const txKind: NonNullable<Tx['kind']> = 'interledger';
  expect([entryKind, ruleKind, txKind]).toHaveLength(3);
});

describe('the audit', () => {
  test('passes well-formed interledger halves and grid purchases', async () => {
    expect(await auditLedger(await iosDb())).toEqual([]);
  });

  test('flags a malformed interledger half, as iOS does: one row per clause', async () => {
    const exec = await iosDb();
    const bad = await stageMalformedInterledgerHalves(exec);
    const problems = await auditLedger(exec, 'l1');
    expect(problems.map((p) => [p.code, p.entryId, p.detail]).sort()).toEqual([
      ['kind-shape', 'il-bad-accounts', 'kind=interledger but shape is acct=2 plain=0 eq=[0,0,0]'],
      ['kind-shape', 'il-bad-fx', 'kind=interledger but shape is acct=1 plain=0 eq=[0,0,1]'],
      ['kind-shape', 'il-bad-opening', 'kind=interledger but shape is acct=1 plain=0 eq=[1,0,0]'],
      ['kind-shape', 'il-bad-plain', 'kind=interledger but shape is acct=1 plain=1 eq=[0,0,0]'],
      ['kind-shape', 'il-bad-two-il', 'kind=interledger but shape is acct=1 plain=0 eq=[0,0,0]'],
    ]);
    expect(bad).toEqual(problems.map((p) => String(p.entryId)).sort());
  });
});
