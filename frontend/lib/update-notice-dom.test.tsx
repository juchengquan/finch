// finch was updated on the server while a page stayed open: what the person sees when that
// page saves something, on the real write path.

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as React from 'react';
import { toast } from 'sonner';
import { AccountFormDialog } from '@/components/account-form';
import { NewLedgerDialog } from '@/components/new-ledger-dialog';
import { RuleBuilderDialog } from '@/components/rule-builder-dialog';
import { useAddExpense } from '@/components/add-expense-dialog';
import { BudgetFormDialog } from '@/components/budget-form-dialog';
import { StoreHydration } from '@/components/store-hydration';
import { TransactionRow } from '@/components/transaction-row';
import { UpdateNotice } from '@/components/update-notice';
import { useUndoToast } from '@/components/use-undo-toast';
import en from '@/shared/messages/en.json';
import zh from '@/shared/messages/zh-CN.json';
import { useFinanceStore } from '@/lib/store';
import { setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer, outdatedAnswer } from './ledger-server.fixtures';

const dom = setupDom();
const { sheets, button, field, input, save, alerts, choose } = formTester(dom);

const consoleError = console.error;
let toastsBefore = 0;
beforeEach(() => { console.error = () => {}; toastsBefore = toast.getHistory().length; });
afterEach(() => { console.error = consoleError; });
/** Toasts shown since the test began. */
const toasts = () => toast.getHistory().slice(toastsBefore).map((x) => ('title' in x ? x.title : ''));
const notices = () => [...document.querySelectorAll('[data-slot="update-notice"]')];
/** It is said once, and by nothing else. */
const saidOnce = () => {
  expect(notices().length).toBe(1);
  expect(notices()[0].textContent).toContain(en.updateNotice.title);
  expect(toasts()).toEqual([]);
  expect(document.body.textContent).not.toContain('from the server');
};

/** The app's two notices around a page that has the ledger. */
async function show(page: (server: Awaited<ReturnType<typeof ledgerServer>>) => React.ReactElement) {
  const server = await ledgerServer(dom);
  await server.load();
  const el = await dom.render(<><StoreHydration /><UpdateNotice />{page(server)}</>);
  server.writes.length = 0;
  expect(notices().length).toBe(0);
  server.breaks(() => 'outdated');
  return { server, el };
}

function AddButton() {
  const { openAddExpense } = useAddExpense();
  return <button type="button" onClick={() => openAddExpense({})}>open</button>;
}

function DeletedButton() {
  const undoToast = useUndoToast();
  return <button type="button" onClick={() => undoToast({ message: 'Deleted', count: 1, undo: 'token' })}>delete</button>;
}

test('a half-filled form: nothing is written, all that was typed stays, and it is said once', async () => {
  const { server, el } = await show(() => <AddButton />);
  const before = (await server.state()).transactions.length;
  await dom.click(el.querySelector('button')!);
  await dom.type(input(en.add.fields.amount), '4.5');
  await choose('Account', 'Checking');
  await dom.type(input(en.add.fields.note), 'Bun');
  await save();
  saidOnce();
  await save(); // again: refused again, and nothing more is said
  saidOnce();
  expect(server.writes).toEqual(['addTransaction', 'addTransaction']);
  expect((await server.state()).transactions).toHaveLength(before);
  expect(sheets().length).toBe(1);
  expect(alerts()).toBe('');
  expect([input(en.add.fields.amount).value, input(en.add.fields.note).value, field('Account').textContent]).toEqual(['4.5', 'Bun', 'AccountChase Checking']);
  expect(input(en.add.fields.amount).closest('[inert]') === null).toBe(true); // and can still be worked on, or copied
});

