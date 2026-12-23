import { expect, test } from 'bun:test';
import { applyMutation } from '@/backend/db/mutate';
import { seededAndAudited } from '@/backend/db/core/test-utils';

// Creating always stored the trimmed name; renaming checked it and stored the other.
test('a renamed tag, merchant, group, category, account, budget or template is stored without the spaces around it', async () => {
  const exec = await seededAndAudited();
  await applyMutation(exec, 'createAccountGroup', { id: 'ag-x', name: 'Group' });
  await applyMutation(exec, 'createBudgetGroup', { id: 'bgg-x', name: 'Group' });
  await applyMutation(exec, 'createBudget', { id: 'bgt-x', ledgerId: 'personal', name: 'Budget', type: 'expense', amount: 5, frequency: 'monthly', startDate: '2026-05-01' });
  const first = async (table: string) => String((await exec(`SELECT id FROM ${table} LIMIT 1`))[0].id);
  for (const [action, table, id] of [
    ['updateTag', 'tags', await first('tags')],
    ['updateCounterparty', 'counterparties', 'cp-02'],
    ['updateAccountGroup', 'account_groups', 'ag-x'],
    ['updateBudgetGroup', 'budget_groups', 'bgg-x'],
    ['updateCategory', 'categories', 'food'],
    ['updateAccount', 'accounts', 'chk'],
    ['updateBudget', 'budgets', 'bgt-x'],
    ['updateScheduled', 'scheduled_templates', await first('scheduled_templates')],
  ] as const) {
    await applyMutation(exec, action, { id, patch: { name: '  New name ' } });
    expect([table, (await exec(`SELECT name FROM ${table} WHERE id = ?`, [id]))[0].name]).toEqual([table, 'New name']);
    await expect(applyMutation(exec, action, { id, patch: { name: '   ' } })).rejects.toThrow();
  }
});
