import { test, expect } from 'bun:test';
import { seededAndAudited } from '@/lib/db/core/test-utils';
import { applyMutation } from '@/lib/db/mutate';
import { projectState } from '@/lib/db/state';
import type { Exec } from '@/lib/db/core/repo';

const col = async (exec: Exec, sql: string, params: (string | number | null)[] = []): Promise<string[]> =>
  (await exec(sql, params)).map((r) => String(r.id));

const refusal = async (p: Promise<unknown>) => (await p.catch((e) => e)) as { code?: string; params?: unknown };

// ─── budget order ───────────────────────────────────────────────────────────

test('setBudgetOrder persists and merges per ledger', async () => {
  const exec = await seededAndAudited();
  const personal = await col(exec, 'SELECT id FROM budgets WHERE ledger_id = ? ORDER BY created_at', ['personal']);
  expect(personal.length).toBeGreaterThan(1);

  expect((await projectState(exec)).budgetOrderByLedger).toEqual({});
  await applyMutation(exec, 'setBudgetOrder', { ledgerId: 'personal', budgetIds: [personal[1], personal[0]] });
  expect((await projectState(exec)).budgetOrderByLedger).toEqual({ personal: [personal[1], personal[0]] });

  // A second ledger merges; re-setting the first overwrites only its entry.
  await applyMutation(exec, 'setBudgetOrder', { ledgerId: 'family', budgetIds: [] });
  await applyMutation(exec, 'setBudgetOrder', { ledgerId: 'personal', budgetIds: [personal[0]] });
  expect((await projectState(exec)).budgetOrderByLedger).toEqual({
    personal: [personal[0]],
    family: [],
  });
});

test('setBudgetOrder refuses an unknown id, a duplicate id, and an unknown ledger', async () => {
  const exec = await seededAndAudited();
  const [id] = await col(exec, 'SELECT id FROM budgets WHERE ledger_id = ? LIMIT 1', ['personal']);

  expect((await refusal(applyMutation(exec, 'setBudgetOrder', { ledgerId: 'personal', budgetIds: ['nope'] }))).code)
    .toBe('error.order.unknownId');
  expect((await refusal(applyMutation(exec, 'setBudgetOrder', { ledgerId: 'personal', budgetIds: [id, id] }))).code)
    .toBe('error.order.duplicateId');
  expect((await refusal(applyMutation(exec, 'setBudgetOrder', { ledgerId: 'nope', budgetIds: [] }))).code)
    .toBe('error.notFound.ledger');

  // Nothing was written by a refused call.
  expect((await projectState(exec)).budgetOrderByLedger).toEqual({});
});

// ─── ledger order ──────────────────────────────────────────────────────────

test('setLedgerOrder persists and the projected ledger list follows it', async () => {
  const exec = await seededAndAudited();
  const before = (await projectState(exec)).ledgers.map((l) => l.id);
  const reversed = [...before].reverse();

  await applyMutation(exec, 'setLedgerOrder', { ledgerIds: reversed });
  const after = await projectState(exec);
  expect(after.ledgerOrder).toEqual(reversed);
  expect(after.ledgers.map((l) => l.id)).toEqual(reversed);
});

test('the ledger list keeps today\'s order until an order is stored', async () => {
  const exec = await seededAndAudited();
  const projected = (await projectState(exec)).ledgers.map((l) => l.id);
  const today = await col(exec, 'SELECT id FROM ledgers ORDER BY is_default DESC, name');
  expect(projected).toEqual(today);
  expect((await projectState(exec)).ledgerOrder).toEqual([]);
});

test('setLedgerOrder refuses an unknown or repeated ledger id', async () => {
  const exec = await seededAndAudited();
  expect((await refusal(applyMutation(exec, 'setLedgerOrder', { ledgerIds: ['nope'] }))).code)
    .toBe('error.order.unknownId');
  expect((await refusal(applyMutation(exec, 'setLedgerOrder', { ledgerIds: ['personal', 'personal'] }))).code)
    .toBe('error.order.duplicateId');
});

// ─── tracked currencies ────────────────────────────────────────────────────

test('tracked currencies normalise, persist, and distinguish unset from empty', async () => {
  const exec = await seededAndAudited();
  expect((await projectState(exec)).trackedCurrencies).toBeNull();

  await applyMutation(exec, 'setTrackedCurrencies', { codes: [' eur ', 'JPY', 'eur', 'USD', ''] });
  expect((await projectState(exec)).trackedCurrencies).toEqual(['EUR', 'JPY']);

  await applyMutation(exec, 'setTrackedCurrencies', { codes: [] });
  expect((await projectState(exec)).trackedCurrencies).toEqual([]);
});