test('it stands outside the open form, where a screen reader still finds it, and only its button reloads', async () => {
  const { el } = await show(() => <AddButton />);
  const reload = spyOn(window.location, 'reload').mockImplementation(() => {});
  try {
    await dom.click(el.querySelector('button')!);
    await dom.type(input(en.add.fields.amount), '4.5');
    await save();
    const [notice] = notices();
    expect(notice.parentElement === document.body).toBe(true); // not the elements: a failure would print the whole page
    expect(notice.getAttribute('role')).toBe('alert');
    expect(notice.closest('[aria-hidden="true"]') === null).toBe(true);
    await dom.click(field('Account')); // a dialog that opens later hides what is outside it
    expect(document.querySelectorAll('[role="combobox"]').length).toBeGreaterThan(0);
    expect(notice.closest('[aria-hidden="true"]') === null).toBe(true);
    expect(notice.getAttribute('aria-hidden') === null).toBe(true);
    expect(notice.getAttribute('data-base-ui-inert') === null).toBe(true);
    notice.setAttribute('aria-hidden', 'true');
    await dom.flush();
    expect(notice.getAttribute('aria-hidden') === null).toBe(true);
    // The page and the form start below it.
    expect(document.documentElement.style.getPropertyValue('--finch-notice-height')).not.toBe('');
    expect(reload).not.toHaveBeenCalled();
    await dom.click(button(en.updateNotice.reload, notice));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sheets().length).toBe(1);
  } finally {
    reload.mockRestore();
  }
});

test('a modal form keeps Tab inside it; Alt+R reloads from a field in it', async () => {
  const { el } = await show(() => <AddButton />);
  const reload = spyOn(window.location, 'reload').mockImplementation(() => {});
  try {
    await dom.click(el.querySelector('button')!);
    await dom.type(input(en.add.fields.amount), '4.5');
    await save();
    const amount = input(en.add.fields.amount);
    amount.focus();
    await dom.key('r', amount, { altKey: true, code: 'KeyR' });
    expect(reload).toHaveBeenCalledTimes(1);
    await dom.key('r', amount, { ctrlKey: true, shiftKey: true, code: 'KeyR' });
    expect(reload).toHaveBeenCalledTimes(2);
    await dom.key('r', amount, { code: 'KeyR' }); // plain typing is not a reload
    expect(reload).toHaveBeenCalledTimes(2);
    expect(notices().length).toBe(1);
  } finally {
    reload.mockRestore();
  }
});

function LedgerHost() {
  const [open, setOpen] = React.useState(true);
  return <NewLedgerDialog open={open} onOpenChange={setOpen} />;
}

test('a new ledger refused for the version: nothing made, said, closed or lost', async () => {
  const { server } = await show(() => <LedgerHost />);
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
  await dom.type(dialog().querySelector<HTMLInputElement>('#new-ledger-name')!, 'Studio');
  await dom.click([...dialog().querySelectorAll('button')].find((b) => b.textContent === en.ledgerSwitcher.newDialog.create)!);
  await dom.flush();
  saidOnce();
  expect(server.writes).toEqual(['createLedger']);
  expect(dialog() !== null).toBe(true);
  expect(dialog().querySelector<HTMLInputElement>('#new-ledger-name')!.value).toBe('Studio');
  expect(useFinanceStore.getState().ledgers.some((l) => l.name === 'Studio')).toBe(false);
});

test('a rule being built is refused for the version: the draft stays and nothing says created', async () => {
  const { server } = await show(() => (
    <RuleBuilderDialog
      rule={null}
      open
      onClose={() => {}}
      prefill={{ name: 'Ramen rule', leaves: [{ field: 'merchant', op: 'contains', value: 'Ramen' }], actions: [{ type: 'set_category', categoryId: 'food' }] }}
    />
  ));
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
  const name = dialog().querySelector<HTMLInputElement>('#rule-name')!;
  expect(name.value).toBe('Ramen rule');
  await dom.click([...dialog().querySelectorAll('button')].find((b) => b.textContent === en.ruleBuilder.footer.createRule)!);
  await dom.flush();
  saidOnce();
  expect(server.writes).toEqual(['createRule']);
  expect(dialog() !== null).toBe(true);
  expect(dialog().querySelector<HTMLInputElement>('#rule-name')!.value).toBe('Ramen rule');
  expect(useFinanceStore.getState().rules.some((r) => r.name === 'Ramen rule')).toBe(false);
});

