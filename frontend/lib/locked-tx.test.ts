// The page decides what to offer from the store's Tx; the server decides what to
// refuse from the file (locked-entries.ts). The two must agree on every row, or
// the page offers an action the server refuses (#918), or hides one it allows.

import { test, expect } from 'bun:test';
import { freshDb, seededDb } from './db/core/test-utils';
import { stageIosRowsScenario, IOS_ROWS } from './db/core/ios-shaped';
import { postSimple, postTransfer } from './db/core/entries';
import { projectState } from './db/state';
import { isEntryLocked } from './db/core/locked-entries';
import type { Exec } from './db/core/repo';
import { isLockedTx } from './locked-tx';

/** Every projected row, with what the client and the server each say of it. */
async function verdicts(exec: Exec) {
  const { transactions } = await projectState(exec);
  return Promise.all(transactions.map(async (tx) => ({
    entryId: tx.entryId!,
    client: isLockedTx(tx),
    server: await isEntryLocked(exec, tx.entryId!),
  })));
}

test('agrees with the server on every row of an iOS-shaped file', async () => {
  const { exec } = await freshDb();
  await stageIosRowsScenario(exec);
  // An income and a transfer beside them, so every web kind is in the file.
  await postSimple(exec, {
    id: 'e-income', ledgerId: 'l1', accountId: 'a1', amount: 500, date: '2026-05-05', time: '10:00',
    description: 'Salary', skipRules: true,
  });
  await postTransfer(exec, { id: 'e-transfer', ledgerId: 'l1', fromAccountId: 'a1', toAccountId: 'a2', fromAmount: 40, date: '2026-05-06' });
  const rows = await verdicts(exec);
  for (const r of rows) expect({ entryId: r.entryId, locked: r.client }).toEqual({ entryId: r.entryId, locked: r.server });

  // Not vacuous: both halves and both cards are locked, and the rest is not.
  const locked = rows.filter((r) => r.server).map((r) => r.entryId).sort();
  expect(locked).toEqual([...Object.values(IOS_ROWS.halves), ...IOS_ROWS.grid].sort());
  expect(rows.some((r) => !r.server)).toBe(true);
});

test('agrees with the server on a web-made file, where nothing is locked', async () => {
  const { exec } = await seededDb();
  const rows = await verdicts(exec);
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) expect({ entryId: r.entryId, locked: r.client }).toEqual({ entryId: r.entryId, locked: r.server });
  expect(rows.every((r) => !r.client)).toBe(true);
});
