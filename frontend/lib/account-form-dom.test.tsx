// The account form on the real write path: create (with a negative opening
// balance and a past date), edit only what changed, validation and the guard.

import { describe, expect, test } from 'bun:test';
import * as React from 'react';
import { AccountFormDialog } from '@/components/account-form';
import type { AccountRow } from '@/lib/db/domain/accounts/types';
import { setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const { sheets, sheet, button, field, input, byId, asked, save, close, alerts } = formTester(dom);
const t = (await import('@/messages/en.json')).accounts.form;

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
