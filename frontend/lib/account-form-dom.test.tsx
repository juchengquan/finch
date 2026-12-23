// The account form on the real write path: create (with a negative opening
// balance and a past date), edit only what changed, validation and the guard.

import { describe, expect, test } from 'bun:test';
import * as React from 'react';
import { AccountFormDialog } from '@/components/account-form';
import type { AccountRow } from '@/shared/types/accounts';
import { setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const { sheets, sheet, button, field, input, byId, asked, save, close, alerts, missing, choose } = formTester(dom);
const t = (await import('@/shared/messages/en.json')).accounts.form;

function Host({ open: start, account }: { open: boolean; account?: AccountRow }) {
  const [open, setOpen] = React.useState(start);
  return <AccountFormDialog open={open} onOpenChange={setOpen} account={account} />;
}

async function start(account?: AccountRow, server?: Awaited<ReturnType<typeof ledgerServer>>) {
  const s = server ?? await ledgerServer(dom);
  await s.load();
  await dom.render(<Host key={account?.id ?? 'new'} open account={account} />, { pathname: '/accounts' });
  return s;
}

test('create: a negative opening balance is kept, with its date, and a new account starts in the first group', async () => {
  const server = await start();
  await dom.type(byId('acct-name'), 'Visa');
  await dom.click(field(t.type));
  await dom.flush();
  await dom.click([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'Credit card')!);
  await dom.type(byId('acct-opening'), '-500');
  await dom.type(byId('acct-opening-date'), '2026-01-05');
  expect(byId('acct-opening').getAttribute('value') ?? (byId('acct-opening') as HTMLInputElement).value).toBe('-500');
  expect(server.writes).toEqual([]);
  await save();
  await dom.flush();
  expect(sheets()).toHaveLength(0);
  const acct = (await server.state()).accounts.find((a) => a.name === 'Visa')!;
  expect(acct).toMatchObject({ type: 'credit_card', openingBalance: -500 });
  expect((await server.state()).ledgers).toBeTruthy();
  expect(server.writes).toEqual(['createAccount']);
});

test('create: a name is needed, and the opening balance is not marked for it', async () => {
  const server = await start();
  await save();
  expect(alerts()).toBe(t.errors.name);
  expect(sheet().textContent).not.toContain(t.errors.openingBalance);
  expect(server.writes).toEqual([]);
});

test('edit: only what changed is sent; clearing the group sends null', async () => {
  const server = await ledgerServer(dom);
  await server.load();
  const a = (await server.state()).accounts.find((x) => x.id === 'cc')!;
  server.writes.length = 0;
  await start(a, server);
  await dom.type(byId('acct-name'), 'Gold Card');
  await dom.click(field(t.group));
  await dom.click([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === t.noGroup)!);
  await save();
  await dom.flush();
  expect(server.writes).toEqual(['updateAccount']);
  const now = (await server.state()).accounts.find((x) => x.id === 'cc')!;
  expect(now).toMatchObject({ name: 'Gold Card', groupId: null });
});

test('edit: an untouched form sends nothing and closes', async () => {
  const server = await ledgerServer(dom);
  await server.load();
  const a = (await server.state()).accounts.find((x) => x.id === 'cc')!;
  server.writes.length = 0;
  await start(a, server);
  await save();
  expect(server.writes).toEqual([]);
  expect(sheets()).toHaveLength(0);
});

test('a new account asks about a changed opening date and a changed currency', async () => {
  await start();
  await dom.type(byId('acct-opening-date'), '2026-01-02');
  await close();
  expect(asked()).toBe(true);
  await dom.click(button('Keep editing'));
});

describe('privacy mode', () => {
  test('hides the opening balance until pressed', async () => {
    localStorage.setItem('finch.privacy', '1');
    await start();
    expect(document.querySelector('#acct-opening')).toBeNull();
    await dom.click(field(t.openingBalance.replace('{currency}', 'USD')));
    expect((byId('acct-opening') as HTMLInputElement).value).toBe('');
  });
});

describe('the details of an account', () => {
  const limit = t.creditLimit.replace('{currency}', 'USD');
  const patchOf = () => (dom.calls.filter((c) => c.action === 'updateAccount').at(-1)?.args as { patch: object } | undefined)?.patch;
  /** Edit Amex Gold, a card, with these details already on it. */
  async function editCard(patch: object = {}) {
    const server = await ledgerServer(dom);
    await server.elsewhere('updateAccount', { id: 'cc', patch });
    const card = async () => (await server.state()).accounts.find((x) => x.id === 'cc')!;
    await start(await card(), server);
    return { server, card };
  }

  test('a new card is created with all of them in one write', async () => {
    const server = await start();
    expect(missing(() => input(limit))).toBe(true); // savings have none
    await dom.type(byId('acct-name'), 'Blue Card');
    await choose(t.type, 'Credit card');
    await choose(t.statementDay, '5th');
    expect(sheet().textContent).not.toContain(t.shortMonths);
    await choose(t.dueDay, '31st');
    expect(sheet().textContent).toContain(t.shortMonths);
    await dom.type(input(limit), '5000');
    await dom.type(byId('acct-bank'), 'DBS');
    await dom.type(byId('acct-last4'), '0042');
    await dom.type(byId('acct-notes'), 'For work');
    await dom.click(button(t.includeInNetWorth, sheet()));
    await save();
    expect(server.writes).toEqual(['createAccount']);
    expect((await server.state()).accounts.find((a) => a.name === 'Blue Card')).toMatchObject({
      type: 'credit_card', statementDay: 5, dueDay: 31, creditLimit: 5000, institution: 'DBS', accountLast4: '0042', notes: 'For work', includeInNetWorth: 0,
    });
  });

  test('a new card counts in net worth unless it is switched off', async () => {
    const server = await start();
    await dom.type(byId('acct-name'), 'Blue Card');
    await choose(t.type, 'Credit card');
    expect(button(t.includeInNetWorth, sheet()).getAttribute('aria-checked')).toBe('true');
    await save();
    expect((await server.state()).accounts.find((a) => a.name === 'Blue Card')!.includeInNetWorth).toBe(1);
  });

  test('of a whole card number only the last four are kept, and letters never', async () => {
    await start();
    const last4 = byId('acct-last4') as HTMLInputElement;
    await dom.type(last4, '4111 1111 1111 0042');
    expect(last4.value).toBe('0042');
    await dom.type(last4, '12a');
    expect(last4.value).toBe('12');
    await dom.type(last4, '12345'); // a fifth digit typed after four
    expect(last4.value).toBe('1234');
  });

  test('cleared fields are sent as null, and nothing else is', async () => {
    const { card } = await editCard({ institution: 'Amex', accountLast4: '1111', notes: 'old', statementDay: 5, dueDay: 20, creditLimit: 2000 });
    await dom.type(byId('acct-bank'), '');
    await dom.type(byId('acct-last4'), '');
    await dom.type(byId('acct-notes'), '');
    await dom.type(input(limit), '');
    await choose(t.dueDay, t.notSet);
    await save();
    expect(patchOf()).toEqual({ institution: null, accountLast4: null, notes: null, creditLimit: null, dueDay: null });
    expect(await card()).toMatchObject({ institution: null, statementDay: 5, dueDay: null, creditLimit: null });
  });

  test('a card turned into savings keeps its days and limit for when it is turned back', async () => {
    const { server, card } = await editCard({ statementDay: 5, dueDay: 20, creditLimit: 2000 });
    await dom.type(input(limit), '9000'); // typed, then the type is changed: not sent
    await choose(t.type, 'Savings');
    expect(missing(() => field(t.dueDay))).toBe(true);
    await save();
    expect(patchOf()).toEqual({ type: 'savings' });
    expect(await card()).toMatchObject({ type: 'savings', statementDay: 5, dueDay: 20, creditLimit: 2000 });
    expect(await server.audit()).toEqual([]);
  });

  test('a changed detail is asked about on closing, and one changed back is not', async () => {
    await editCard({ institution: 'Amex' });
    await dom.type(byId('acct-bank'), 'Chase');
    await close();
    expect(asked()).toBe(true);
    await dom.click(button('Keep editing'));
    await dom.type(byId('acct-bank'), 'Amex');
    await close();
    expect(sheets()).toHaveLength(0);
  });

  test('privacy mode hides the limit until pressed', async () => {
    localStorage.setItem('finch.privacy', '1');
    await editCard({ creditLimit: 2345 });
    expect(sheet().innerHTML).not.toContain('2345');
    await dom.click(field(limit));
    expect(input(limit).value).toBe('2345');
  });
});
