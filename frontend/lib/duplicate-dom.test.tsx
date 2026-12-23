// Duplicate and Undo on the real write path: a copy of every kind of transaction, and
// what a delete took put back.

import { afterEach, describe, expect, test } from 'bun:test';
import * as React from 'react';
import en from '@/shared/messages/en.json';
import { useTransactionDialog } from '@/components/transaction-dialog';
import { Toaster } from '@/components/ui/sonner';
import { localToday } from '@/shared/local-today';
import { useFinanceStore } from '@/lib/store';
import type { Tx } from '@/shared/types/transactions';
import { setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const { missing, sheets, sheet, button, field, input, asked, save, close, choose } = formTester(dom);
const t = en.txn;
type Server = Awaited<ReturnType<typeof ledgerServer>>;

const consoleError = console.error;
afterEach(() => { console.error = consoleError; });
const quiet = () => { console.error = () => {}; };

function Opener({ id }: { id: string }) {
  const { openTransaction } = useTransactionDialog();
  return <button type="button" onClick={() => openTransaction(id)}>open</button>;
}

/** Open a transaction in its view. */
async function open(match: (tx: Tx) => boolean, prepare?: (server: Server) => Promise<unknown>) {
  const server = await ledgerServer(dom);
  await prepare?.(server);
  const tx = await server.find(match);
  await server.load();
  const page = await dom.render(<><Opener id={tx.id} /><Toaster /></>);
  await dom.click(page.querySelector('button')!);
  const before = new Set((await server.state()).transactions.map((x) => x.id));
  const added = async () => (await server.state()).transactions.filter((x) => !before.has(x.id));
  const duplicate = () => dom.click(button(t.actions.duplicate, sheet()));
  return { server, tx, added, duplicate };
}
const named = (merchant: string) => (tx: Tx) => tx.merchant === merchant;
const purchase = { ledgerId: 'personal', accountId: 'chk', merchant: 'Market', categoryId: 'food', amount: -30, currency: 'USD', date: '2026-05-02', time: '10:00' };

describe('Duplicate', () => {
  test('spending: the same again, dated now, without its note, and nothing is written until ✓', async () => {
    const { server, tx, added, duplicate } = await open(named('Blue Bottle Coffee'));
    await duplicate();
    expect(server.writes).toEqual([]);
    expect(sheets()).toHaveLength(1);
    expect(input(en.add.fields.amount).value).toBe('6.75');
    expect(field('Merchant').textContent).toContain('Blue Bottle Coffee');
    expect(field('Tags').textContent).toContain('Business');
    expect(input(en.add.fields.note).value).toBe('');
    expect(input(en.add.fields.date).value.slice(0, 10)).toBe(localToday());
    await save();
    expect(await added()).toMatchObject([{ merchant: tx.merchant, nativeAmount: -6.75, account: tx.account, category: tx.category, tags: tx.tags, date: localToday(), kind: 'expense' }]);
    expect(await server.audit()).toEqual([]);
  });

  test('left as it was opened, the copy closes without a question', async () => {
    const { server, duplicate } = await open(named('Blue Bottle Coffee'));
    await duplicate();
    await close();
    expect(asked()).toBe(false);
    expect(sheets()).toHaveLength(0);
    expect(server.writes).toEqual([]);
  });

  test('income stays income', async () => {
    const { added, duplicate } = await open(named('Acme Payroll'));
    await duplicate();
    expect(button(en.add.types.income, sheet()).getAttribute('aria-pressed')).toBe('true');
    await save();
    expect(await added()).toMatchObject([{ kind: 'income', nativeAmount: 2900, account: 'chk' }]);
  });

  test('a refund stays one of the same purchase, and isn’t a type to pick', async () => {
    let shop = '';
    const { server, added, duplicate } = await open((x) => x.kind === 'refund', async (s) => {
      shop = (await s.find(named('Apple'))).id;
      await s.elsewhere('addTransaction', { ...purchase, accountId: 'cc', merchant: 'Apple', categoryId: 'shop', amount: 20, kind: 'refund', refundedTransactionId: shop });
    });
    await duplicate();
    expect(missing(() => button(en.add.types.income, sheet()))).toBe(true);
    expect(field(t.refundOf.label).textContent).toContain('Apple');
    await save();
    expect(await added()).toMatchObject([{ kind: 'refund', nativeAmount: 20, refundedTransactionId: shop }]);
    expect(await server.audit()).toEqual([]);
  });

  test('a transfer keeps both accounts and its direction', async () => {
    const { server, added, duplicate } = await open((x) => x.kind === 'transfer' && x.amount > 0, (s) =>
      s.elsewhere('createTransfer', { fromAccountId: 'sav', toAccountId: 'chk', fromAmount: 75, date: '2026-05-03' }));
    await duplicate();
    const from = field(en.add.fields.from).textContent;
    const to = field(en.add.fields.to).textContent;
    await save();
    expect(server.writes).toEqual(['createTransfer']);
    const legs = await added();
    expect(legs).toHaveLength(2);
    const name = async (id: string) => (await server.state()).accounts.find((a) => a.id === id)!.name;
    expect(from).toContain(await name(legs.find((x) => x.amount < 0)!.account));
    expect(to).toContain(await name(legs.find((x) => x.amount > 0)!.account));
  });

  test('a transfer between ledgers is one again, with what arrived the first time', async () => {
    const { server, added, duplicate } = await open((x) => x.kind === 'interledger' && x.ledgerId === 'personal', (s) =>
      s.elsewhere('createInterledgerTransfer', { fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 100, toAmount: 131, date: '2026-05-03' }));
    await duplicate();
    expect(input(en.add.fields.received).value).toBe('131.00');
    await close();
    expect(asked()).toBe(false);
    await dom.click(document.querySelector('button')!);
    await duplicate();
    // Another amount: what arrived then says nothing about it.
    await dom.type(input(en.add.fields.sent), '200');
    expect(input(en.add.fields.received).value).not.toBe('131.00');
    await dom.type(input(en.add.fields.received), '260');
    await save();
    expect(server.writes).toEqual(['createInterledgerTransfer']);
    expect((await added()).map((x) => [x.ledgerId, x.nativeAmount]).sort()).toEqual([['family', 260], ['personal', -200]]);
    expect(await server.audit()).toEqual([]);
  });

  test('a split is copied, and follows another amount until it is changed itself', async () => {
    const { server, added, duplicate } = await open(named('Market'), (s) =>
      s.elsewhere('addTransaction', { ...purchase, splits: [{ categoryId: 'food', amount: -20 }, { categoryId: 'shop', amount: -10 }] }));
    await duplicate();
    await dom.type(input(en.add.fields.amount), '60');
    expect([1, 2].map((n) => input(`Amount of part ${n}`).value)).toEqual(['40.00', '20.00']);
    await save();
    expect(server.writes).toEqual(['addTransaction']);
    expect((await added())[0].splits!.map((x) => [x.categoryId, x.amount])).toEqual([['food', -40], ['shop', -20]]);
    expect(await server.audit()).toEqual([]);
  });

  test('one in another currency keeps it', async () => {
    const { added, duplicate } = await open(named('Hawker'), (s) => s.elsewhere('addTransaction', { ...purchase, merchant: 'Hawker', amount: -12, currency: 'SGD' }));
    await duplicate();
    expect(sheet().querySelector(`button[aria-label="${en.add.fields.currency}: SGD"]`)).toBeTruthy();
    await save();
    expect(await added()).toMatchObject([{ currency: 'SGD', nativeAmount: -12, account: 'chk' }]);
  });

  test('from an archived account it asks for another one, and stays in its currency', async () => {
    const { server, added, duplicate } = await open(named('Market'), async (s) => {
      await s.elsewhere('addTransaction', { ...purchase, accountId: 'sav' });
      await s.elsewhere('archiveAccount', { id: 'sav' });
    });
    await duplicate();
    expect(field('Account').textContent).toContain(en.picker.account.placeholder);
    await save();
    expect(sheet().textContent).toContain(en.add.errors.account);
    expect(server.writes).toEqual([]);
    await choose('Account', 'Chase');
    await save();
    expect(await added()).toMatchObject([{ account: 'chk', nativeAmount: -30 }]);
  });

  test('an adjustment is the same difference again, as a balance to reach', async () => {
    const { server, added, duplicate } = await open((x) => x.kind === 'adjustment', async (s) => {
      const { balance } = (await s.state()).accounts.find((a) => a.id === 'chk')!;
      await s.elsewhere('adjustAccountBalance', { accountId: 'chk', targetBalance: balance - 25, date: '2026-05-20' });
    });
    const { balance } = (await server.state()).accounts.find((a) => a.id === 'chk')!;
    await duplicate();
    expect(Number(input(en.accounts.detail.adjustDialog.targetBalance).value)).toBeCloseTo(balance - 25, 2);
    await save();
    expect(server.writes).toEqual(['adjustAccountBalance']);
    expect((await server.state()).accounts.find((a) => a.id === 'chk')!.balance).toBeCloseTo(balance - 25, 2);
    expect(await added()).toMatchObject([{ kind: 'adjustment', nativeAmount: -25 }]);
  });

  test('isn’t offered for a purchase paid from several accounts', async () => {
    await open(named('Costco'), (s) => s.elsewhere('addTransaction', {
      ...purchase, merchant: 'Costco', accounts: [{ accountId: 'chk', amount: -20, currency: 'USD' }, { accountId: 'cc', amount: -10, currency: 'USD' }],
    }));
    expect(missing(() => button(t.actions.duplicate, sheet()))).toBe(true);
    expect(button(t.actions.delete, sheet())).toBeTruthy();
  });

  test('asks about unsaved changes first, and copies what is saved', async () => {
    const { duplicate } = await open(named('Blue Bottle Coffee'));
    await dom.type(input(t.fields.amount), '99');
    await duplicate();
    expect(asked()).toBe(true);
    await dom.click(button(en.form.unsaved.discard));
    expect(input(en.add.fields.amount).value).toBe('6.75');
  });

  test('in privacy mode its amount stays hidden until it is asked for', async () => {
    window.localStorage.setItem('finch.privacy', '1');
    const { duplicate } = await open(named('Blue Bottle Coffee'));
    await duplicate();
    expect(sheet().textContent).toContain(t.hiddenAmount);
    expect(missing(() => input(en.add.fields.amount))).toBe(true);
    expect(sheet().textContent).not.toContain('6.75');
    await dom.click(field(en.add.fields.amount));
    expect(input(en.add.fields.amount).value).toBe('6.75');
  });
});

describe('Undo after a delete', () => {
  const toastButton = (name: string) => [...document.querySelectorAll('[data-sonner-toast]:not([data-removed="true"]) button')].find((b) => b.textContent === name) as HTMLElement | undefined;
  const toasts = () => [...document.querySelectorAll('[data-sonner-toast]')].map((x) => x.textContent).join('\n');
  const settle = () => React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
  const remove = async () => {
    await dom.click(button(t.actions.delete, sheet()));
    const dialog = document.querySelector('[role="alertdialog"]')!;
    await dom.click(button(en.common.delete, dialog));
    await settle();
  };
  const facts = (s: Awaited<ReturnType<Server['state']>>) => JSON.stringify({
    tx: [...s.transactions].sort((a, b) => a.id.localeCompare(b.id)), accounts: s.accounts.map((a) => [a.id, a.balance]), attachments: s.attachments,
  });

  test('puts back everything of it, once, however often it is pressed', async () => {
    const { server, tx } = await open(named('Blue Bottle Coffee'));
    const before = facts(await server.state());
    await remove();
    expect((await server.state()).transactions.some((x) => x.entryId === tx.entryId)).toBe(false);
    expect(sheets()).toHaveLength(0);
    const undo = toastButton(en.undo.action)!;
    await dom.click(undo);
    await dom.click(undo);
    await settle();
    expect(server.writes.filter((w) => w === 'undoDelete')).toHaveLength(1);
    expect(facts(await server.state())).toBe(before);
    expect(useFinanceStore.getState().transactions.some((x) => x.entryId === tx.entryId)).toBe(true);
    expect(toasts()).toContain('Transaction restored');
    expect(await server.audit()).toEqual([]);
  });

  test('goes when something else is changed', async () => {
    const { server } = await open(named('Blue Bottle Coffee'));
    await remove();
    expect(toastButton(en.undo.action)).toBeTruthy();
    const other = await server.find(named('Netflix'));
    await React.act(async () => { useFinanceStore.getState().setCleared(other.id, true); });
    await settle();
    expect(toastButton(en.undo.action)).toBeTruthy(); // a mark on another row keeps it
    await React.act(async () => { useFinanceStore.getState().createTag({ name: 'Later' }); });
    await settle();
    expect(toastButton(en.undo.action) === undefined).toBe(true);
  });

  test('after a change in another tab it says that it is too late', async () => {
    quiet();
    const { server, tx } = await open(named('Blue Bottle Coffee'));
    await remove();
    await server.elsewhere('createTag', { name: 'Later', ledgerId: 'personal' });
    await dom.click(toastButton(en.undo.action)!);
    await settle();
    expect(toasts()).toContain(en.undo.failed);
    expect(toastButton(en.undo.retry) === undefined).toBe(true);
    expect((await server.state()).transactions.some((x) => x.entryId === tx.entryId)).toBe(false);
  });

  test('without an answer it offers to try again, which finds out', async () => {
    quiet();
    const { server, tx } = await open(named('Blue Bottle Coffee'));
    await remove();
    server.breaks(() => 'lost');
    await dom.click(toastButton(en.undo.action)!);
    await settle();
    expect(toasts()).toContain(en.undo.failed);
    server.breaks(null);
    await dom.click(toastButton(en.undo.retry)!);
    await settle();
    expect(toasts()).toContain('Transaction restored');
    expect((await server.state()).transactions.filter((x) => x.entryId === tx.entryId)).toHaveLength(1);
    expect(await server.audit()).toEqual([]);
  });

  test('a refused delete offers nothing and says why', async () => {
    quiet();
    const { server, tx } = await open(named('Blue Bottle Coffee'));
    server.breaks(() => 'refused');
    await remove();
    expect(toastButton(en.undo.action) === undefined).toBe(true);
    expect((await server.state()).transactions.some((x) => x.entryId === tx.entryId)).toBe(true);
  });
});
