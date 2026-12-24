// Adding a transaction, on the real write path.

import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import * as React from 'react';
import en from '@/shared/messages/en.json';
import { useAddExpense, useAddFromHere } from '@/components/add-expense-dialog';
import type { AddStart } from '@/lib/add-start';
import { localToday } from '@/shared/local-today';
import { useFinanceStore } from '@/lib/store';
import { ForeignAnswer } from './answer.fixtures';
import { setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const { missing, sheets, sheet, button, field, input, asked, save, close, alerts, pick, choose, attach } = formTester(dom);
const t = en.add;

function Opener({ with: what }: { with: AddStart }) {
  const { openAddExpense } = useAddExpense();
  return <button type="button" onClick={() => openAddExpense(what)}>open</button>;
}

async function start(what: AddStart | AddStart['type'] = {}, prepare?: (server: Awaited<ReturnType<typeof ledgerServer>>) => Promise<unknown>) {
  const server = await ledgerServer(dom);
  await prepare?.(server);
  await server.load();
  const page = await dom.render(<Opener with={typeof what === 'string' ? { type: what } : what} />);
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

test('income is positive, and starts in no category', async () => {
  const { added } = await start('income', (s) => s.elsewhere('createCategory', { name: 'Salary', ledgerId: 'personal', type: 'income' }));
  expect(field('Category').textContent).toBe('CategoryUncategorized');
  await dom.type(input(t.fields.amount), '100');
  await save();
  expect(await added()).toMatchObject([{ kind: 'income', nativeAmount: 100, merchant: 'Income', category: null }]);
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

  test('an answer that isn’t finch’s, such as a proxy’s 502, says no more than none: it may be saved; a fault of finch’s says what', async () => {
    quiet();
    const { server } = await start();
    await dom.type(input(t.fields.amount), '50');
    for (const status of [502, 504, 404, 200]) {
      dom.serve(() => new ForeignAnswer('Bad Gateway', { status }));
      await save();
      expect([status, alerts()]).toEqual([status, t.noAnswer]);
    }
    dom.serve((path) => (path === 'mutate' ? new Response('{"error":{"message":"disk is full"}}', { status: 500 }) : undefined));
    await save();
    expect(alerts()).toContain('disk is full');
    server.connect();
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

describe('the category', () => {
  test('is none until one is picked, and can go back to none', async () => {
    const { server, added } = await start();
    expect(field('Category').textContent).toBe('CategoryUncategorized');
    await choose('Category', 'Entertainment');
    expect(field('Category').textContent).toBe('CategoryEntertainment');
    await choose('Category', en.common.uncategorized);
    expect(field('Category').textContent).toBe('CategoryUncategorized');
    await dom.type(input(t.fields.amount), '4');
    await save();
    expect(await added()).toMatchObject([{ category: null, nativeAmount: -4 }]);
    expect(await server.audit()).toEqual([]);
  });

  test('one that was picked and taken back is nothing to lose', async () => {
    await start();
    await choose('Category', 'Entertainment');
    await choose('Category', en.common.uncategorized);
    await close();
    expect(asked()).toBe(false);
    expect(sheets()).toHaveLength(0);
  });

  test('a recent purchase without one takes the picked one away', async () => {
    await start({}, (s) => s.elsewhere('addTransaction', {
      ledgerId: 'personal', accountId: 'chk', merchant: 'Kiosk', categoryId: null, amount: -3, currency: 'USD', date: localToday(), time: '00:01',
    }));
    await choose('Category', 'Entertainment');
    await dom.click([...sheet().querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Repeat Kiosk'))!);
    expect(field('Category').textContent).toBe('CategoryUncategorized');
  });
});

describe('the status goes by the day', () => {
  beforeEach(() => setSystemTime(new Date('2026-12-22T12:00:00')));
  afterEach(() => setSystemTime());
  const status = () => sheet().querySelector(`[role="group"][aria-label="${en.txn.fields.status}"] [aria-pressed="true"]`)!.textContent;

  for (const [when, expected] of [['2026-12-21T09:00', 'Posted'], ['2026-12-22T21:00', 'Posted'], ['2026-12-23T00:00', 'Pending']] as const) {
    test(`${when}: ${expected}`, async () => {
      const { server, added } = await start();
      const balance = async () => (await server.state()).accounts.find((a) => a.id === 'chk')!.balance;
      const before = await balance();
      await dom.type(input(t.fields.amount), '10');
      await dom.type(input(t.fields.date), when);
      expect(status()).toBe(expected);
      await save();
      expect(Boolean((await added())[0].pending)).toBe(expected === 'Pending');
      expect(await balance()).toBeCloseTo(before - (expected === 'Pending' ? 0 : 10), 2);
    });
  }

  test('one picked by hand stays, whatever the date does then', async () => {
    await start();
    await dom.click(button(en.txn.status.pending, sheet()));
    await dom.type(input(t.fields.date), '2026-12-01T09:00');
    expect(status()).toBe('Pending');
    await dom.click(button(en.txn.status.confirmed, sheet()));
    await dom.type(input(t.fields.date), '2027-02-01T09:00');
    expect(status()).toBe('Posted');
  });

  test('a transfer waits as well, and moves nothing until it is confirmed', async () => {
    const { server, added } = await start('transfer');
    const balances = async () => (await server.state()).accounts.filter((a) => ['chk', 'sav'].includes(a.id)).map((a) => a.balance);
    const before = await balances();
    await dom.type(input(t.fields.sent), '50');
    await dom.type(input(t.fields.date), '2026-12-30T09:00');
    await save();
    expect((await added()).map((x) => Boolean(x.pending))).toEqual([true, true]);
    expect(await balances()).toEqual(before);
  });
});

describe('+ starts on the account whose page is open', () => {
  function Plus() {
    return <button type="button" onClick={useAddFromHere()}>+</button>;
  }
  const from = async (pathname: string, prepare?: (server: Awaited<ReturnType<typeof ledgerServer>>) => Promise<unknown>) => {
    const server = await ledgerServer(dom);
    await prepare?.(server);
    await server.load();
    const page = await dom.render(<Plus />, { pathname });
    await dom.click(page.querySelector('button')!);
  };

  test('and of a transfer it is where the money comes from', async () => {
    await from('/accounts/cc');
    expect(field('Account').textContent).toContain('Amex Gold');
    await dom.click(button(t.types.transfer, sheet()));
    expect(field(t.fields.from).textContent).toContain('Amex Gold');
    expect(field(t.fields.to).textContent).toContain('Chase Checking');
    await dom.click(button(t.types.expense, sheet()));
    await close();
    expect(asked()).toBe(false);
  });

  test('but not on one that is archived or another ledger\u2019s, nor from another page', async () => {
    for (const [pathname, prepare] of [
      ['/accounts/cc', (s: Awaited<ReturnType<typeof ledgerServer>>) => s.elsewhere('archiveAccount', { id: 'cc' })],
      ['/accounts/f-dbs', undefined],
      ['/budgets/cc', undefined],
    ] as const) {
      await from(pathname, prepare);
      expect([pathname, field('Account').textContent]).toEqual([pathname, 'AccountChase Checking']);
    }
  });
});

describe('an amount in another currency', () => {
  const currency = () => sheet().querySelector<HTMLElement>(`button[aria-label^="${t.fields.currency}: "]`)!;
  const pickCurrency = async (query: string) => { await dom.click(currency()); await pick(query); };

  test('is charged at the rate of the day, which the form says first', async () => {
    const { server, added } = await start();
    expect(currency().textContent).toBe('USD');
    await dom.type(input(t.fields.amount), '100');
    await pickCurrency('Singapore');
    expect(input(t.fields.amount).value).toBe('100');
    const [, said] = /Chase Checking is charged \$([\d.]+), at the rate for/.exec(sheet().textContent!)!;
    await save();
    const [tx] = await added();
    expect(tx).toMatchObject({ currency: 'SGD', nativeAmount: -100, account: 'chk' });
    expect(tx.accountAmount ?? tx.amount).toBe(-Number(said));
    expect(Number(said)).toBeLessThan(100);
    expect(await server.audit()).toEqual([]);
  });

  test('without a rate it is refused, and the missing currency is named', async () => {
    const { server } = await start();
    await dom.type(input(t.fields.amount), '12');
    await pickCurrency('KWD');
    expect(sheet().textContent).toContain('There is no exchange rate for KWD, so this can\'t be saved.');
    expect(sheet().querySelector('[role="alert"]')).toBeNull();
    await save();
    expect(alerts()).toContain('There is no exchange rate for KWD');
    expect(server.writes).toEqual([]);
    // In the account's own currency it can be.
    await pickCurrency('USD');
    expect(alerts()).toBe('');
    await save();
    expect(server.writes).toEqual(['addTransaction']);
  });

  test('is the account\u2019s until one is picked, and then stays', async () => {
    await start({}, (s) => s.elsewhere('createAccount', { id: 'won', ledgerId: 'personal', name: 'Won', type: 'cash', currency: 'KRW', openingBalance: 0 }));
    await choose('Account', 'Won');
    expect(currency().textContent).toBe('KRW');
    await pickCurrency('EUR');
    await choose('Account', 'Chase');
    expect(currency().textContent).toBe('EUR');
  });

  test('so little that the account would be charged nothing is refused', async () => {
    const { server } = await start({}, (s) => s.elsewhere('setExchangeRate', { date: '2026-01-01', currency: 'KRW', rate: 0.0007 }));
    await dom.type(input(t.fields.amount), '1');
    await pickCurrency('KRW');
    await save();
    expect(alerts()).toContain('Too small: it comes to zero in USD.');
    expect(server.writes).toEqual([]);
  });
});

describe('a split while adding', () => {
  const part = (n: number) => sheet().querySelector<HTMLElement>(`[aria-label^="Category of part ${n}:"]`)!;

  test('has to add up; then it is booked in one write', async () => {
    const { server, added } = await start();
    expect((button(en.txn.actions.split, sheet()) as HTMLButtonElement).disabled).toBe(true); // nothing to split yet
    await dom.type(input(t.fields.amount), '30');
    await choose('Category', 'Entertainment');
    await dom.click(button(en.txn.actions.split, sheet()));
    expect(part(1).getAttribute('aria-label')).toContain('Entertainment');
    await dom.click(part(2));
    await pick('Health');
    await dom.type(input('Amount of part 1'), '20');
    await dom.type(input('Amount of part 2'), '5');
    await save();
    expect(alerts()).toContain(en.txn.errors.splits);
    expect(server.writes).toEqual([]);
    await dom.click(button(en.txn.split.fillLast, sheet()));
    expect(input('Amount of part 2').value).toBe('10.00');
    await save();
    expect(server.writes).toEqual(['addTransaction']);
    const [tx, ...rest] = await added();
    expect(rest).toEqual([]);
    expect(tx.splits!.map((s) => [s.categoryId, s.amount])).toEqual([['enter', -20], ['health', -10]]);
    expect(tx.nativeAmount).toBe(-30);
    expect(await server.audit()).toEqual([]);
  });

  test('in another currency, and taken off again it goes where most of it went', async () => {
    const { server, added } = await start();
    await dom.type(input(t.fields.amount), '30');
    await dom.click(sheet().querySelector(`button[aria-label^="${t.fields.currency}: "]`)!);
    await pick('SGD');
    await dom.click(button(en.txn.actions.split, sheet()));
    await dom.click(part(1));
    await pick('Health');
    await dom.click(part(2));
    await pick('Entertainment');
    await dom.type(input('Amount of part 1'), '20');
    await dom.type(input('Amount of part 2'), '10');
    await dom.click(button(en.txn.split.remove, sheet()));
    expect(field('Category').textContent).toBe('CategoryHealth');
    await dom.click(button(en.txn.actions.split, sheet()));
    await dom.click(part(2));
    await pick('Entertainment');
    await dom.type(input('Amount of part 1'), '12.5');
    await dom.click(button(en.txn.split.fillLast, sheet()));
    await save();
    const [tx] = await added();
    expect(tx).toMatchObject({ currency: 'SGD', nativeAmount: -30 });
    expect(tx.splits!.map((s) => [s.categoryId, s.amount])).toEqual([['health', -12.5], ['enter', -17.5]]);
    expect(await server.audit()).toEqual([]);
  });
});

describe('tags', () => {
  const closePicker = () => dom.key('Escape', document.querySelector('[role="combobox"]')!);

  test('existing ones and a new one are saved with it; a name that exists makes no second tag', async () => {
    const { server, added } = await start();
    await dom.type(input(t.fields.amount), '8');
    await dom.click(field('Tags'));
    await pick('Business');
    await dom.type(document.querySelector('[role="combobox"]')!, 'BUSINESS');
    expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(['Business']);
    await pick('Party');
    await closePicker();
    expect(field('Tags').textContent).toBe('TagsBusinessParty');
    expect((await server.state()).tags.some((x) => x.name === 'Party')).toBe(false);
    await save();
    const { tags } = await server.state();
    expect((await added())[0].tags!.map((id) => tags.find((x) => x.id === id)!.name).sort()).toEqual(['Business', 'Party']);
    expect(tags.filter((x) => x.name === 'Party')).toHaveLength(1);
  });

  test('a picked one is a change that closing asks about, and a transfer has none', async () => {
    await start();
    await dom.click(field('Tags'));
    await pick('Tax');
    await closePicker();
    await close();
    expect(asked()).toBe(true);
    await dom.click(button(en.form.unsaved.keep));
    await dom.click(button(t.types.transfer, sheet()));
    expect(missing(() => field('Tags'))).toBe(true);
  });
});

test('a form that was filled in from somewhere closes without a question, until it is changed', async () => {
  const filled: AddStart = {
    type: 'expense', accountId: 'cc', amount: '30.00', currency: 'EUR', categoryId: 'health', merchant: 'Lyft', tagIds: ['tag-tax'], note: 'hi',
    splits: [{ key: 'a', categoryId: 'health', amount: '10.00' }, { key: 'b', categoryId: 'enter', amount: '20.00' }],
  };
  await start(filled);
  await close();
  expect(asked()).toBe(false);
  expect(sheets()).toHaveLength(0);
  await dom.click(document.querySelector('button')!);
  await dom.click(button(en.txn.split.remove, sheet()));
  await close();
  expect(asked()).toBe(true);
});