test('a change shown at once is taken back, without the message of a refused save', async () => {
  const { server } = await show(() => <div />);
  const [{ id }] = useFinanceStore.getState().transactions;
  void useFinanceStore.getState().deleteTransaction(id);
  await dom.flush();
  saidOnce();
  expect(server.writes).toEqual(['deleteTransactionSkippingOccurrence']);
  expect(useFinanceStore.getState().transactions.some((x) => x.id === id)).toBe(true);
});

test('what finch asks for by itself says it too: rates, when the page comes back to the front', async () => {
  const { RatesOnOpen } = await import('@/components/rates-on-open');
  dom.setStore();
  dom.serve((path, init) => (path === 'rates' && init?.method === 'POST' ? outdatedAnswer() : undefined));
  await dom.render(<><UpdateNotice /><RatesOnOpen /></>);
  await dom.flush();
  saidOnce();
});

describe('no form adds its own message', () => {
  test('the transaction view', async () => {
    const { server, el } = await show(() => <TransactionRow tx={useFinanceStore.getState().transactions.find((x) => x.merchant === 'Whole Foods Market')!} />);
    await dom.click(el.querySelector('[data-slot="money-row"] button')!);
    await dom.type(input(en.txn.fields.note), 'typed');
    await save();
    expect(server.writes).toEqual(['editTransaction']);
    saidOnce();
    expect([alerts(), input(en.txn.fields.note).value]).toEqual(['', 'typed']);
  });

  test('an account', async () => {
    const { server } = await show(() => <AccountFormDialog open onOpenChange={() => {}} />);
    await dom.type(input(en.accounts.form.name), 'Typed');
    await save();
    expect(server.writes).toEqual(['createAccount']);
    saidOnce();
    expect([alerts(), input(en.accounts.form.name).value]).toEqual(['', 'Typed']);
  });

  test('a budget', async () => {
    const { server } = await show(() => <BudgetFormDialog open onOpenChange={() => {}} />);
    await dom.type(input(en.budgets.form.name), 'Typed');
    await dom.type(input(en.budgets.form.limit), '50');
    await save();
    expect(server.writes).toEqual(['createBudget']);
    saidOnce();
    expect([alerts(), input(en.budgets.form.name).value]).toEqual(['', 'Typed']);
  });
});

describe('no toast on top of it', () => {
  const refuse = () => dom.serve((_, init) => (init?.method === 'GET' ? undefined : outdatedAnswer()));

  test('undo', async () => {
    const { el } = await show(() => <DeletedButton />);
    await dom.click(el.querySelector('button')!);
    const shown = toast.getHistory().at(-1) as unknown as { id: string | number; action: { onClick: () => void } };
    toastsBefore += 1;
    shown.action.onClick();
    await dom.flush();
    saidOnce();
    toast.dismiss(shown.id);
  });

  test('Backup now', async () => {
    const { default: BackupsPage } = await import('@/app/(main)/settings/backups/page');
    dom.setStore({ backupConfig: { frequencyMs: 0, retention: 10 } });
    refuse();
    await dom.render(<><UpdateNotice /><BackupsPage /></>);
    await dom.click(button(en.settings.backups.now.button));
    saidOnce();
  });

  test('the switch of the exchange rates, and Refresh now', async () => {
    const { default: CurrenciesPage } = await import('@/app/(main)/settings/currencies/page');
    dom.setStore({ trackedCurrencies: ['EUR'] });
    const status = { allowed: true, auto: true, lastUpdated: null, lastFailed: null, held: [] };
    dom.serve((path, init) => (path !== 'rates' ? undefined : init?.method === 'GET' ? new Response(JSON.stringify(status)) : outdatedAnswer()));
    await dom.render(<><UpdateNotice /><CurrenciesPage /></>);
    await dom.flush();
    await dom.click(document.querySelector('[role="switch"]')!);
    saidOnce();
    await dom.click(button(en.exchangeRates.auto.refreshButton));
    saidOnce();
  });
});

test('in Chinese', () => {
  expect(zh.updateNotice).toEqual({
    title: 'finch 已更新',
    body: '这个页面已不能保存。你输入的内容会保留到重新加载为止，需要的话请先复制。',
    reload: '重新加载',
    shortcut: 'Alt+R',
  });
});
