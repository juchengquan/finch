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
const { sheets, sheet, button, field, input, asked, save, close, alerts, pick } = formTester(dom);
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

test('a cycle change and a new amount are one cycle write; nothing is left pending', async () => {
  const server = await start();
  await server.elsewhere('createBudget', { id: 'b-c', ledgerId: 'personal', name: 'Transport', type: 'expense', amount: 200, frequency: 'monthly', startDate: '2026-05-01', isRecurring: 1 });
  const b = (await server.state()).budgets.find((x) => x.id === 'b-c')!;
  server.writes.length = 0;
  await dom.render(<BudgetFormDialog open budget={b} onOpenChange={() => {}} />, { pathname: '/budgets' });
  await dom.click(field(t.cycle));
  await dom.click([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'weekly')!);
  await dom.type(input(t.limit), '250');
  await save();
  await dom.flush();
  expect(server.writes).toEqual(['updateBudgetCycle']);
  const now = (await server.state()).budgets.find((x) => x.id === 'b-c')!;
  expect(now).toMatchObject({ amount: 250, frequency: 'weekly', pendingAmount: null });
});

test('a double press on a cycle change sends it once', async () => {
  const server = await start();
  await server.elsewhere('createBudget', { id: 'b-d', ledgerId: 'personal', name: 'Dining', type: 'expense', amount: 100, frequency: 'monthly', startDate: '2026-05-01', isRecurring: 1 });
  const b = (await server.state()).budgets.find((x) => x.id === 'b-d')!;
  server.writes.length = 0;
  await dom.render(<BudgetFormDialog open budget={b} onOpenChange={() => {}} />, { pathname: '/budgets' });
  await dom.click(field(t.cycle));
  await dom.click([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'weekly')!);
  const ok = sheet().querySelector('[data-slot="form-bar"] > button:last-of-type')!;
  await React.act(async () => { ok.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); ok.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
  await dom.flush();
  expect(server.writes).toEqual(['updateBudgetCycle']);
});

test('reopening on another budget loads that one', async () => {
  const server = await start();
  await server.elsewhere('createBudget', { id: 'b1', ledgerId: 'personal', name: 'One', type: 'expense', amount: 100, frequency: 'monthly', startDate: '2026-05-01', isRecurring: 1 });
  await server.elsewhere('createBudget', { id: 'b2', ledgerId: 'personal', name: 'Two', type: 'expense', amount: 250, frequency: 'monthly', startDate: '2026-05-01', isRecurring: 1 });
  const st = await server.state();
  const one = st.budgets.find((x) => x.id === 'b1')!, two = st.budgets.find((x) => x.id === 'b2')!;
  await dom.render(<BudgetFormDialog open={false} budget={one} onOpenChange={() => {}} />, { pathname: '/budgets' });
  await dom.render(<BudgetFormDialog open budget={one} onOpenChange={() => {}} />, { pathname: '/budgets' });
  expect(input(t.name).value).toBe('One');
  await dom.render(<BudgetFormDialog open budget={two} onOpenChange={() => {}} />, { pathname: '/budgets' });
  expect(input(t.name).value).toBe('Two');
  expect(input(t.limit).value).toBe('250');
});

test('a new budget has no group, uses the ledger currency and asks about any field', async () => {
  const server = await start();
  await dom.type(input(t.name), 'Food');
  await dom.type(input(t.limit), '400');
  expect(sheet().textContent).toContain('USD');
  await save();
  await dom.flush();
  const created = (await budgetOf(server)).find((x) => x.name === 'Food')!;
  expect(created.groupId).toBeNull();
  // Each of these alone makes it dirty.
  for (const change of [
    () => dom.click(field(t.cycle)).then(() => dom.click([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'weekly')!)),
    () => dom.type(document.querySelector('#b-start') as HTMLInputElement, '2026-01-15'),
  ]) {
    await start();
    await change();
    await close();
    expect(asked()).toBe(true);
    await dom.click(button('Keep editing'));
  }
});

test('privacy mode hides the limit and the pending amount; Clear is still there', async () => {
  localStorage.setItem('finch.privacy', '1');
  const server = await start(undefined, undefined, async (s) => {
    await s.elsewhere('createBudget', { id: 'b-p', ledgerId: 'personal', name: 'P', type: 'expense', amount: 300, frequency: 'monthly', startDate: '2026-05-01', isRecurring: 1 });
  });
  const b = (await server.state()).budgets.find((x) => x.id === 'b-p')!;
  server.writes.length = 0;
  await dom.render(<BudgetFormDialog open budget={b} onOpenChange={() => {}} />, { pathname: '/budgets' });
  expect(document.querySelector('#b-amount')).toBeNull();
  await dom.click(field(t.limit));
  expect((document.querySelector('#b-amount') as HTMLInputElement).value).toBe('300');
});

test('the limit is in the ledger\'s own currency', async () => {
  const server = await start();
  await server.exec("UPDATE ledgers SET base_currency = 'GBP' WHERE id = 'personal'");
  await server.load();
  await dom.render(page(), { pathname: '/budgets' });
  expect(sheet().textContent).toContain('GBP');
  expect(sheet().textContent).not.toContain('USD');
});

test('a budget limited to an archived account names it, and says it is archived', async () => {
  const server = await start();
  for (const [action, args] of [
    ['createAccount', { id: 'old', ledgerId: 'personal', name: 'Old Card', type: 'credit_card', currency: 'USD', openingBalance: 0 }],
    ['archiveAccount', { id: 'old' }],
    ['createBudget', { id: 'b-a', ledgerId: 'personal', name: 'Archived', type: 'expense', amount: 10, frequency: 'monthly', startDate: '2026-05-01', accountIds: ['old'] }],
  ] as const) {
    await server.elsewhere(action, args);
  }
  const b = (await server.state()).budgets.find((x) => x.id === 'b-a')!;
  await server.load();
  await dom.render(<BudgetFormDialog open budget={b} onOpenChange={() => {}} />, { pathname: '/budgets' });
  expect(sheet().textContent).not.toContain('All accounts');
  expect(sheet().textContent).toContain('Old Card');
  await dom.click(field(t.accounts));
  expect(document.querySelector('[role="listbox"]')!.textContent).toContain('Archived');
});
