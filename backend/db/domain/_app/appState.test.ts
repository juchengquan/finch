import { test, expect } from 'bun:test';
import { seededAndAudited } from '@/backend/db/core/test-utils';
import { applyMutation } from '@/backend/db/mutate';
import { projectState } from '@/backend/db/state';
import { ledgerBudgetList } from '@/shared/order';
import type { Exec } from '@/backend/db/core/repo';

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

test('a stored budget order is what the budgets page list renders', async () => {
  const exec = await seededAndAudited();
  // The seeded ledger's income budgets (enough for an order),
  // in the order the projection returns them (created_at — today's default).
  const income = (await projectState(exec)).budgets.filter((b) => b.ledgerId === 'personal' && b.type === 'income');
  expect(income.length).toBeGreaterThan(1);
  const before = income.map((b) => b.id);

  const view = async () => {
    const s = await projectState(exec);
    return ledgerBudgetList(s.budgets, {
      ledgerId: 'personal',
      groups: s.budgetGroups.filter((g) => g.ledgerId === 'personal'),
      order: s.budgetOrderByLedger.personal,
    }).ungrouped.filter((b) => b.type === 'income').map((b) => b.id);
  };
  // Unset → today's order.
  expect(await view()).toEqual(before);

  // Store the reverse order through the action; the visible list follows it.
  const reversed = [...before].reverse();
  await applyMutation(exec, 'setBudgetOrder', { ledgerId: 'personal', budgetIds: reversed });
  expect(await view()).toEqual(reversed);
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

test('setBudgetOrder refuses malformed args instead of wiping the stored order', async () => {
  const exec = await seededAndAudited();
  const [id] = await col(exec, 'SELECT id FROM budgets WHERE ledger_id = ? LIMIT 1', ['personal']);
  await applyMutation(exec, 'setBudgetOrder', { ledgerId: 'personal', budgetIds: [id] });

  for (const bad of [
    {},
    { ledgerId: 'personal' },
    { ledgerId: 'personal', budgetIds: 'abc' },
    { ledgerId: 'personal', budgetIds: [id, 7] },
  ]) {
    expect((await refusal(applyMutation(exec, 'setBudgetOrder', bad as never))).code).toBe('error.invalidArgs');
  }
  // A missing ledgerId is refused for that, not silently looked up as "undefined".
  expect((await refusal(applyMutation(exec, 'setBudgetOrder', { budgetIds: [id] } as never))).code)
    .toBe('error.required.ledgerId');
  expect((await projectState(exec)).budgetOrderByLedger).toEqual({ personal: [id] });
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

test('setLedgerOrder refuses an unknown or repeated ledger id, writing nothing', async () => {
  const exec = await seededAndAudited();
  expect((await refusal(applyMutation(exec, 'setLedgerOrder', { ledgerIds: ['nope'] }))).code)
    .toBe('error.order.unknownId');
  expect((await refusal(applyMutation(exec, 'setLedgerOrder', { ledgerIds: ['personal', 'personal'] }))).code)
    .toBe('error.order.duplicateId');
  expect((await projectState(exec)).ledgerOrder).toEqual([]);
});

test('setLedgerOrder refuses malformed args instead of wiping the stored order', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'setLedgerOrder', { ledgerIds: ['family', 'personal'] });

  for (const bad of [{}, { ledgerIds: 'personal' }, { ledgerIds: ['personal', 7] }]) {
    expect((await refusal(applyMutation(exec, 'setLedgerOrder', bad as never))).code).toBe('error.invalidArgs');
  }
  expect((await projectState(exec)).ledgerOrder).toEqual(['family', 'personal']);
});

// ─── tracked currencies ────────────────────────────────────────────────────

test('tracked currencies normalise, persist, and distinguish unset from empty', async () => {
  const exec = await seededAndAudited();
  expect((await projectState(exec)).trackedCurrencies).toBeNull();

  // Out-of-set ISO codes (not one of the six the pickers know) are kept.
  await applyMutation(exec, 'setTrackedCurrencies', { codes: [' eur ', 'JPY', 'eur', 'USD', '', 'krw'] });
  expect((await projectState(exec)).trackedCurrencies).toEqual(['EUR', 'JPY', 'KRW']);

  await applyMutation(exec, 'setTrackedCurrencies', { codes: [] });
  expect((await projectState(exec)).trackedCurrencies).toEqual([]);
});

test('setTrackedCurrencies refuses malformed args instead of wiping the stored set', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'setTrackedCurrencies', { codes: ['EUR'] });

  for (const bad of [{}, { codes: 'EUR' }, { codes: ['EUR', 7] }, { codes: null }]) {
    expect((await refusal(applyMutation(exec, 'setTrackedCurrencies', bad as never))).code).toBe('error.invalidArgs');
  }
  expect((await projectState(exec)).trackedCurrencies).toEqual(['EUR']);
});
