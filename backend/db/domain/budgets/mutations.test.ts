import { test, expect } from 'bun:test';
import { applyMutation } from '@/backend/db/mutate';
import { seededAndAudited } from '@/backend/db/core/test-utils';
import { I18nError } from '@/shared/i18n-error';
import { updateBudgetCycle } from '@/backend/db/domain/budgets/queries';

test('updateBudgetCycle throws I18nError when budget is not found', async () => {
  const exec = await seededAndAudited();
  await expect(
    updateBudgetCycle(exec, 'budget-nonexistent', { frequency: 'monthly', startDate: '2026-01-01', amount: 100 }),
  ).rejects.toThrow(I18nError);
});

test('duplicate guard: a second budget with the same name+cycle is rejected', async () => {
  const exec = await seededAndAudited();
  const b = { ledgerId: 'personal', name: 'Groceries', type: 'expense', amount: 600, frequency: 'monthly', startDate: '2026-05-01' };
  await applyMutation(exec, 'createBudget', { id: 'bgt-a', ...b });
  await expect(applyMutation(exec, 'createBudget', { id: 'bgt-b', ...b })).rejects.toThrow(/already exists/i);
  // Same name, different start_date (cycle) is fine.
  await applyMutation(exec, 'createBudget', { id: 'bgt-c', ...b, startDate: '2026-06-01' });
  const rows = await exec("SELECT COUNT(*) AS c FROM budgets WHERE name = 'Groceries'");
  expect(Number(rows[0].c)).toBe(2);
});

test('an amount-only updateBudget patch stages the change on a recurring budget', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createBudget', {
    id: 'bgt-stage', ledgerId: 'personal', name: 'Stage me', type: 'expense',
    amount: 500, frequency: 'monthly', startDate: '2026-05-01', isRecurring: 1,
  });
  await applyMutation(exec, 'updateBudget', { id: 'bgt-stage', patch: { amount: 650 } });
  const [staged] = await exec("SELECT amount, pending_amount FROM budgets WHERE id = 'bgt-stage'");
  expect(Number(staged.amount)).toBe(500);
  expect(Number(staged.pending_amount)).toBe(650);

  // A patch carrying another field updates directly instead of staging.
  await applyMutation(exec, 'updateBudget', {
    id: 'bgt-stage', patch: { amount: 700, name: 'Stage me too' },
  });
  const [direct] = await exec("SELECT name, amount FROM budgets WHERE id = 'bgt-stage'");
  expect(String(direct.name)).toBe('Stage me too');
  expect(Number(direct.amount)).toBe(700);
});

test('renaming a budget into another with its cycle says so, in words', async () => {
  const exec = await seededAndAudited();
  const b = { ledgerId: 'personal', type: 'expense', amount: 600, frequency: 'monthly', startDate: '2026-05-01' };
  await applyMutation(exec, 'createBudget', { id: 'bgt-a', name: 'Groceries', ...b });
  await applyMutation(exec, 'createBudget', { id: 'bgt-b', name: 'Food', ...b });
  await expect(applyMutation(exec, 'updateBudget', { id: 'bgt-b', patch: { name: 'Groceries ' } }))
    .rejects.toMatchObject({ code: 'error.duplicate.budget' });
});
