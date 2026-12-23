// Adding a transaction, on the real write path.

import { afterEach, describe, expect, test } from 'bun:test';
import * as React from 'react';
import en from '@/messages/en.json';
import { useAddExpense } from '@/components/add-expense-dialog';
import type { AddType } from '@/components/add-expense-form';
import { localToday } from '@/lib/local-today';
import { useFinanceStore } from '@/lib/store';
import { setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const { missing, sheets, sheet, button, field, input, asked, save, close, alerts, pick, choose, attach } = formTester(dom);
const t = en.add;

function Opener({ type }: { type?: AddType }) {
  const { openAddExpense } = useAddExpense();
  return <button type="button" onClick={() => openAddExpense({ type })}>open</button>;
}

async function start(type?: AddType, prepare?: (server: Awaited<ReturnType<typeof ledgerServer>>) => Promise<unknown>) {
  const server = await ledgerServer(dom);
  await prepare?.(server);
  await server.load();
  const page = await dom.render(<Opener type={type} />);
  await dom.click(page.querySelector('button')!);
  const before = new Set((await server.state()).transactions.map((x) => x.id));
  /** What the form added. */
  const added = async () => (await server.state()).transactions.filter((x) => !before.has(x.id));
  return { server, added };
}

const consoleError = console.error;
afterEach(() => { console.error = consoleError; });
const quiet = () => { console.error = () => {}; };

test('spending: nothing is written until \u2713, then the transaction with its new merchant', async () => {
  const { server, added } = await start();
  await dom.type(input(t.fields.amount), '4.5');
  await choose('Account', 'Checking');
  await choose('Category', 'Coffee');
  await dom.click(field('Merchant'));
  await pick('Corner Bakery');
  await dom.type(input(t.fields.note), 'Bun');
  expect(server.writes).toEqual([]);
  await save();
  expect(server.writes).toEqual(['addTransaction']);
  expect(sheets()).toHaveLength(0);
  const [tx, ...rest] = await added();
  expect(rest).toEqual([]);
  expect(tx).toMatchObject({ merchant: 'Corner Bakery', nativeAmount: -4.5, account: 'chk', category: 'food-coffee', note: 'Bun', date: localToday(), kind: 'expense' });
  expect((await server.state()).counterparties.find((c) => c.name === 'Corner Bakery')!.id).toBe(tx.counterpartyId!);
  expect(await server.audit()).toEqual([]);
});

test('a merchant is not left behind by a transaction that was refused', async () => {
  quiet();
  const { server } = await start();
  await dom.type(input(t.fields.amount), '4.5');
  await dom.click(field('Merchant'));
  await pick('Corner Bakery');
  // The account goes while the form is open.
  await server.exec('PRAGMA foreign_keys = OFF');
  await server.exec("DELETE FROM accounts WHERE id = 'chk'");
  await save();
  expect(alerts()).toContain('Not saved.');
  expect((await server.state()).counterparties.some((c) => c.name === 'Corner Bakery')).toBe(false);
});

test('income is positive, and starts in no spending category when there are income ones', async () => {
  const { added } = await start('income', (s) => s.elsewhere('createCategory', { name: 'Salary', ledgerId: 'personal', type: 'income' }));
  expect(field('Category').textContent).toContain('Salary');
  await dom.type(input(t.fields.amount), '100');
  await save();
  expect(await added()).toMatchObject([{ kind: 'income', nativeAmount: 100, merchant: 'Income' }]);
});

describe('transfers', () => {
  test('in one currency there is one amount', async () => {
    const { server, added } = await start('transfer');
    expect(missing(() => input(t.fields.received))).toBe(true);
    await dom.type(input(t.fields.sent), '50');
    await save();
    expect(server.writes).toEqual(['createTransfer']);
    expect((await added()).map((x) => [x.account, x.nativeAmount])).toEqual([['chk', -50], ['sav', 50]]);
  });

  test('between ledgers what arrives follows the rate until it is typed', async () => {
    const { server, added } = await start('transfer');
    await dom.type(input(t.fields.sent), '100');
    await choose(t.fields.to, 'DBS');
    const expected = Number(input(t.fields.received).value);
    expect(expected).toBeGreaterThan(100); // dollars to Singapore dollars
    await dom.type(input(t.fields.sent), '200');
    expect(Number(input(t.fields.received).value)).toBeCloseTo(expected * 2, 1);
    await dom.type(input(t.fields.received), '260');
    await save();
    expect(server.writes).toEqual(['createInterledgerTransfer']);
    expect((await added()).map((x) => [x.ledgerId, x.nativeAmount]).sort()).toEqual([['family', 260], ['personal', -200]]);
    expect(await server.audit()).toEqual([]);
  });

  test('without a rate it asks what arrived', async () => {
    const { server } = await start('transfer', (s) =>
      s.elsewhere('createAccount', { id: 'won', ledgerId: 'personal', name: 'Won', type: 'cash', currency: 'KRW', openingBalance: 0 }));
    await dom.type(input(t.fields.sent), '100');
    await choose(t.fields.from, 'Chase');
    await choose(t.fields.to, 'Won');
    expect(input(t.fields.received).value).toBe('');
    await save();
    expect(sheet().textContent).toContain('Enter the amount received in KRW');
    expect(server.writes).toEqual([]);
  });

  test('to the same account is refused in the form', async () => {
    const { server } = await start('transfer');
    await dom.type(input(t.fields.sent), '100');
    await choose(t.fields.to, 'Chase');
    await save();
    expect(sheet().textContent).toContain(t.errors.sameAccount);
    expect(server.writes).toEqual([]);
  });
});

describe('a save that fails never books twice', () => {
  for (const [type, label, action] of [['expense', t.fields.amount, 'addTransaction'], ['transfer', t.fields.sent, 'createTransfer']] as const) {
    test(`${type}: refused, then the answer lost, then nothing left to do`, async () => {
      quiet();
      const { server, added } = await start(type);
      await dom.type(input(label), '50');
      server.breaks(() => 'refused');
      await save();
      expect(alerts()).toBe('Not saved. Refused by the test');
      expect(input(label).value).toBe('50');
      server.breaks(() => 'lost');
      await save();
      expect(sheets()).toHaveLength(0);
      expect(server.writes).toEqual([action, action]);
      expect(new Set((await added()).map((x) => x.entryId)).size).toBe(1);
    });
  }

  for (const [type, label] of [['expense', t.fields.amount], ['transfer', t.fields.sent]] as const) {
    test(`${type}: without any answer it says it may be saved, holds on to what was sent, and \u2713 finds out`, async () => {
      quiet();
      const { server, added } = await start(type);
      await dom.type(input(label), '50');
      server.breaks(() => 'lost');
      server.offline(true); // reading the state again fails too
      await save();
      expect(alerts()).toBe(t.noAnswer);
      expect(alerts()).not.toContain('Not saved');
      // Nothing in it can be changed now: the books may have the old values.
      expect(input(label).closest('[inert]')).toBeTruthy();
      expect(input(t.fields.note).closest('[inert]')).toBeTruthy();
      expect((button(t.types.income, sheet()) as HTMLButtonElement).disabled).toBe(true);
      await close();
      expect(document.body.textContent).toContain(en.form.unsaved.unsure);
      await dom.click(button(en.form.unsaved.keep));
      server.offline(false);
      server.breaks(null);
      await save();
      expect(sheets()).toHaveLength(0);
      expect(new Set((await added()).map((x) => x.entryId)).size).toBe(1);
      const [first, second] = dom.calls.filter((c) => c.action === server.writes[0]);
      expect(second).toEqual(first);
    });
  }

  test('the retry sends what the first try sent, also when the rate it was worked out from has changed', async () => {
    quiet();
    const { server, added } = await start('transfer', (s) =>
      s.elsewhere('createAccount', { id: 'eur', ledgerId: 'personal', name: 'Euro Wallet', type: 'cash', currency: 'EUR', openingBalance: 0 }));
    await choose(t.fields.from, 'Chase');
    await choose(t.fields.to, 'Euro Wallet');
    await dom.type(input(t.fields.sent), '100');
    const first = input(t.fields.received).value;
    server.breaks(() => 'lost');
    server.offline(true);
    await save();
    expect(alerts()).toBe(t.noAnswer);
    server.breaks(null);
    server.offline(false);
    await server.elsewhere('setExchangeRate', { date: localToday(), currency: 'EUR', rate: 2 });
    await React.act(async () => { useFinanceStore.setState({ exchangeRates: (await server.state()).exchangeRates } as never); });
    await dom.flush();
    await save();
    expect(sheets()).toHaveLength(0);
    expect((await added()).map((x) => x.nativeAmount).sort()).toEqual([-100, Number(first)]);
  });

  test('an answer after all, and it was refused: the form can be changed again', async () => {
    quiet();
    const { server, added } = await start();
    await dom.type(input(t.fields.amount), '50');
    server.breaks(() => 'refused');
    // The request got lost on the way there, and nothing was booked.
    dom.serve(() => { throw new TypeError('Failed to fetch'); });
    await save();
    expect(alerts()).toBe(t.noAnswer);
    server.connect();
    await save();
    expect(alerts()).toBe('Not saved. Refused by the test');
    expect(input(t.fields.amount).closest('[inert]')).toBeNull();
    server.breaks(null);
    await dom.type(input(t.fields.amount), '60');
    await save();
    expect((await added()).map((x) => x.nativeAmount)).toEqual([-60]);
  });

  test('a receipt that fails is retried against the saved transaction', async () => {
    quiet();
    const { server, added } = await start();
    await dom.type(input(t.fields.amount), '50');
    await attach('a.jpg', 'b.jpg');
    server.breaks((w) => (w === 'upload:b.jpg' ? 'refused' : undefined));
    await save();
    expect(alerts()).toBe("Saved, but a receipt wasn't added: b.jpg. Press \u2713 to try again.");
    await close();
    expect(asked()).toBe(true);
    await dom.click(button(en.form.unsaved.keep));
    server.breaks(null);
    server.writes.length = 0;
    await dom.click(button(t.retryReceipts, sheet()));
    expect(server.writes).toEqual(['upload:b.jpg']);
    expect(await added()).toHaveLength(1);
    expect((await server.state()).attachments).toHaveLength(2);
  });
});

test('closing asks once something was typed, and not before', async () => {
  await start();
  await close();
  expect(sheets()).toHaveLength(0);
  await dom.click(document.querySelector('button')!);
  await dom.type(input(t.fields.note), 'x');
  await dom.back();
  expect(asked()).toBe(true);
  await dom.click(button(en.form.unsaved.discard));
  expect(sheets()).toHaveLength(0);
});

test('a recent purchase fills the form, and the same one again is warned about', async () => {
  const { server } = await start();
  const chip = [...sheet().querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Repeat Blue Bottle'))!;
  await dom.click(chip);
  expect(input(t.fields.amount).value).toBe('6.75');
  expect(field('Merchant').textContent).toContain('Blue Bottle Coffee');
  expect(field('Account').textContent).toContain('Amex Gold');
  await dom.type(input(t.fields.date), '2026-05-24T09:00');
  expect(alerts()).toContain('Possible duplicate');
  expect(server.writes).toEqual([]);
});

test('the category a merchant usually has is offered', async () => {
  await start();
  await choose('Merchant', 'Netflix');
  await dom.click(button('Use suggested category Subscriptions'));
  expect(field('Category').textContent).toContain('Subscriptions');
});

test('a receipt picked before the type became a transfer goes with it, also when it has to be sent again', async () => {
  quiet();
  const { server, added } = await start();
  await dom.type(input(t.fields.amount), '50');
  await attach('a.jpg', 'b.jpg');
  await dom.click(button(t.types.transfer, sheet()));
  server.breaks((w) => (w === 'upload:b.jpg' ? 'refused' : undefined));
  await save();
  expect(alerts()).toContain('b.jpg');
  server.breaks(null);
  await dom.click(button(t.retryReceipts, sheet()));
  expect(sheets()).toHaveLength(0);
  const { attachments } = await server.state();
  const legs = await added();
  expect(legs.map((x) => x.nativeAmount)).toEqual([-50, 50]);
  expect(attachments.map((a) => a.originalFilename)).toEqual(['a.jpg', 'b.jpg']);
  expect(attachments.every((a) => legs.some((x) => x.id === a.transactionId))).toBe(true);
});

test('while it is split the type is locked, as in the transaction view', async () => {
  await start();
  const types = () => (['expense', 'income', 'transfer'] as const).map((id) => (button(t.types[id], sheet()) as HTMLButtonElement).disabled);
  await dom.type(input(t.fields.amount), '50');
  await dom.click(button(en.txn.actions.split, sheet()));
  expect(types()).toEqual([true, true, true]);
  await dom.click(button(en.txn.split.remove, sheet()));
  expect(types()).toEqual([false, false, false]);
});
