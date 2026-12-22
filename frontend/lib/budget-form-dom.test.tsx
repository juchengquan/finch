// The budget form on the real write path: creating, editing only what changed,
// clearing an optional pick and the errors it refuses with.

import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import * as React from 'react';
import { BudgetFormDialog } from '@/components/budget-form-dialog';
import type { BudgetRow } from '@/lib/db/domain/budgets/types';
import { setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const { sheets, button, field, input, asked, save, close, alerts, pick } = formTester(dom);
const t = (await import('@/messages/en.json')).budgets.form;
let current: { open: boolean; budget?: BudgetRow; defaultType?: 'expense' | 'income' } = { open: false };
function Host() {
  const [open, setOpen] = React.useState(true);
  return <BudgetFormDialog {...current} open={open} onOpenChange={setOpen} />;
}
const page = () => <Host />;

async function start(budget?: BudgetRow, defaultType?: 'expense' | 'income', prepare?: (s: Awaited<ReturnType<typeof ledgerServer>>) => Promise<unknown>) {
  const server = await ledgerServer(dom);
  await prepare?.(server);
  await server.load();
  current = { open: true, budget, defaultType };
  await dom.render(page(), { pathname: '/budgets' });
  return server;
}
const budgetOf = async (s: Awaited<ReturnType<typeof ledgerServer>>) => (await s.state()).budgets;

afterEach(() => { current = { open: false }; });
afterAll(() => {});

test('a new spending budget: nothing is written until ✓, then once with what was filled', async () => {
  const server = await start();
  const before = (await budgetOf(server)).length;
  await dom.type(input(t.name), 'Food');
  await dom.type(input(t.limit), '400');
  await dom.click(field(t.accounts));
  await pick('Checking');
  await dom.key('Escape', document.querySelector('[role="combobox"]')!);
  await dom.click(field(t.categories));
  await pick('Groceries');
  await dom.key('Escape', document.querySelector('[role="combobox"]')!);
  expect((await budgetOf(server)).length).toBe(before);
  await save();
  expect(sheets()).toHaveLength(0);
  const [b] = (await budgetOf(server)).filter((x) => x.name === 'Food');  expect(b).toMatchObject({ type: 'expense', amount: 400, frequency: 'monthly', accountIds: ['chk'], categoryIds: ['food-groceries'] });
  expect(await server.audit()).toEqual([]);
});

test('editing: an amount alone is sent alone, and nothing changed only closes', async () => {
  const server = await start();
  await server.elsewhere('createBudget', { id: 'b-edit', ledgerId: 'personal', name: 'Gym', type: 'expense', amount: 400, frequency: 'monthly', startDate: '2026-05-01', isRecurring: 1 });
  const b = (await server.state()).budgets.find((x) => x.id === 'b-edit')!;
  server.writes.length = 0;
  const edit = () => dom.render(<BudgetFormDialog open budget={b} onOpenChange={() => {}} />, { pathname: '/budgets' });
  await edit();
  await dom.type(input(t.limit), '462');
  await save();
  await dom.flush();
  expect(server.writes).toEqual(['updateBudget']);
  expect((await server.state()).budgets.find((x) => x.id === 'b-edit')!.pendingAmount).toBe(462);
  // Unchanged: only closes.
  const b2 = (await server.state()).budgets.find((x) => x.id === 'b-edit')!;
  server.writes.length = 0;
  await dom.render(<BudgetFormDialog open budget={b2} onOpenChange={() => {}} />, { pathname: '/budgets' });
  await save();
  expect(server.writes).toEqual([]);
});

describe('the form guards', () => {
  test('a name and a limit greater than 0', async () => {
    const server = await start();
    await dom.type(input(t.limit), '0');
    await save();
    expect(alerts()).toBe(t.errors.name);
    await dom.type(input(t.name), 'X');
    await save();
    expect(alerts()).toBe(t.errors.limitGt0);
    expect(server.writes).toEqual([]);
  });

  test('an income goal needs something to match', async () => {
    const server = await start(undefined, 'income');
    await dom.type(input(t.name), 'Goal');
    await dom.type(input(t.target), '1000');
    await save();
    expect(alerts()).toBe(t.errors.needDimension);
    expect(server.writes).toEqual([]);
  });

  test('unsaved changes are asked about on ✕ and keep editing keeps them', async () => {
    await start();
    await dom.type(input(t.name), 'Draft');
    await close();
    expect(asked()).toBe(true);
    await dom.click(button('Keep editing'));
    expect(input(t.name).value).toBe('Draft');
  });
});
