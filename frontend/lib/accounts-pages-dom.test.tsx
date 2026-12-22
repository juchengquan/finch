// The Accounts list, the open account and the frame that holds them, drawn whole.
// What only a browser can show (which column is visible at a width, scrolling) is
// left to the browser check in the PR.

import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import * as React from 'react';
import en from '@/messages/en.json';
import { makeTx, pressMenuItem, setupDom } from './dom.fixtures';
import { reconcileAge } from '@/lib/reconcile';

const dom = setupDom();
beforeEach(() => setSystemTime(new Date('2026-12-22T12:00:00')));
afterEach(() => setSystemTime());

const act = React.act as (cb: () => void) => Promise<void>;

const account = (id: string, name: string, over: object = {}) => ({
  id, ledgerId: 'personal', name, currency: 'USD', type: 'savings', color: null, groupId: null, groupName: null, balance: 100,
  openingBalance: 0, openingBalanceBase: 0, isActive: true, includeInNetWorth: 1, sortOrder: 0,
  lastReconciledAt: null, lastReconciledBalance: null, archivedAt: null, ...over,
});
const group = (id: string, name: string, ledgerId = 'personal') => ({ id, ledgerId, name, sortOrder: 0 });
const ledger = (id: string, name: string, base = 'USD') => ({ id, name, base, isDefault: id === 'personal' ? 1 : 0, color: null, tagline: null, accounts: 1, txns: 0 });

const LEDGERS = { ledgers: [ledger('personal', 'Personal'), ledger('travel', 'Travel', 'EUR')] };

/** The section as Next draws it: the layout, with the page inside it. */
async function open(id?: string) {
  const { default: Layout } = await import('@/app/(main)/accounts/layout');
  const { default: Page } = id ? await import('@/app/(main)/accounts/[id]/page') : await import('@/app/(main)/accounts/page');
  const el = await dom.render(<Layout><Page /></Layout>, { pathname: id ? `/accounts/${id}` : '/accounts', params: id ? { id } : {} });
  return { el, list: el.querySelector('section')!, detail: el.querySelector('[data-slot="column-detail"]')! };
}
const links = (el: ParentNode) => [...el.querySelectorAll('a')].map((a) => a.getAttribute('href'));
const button = (el: ParentNode, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!;
const row = (el: ParentNode, id: string) => el.querySelector<HTMLElement>(`a[href="/accounts/${id}"]`)!;

test('Accounts: net worth, All Transactions, accounts without a group, then the groups', async () => {
  dom.setStore({
    accountGroups: [group('cards', 'Cards'), group('none', 'Nothing here')],
    accounts: [
      account('visa', 'Visa', { type: 'credit_card', balance: -30, groupId: 'cards' }),
      account('hidden', 'Hidden', { type: 'credit_card', balance: -500, groupId: 'cards', includeInNetWorth: 0 }),
      account('loose', 'Loose'),
      account('orphan', 'Orphan', { groupId: 'deleted-group', balance: 5 }),
    ],
  });
  const { list } = await open();
  const [card] = list.querySelectorAll('dl');
  expect([...card.querySelectorAll('div')].map((d) => d.textContent)).toEqual(['Net worth$75.00', 'Liabilities−$30.00']);
  expect(links(list)).toEqual(['/activity', '/accounts/loose', '/accounts/orphan', '/accounts/visa', '/accounts/hidden']);
  expect([...list.querySelectorAll('[data-slot="group-card"] h2 > button')].map((h) => h.textContent)).toEqual(['Cards−$530.00', 'Nothing here']);
  expect(list.textContent).not.toContain('Ungrouped');
});

test('Accounts: the reconciled mark is green, amber when it is overdue, and absent when it never happened', async () => {
  dom.setStore({
    accounts: [
      account('fresh', 'Fresh', { lastReconciledAt: '2026-12-20' }),
      account('old', 'Old', { lastReconciledAt: '2026-11-07' }),
      account('never', 'Never'),
    ],
  });
  const { list } = await open();
  expect(row(list, 'fresh').textContent).toBe('FreshReconciled$100.00');
  expect(row(list, 'old').textContent).toBe('OldReconcile overdue$100.00');
  expect(row(list, 'never').textContent).toBe('Never$100.00');
  expect(reconcileAge('2026-11-17', '2026-12-22')).toEqual({ days: 35, stale: false });
  expect(reconcileAge('2026-11-16', '2026-12-22')).toEqual({ days: 36, stale: true });
});

test('Accounts: a closed group stays closed, for its ledger only', async () => {
  const groups = [group('g', 'Shared name'), group('g2', 'Other'), group('t', 'Shared name', 'travel')];
  const store = {
    ...LEDGERS,
    accountGroups: groups,
    accounts: [account('a', 'A', { groupId: 'g' }), account('b', 'B', { groupId: 'g2' }), account('c', 'C', { groupId: 't', ledgerId: 'travel', currency: 'EUR' })],
  };
  dom.setStore(store);
  let { list } = await open();
  expect(row(list, 'a')).not.toBeNull();
  await dom.click(button(list, 'Shared name'));
  dom.setStore(store);
  ({ list } = await open());
  expect(button(list, 'Shared name').getAttribute('aria-expanded')).toBe('false');
  expect(row(list, 'a')).toBeNull();
  expect(row(list, 'b')).not.toBeNull();
  // On this device, under the ledger's id; never in the ledger.
  expect(window.localStorage.getItem('finch.accounts.closedGroups.personal')).toBe('["g"]');
  expect(dom.calls).toEqual([]);

  window.localStorage.setItem('finch.activeLedger', 'travel');
  dom.setStore(store);
  ({ list } = await open());
  expect(row(list, 'c')).not.toBeNull();
});

test('Accounts: archived accounts are shown on request, at every width, with a way back', async () => {
  dom.setStore({ accounts: [account('a', 'A'), account('old', 'Old one', { isActive: false, archivedAt: '2026-05-01 10:00:00' })] });
  const { list } = await open();
  expect(list.textContent).not.toContain('Old one');
  // One filter in the phone's header, one over the list on a wide screen.
  const filters = [...list.querySelectorAll(`[aria-label="${en.accounts.filter.aria}"]`)];
  expect(filters.map((f) => f.closest('.md\\:hidden, .max-md\\:hidden')?.className.includes('max-md:hidden'))).toEqual([false, true]);
  await dom.click(filters[1]);
  await dom.click(document.querySelector('[role="menuitemcheckbox"]')!);
  expect(list.textContent).toContain('Old oneArchived 2026-05-01');
  await dom.click(button(list, en.accounts.unarchive.button));
  expect(dom.calls).toEqual([{ action: 'unarchiveAccount', args: { id: 'old' } }] as never);
});

test('Accounts: a ledger without groups can still get an account', async () => {
  dom.setStore({ accounts: [] });
  const { list } = await open();
  await dom.click(button(list, en.accounts.newButton));
  await dom.click([...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent === en.accounts.menu.newAccount)!);
  const name = document.querySelector<HTMLInputElement>('#new-name')!;
  await act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(name, 'First');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await dom.click(button(document.querySelector('[data-slot="dialog-content"]')!, en.common.create));
  expect(dom.calls.at(-1)).toMatchObject({ action: 'createAccount', args: { name: 'First', groupId: null } });
});

test('An open account is marked in the list, and both are on the page', async () => {
  dom.setStore({ transactions: [makeTx()] });
  const { list, detail } = await open('chk');
  expect([...list.querySelectorAll('[aria-current="page"]')].map((a) => a.getAttribute('href'))).toEqual(['/accounts/chk']);
  expect(detail.querySelector('h1')!.textContent).toBe('Checking');
  // On a narrow window the open account covers the list; with none open, the list shows.
  expect([list, detail].map((c) => c.classList.contains('hidden'))).toEqual([true, false]);
  const closed = await open();
  expect([closed.list, closed.detail].map((c) => c.classList.contains('hidden'))).toEqual([false, true]);
  expect(closed.detail.textContent).toBe(en.accounts.selectAccount);
});

test('ColumnFrame: the list is the same list while items open, switch and close, and gets the focus back', async () => {
  const { ColumnFrame } = await import('@/components/column-frame');
  let go: (id: string | null) => void = () => {};
  let mounts = 0;
  function List({ openId }: { openId: string | null }) {
    React.useEffect(() => { mounts++; }, []);
    return ['a', 'b'].map((id) => <a key={id} href={`#${id}`} aria-current={openId === id ? 'page' : undefined}>{id}</a>);
  }
  function Section() {
    const [openId, setOpenId] = React.useState<string | null>(null);
    go = setOpenId;
    return (
      <ColumnFrame listLabel="Things" list={<List openId={openId} />} openId={openId}>
        {openId && <><h1 data-slot="detail-title" tabIndex={-1}>{openId}</h1><button type="button">close</button></>}
      </ColumnFrame>
    );
  }
  dom.setStore();
  const el = await dom.render(<Section />);
  const [a, b] = el.querySelectorAll('a');
  const detail = el.querySelector('[data-slot="column-detail"]')!;

  a.focus();
  await act(() => go('a'));
  detail.scrollTop = 300;
  await act(() => go('b'));
  expect(detail.scrollTop).toBe(0);
  el.querySelector('button')!.focus();
  await act(() => go(null));
  expect(document.activeElement).toBe(b);
  expect(mounts).toBe(1);
  expect(el.querySelectorAll('a')[1]).toBe(b);
});

test('Account page: every action is in the ⋯ menu, and none of them is on the page', async () => {
  dom.setStore({ transactions: [makeTx()] });
  const { detail } = await open('chk');
  const t = en.accounts.detail;
  const actions = [t.edit, t.reconcile, t.adjustBalance, t.openingBalance, t.archive];
  const onPage = [...detail.querySelectorAll('button')].map((b) => b.textContent);
  for (const action of actions) expect(onPage).not.toContain(action);
  await dom.click(detail.querySelector('[aria-label="Actions for Checking"]')!);
  expect([...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent)).toEqual(actions);

  for (const [action, title] of [[t.edit, t.editDialog.title], [t.adjustBalance, 'Adjust Checking'], [t.openingBalance, 'Opening balance for Checking'], [t.archive, 'Archive Checking?']]) {
    dom.setStore({ transactions: [makeTx()] });
    await pressMenuItem(dom, (await open('chk')).detail, 'Actions for Checking', action);
    expect(document.querySelector('[data-slot="dialog-title"]')!.textContent).toBe(title);
  }
  // Archiving leaves the page, which is not one to come Back to.
  await dom.click(button(document.querySelector('[data-slot="dialog-content"]')!, t.archiveDialog.confirm));
  expect(dom.calls).toEqual([{ action: 'archiveAccount', args: { id: 'chk' } }] as never);
  expect(dom.visits).toEqual(['/accounts']);
});

test('Account page: months carry the ledger’s figures over rows in the account’s currency', async () => {
  const on = (id: string, date: string, over: object) => makeTx({ id, date, account: 'eur', currency: 'EUR', ...over });
  dom.setStore({
    accounts: [account('eur', 'Euro', { currency: 'EUR', balance: 960 })],
    transactions: [
      on('shop', '2026-12-20', { amount: -43.2, nativeAmount: -40, accountAmount: -40 }),
      on('wait', '2026-12-21', { amount: -10.8, nativeAmount: -10, accountAmount: -10, pending: true }),
      on('pay', '2026-11-05', { amount: 1080, nativeAmount: 1000, accountAmount: 1000, kind: 'income' }),
    ],
  });
  const { detail } = await open('eur');
  const months = [...detail.querySelectorAll('h2')].map((h) => h.parentElement!.textContent).filter((x) => x!.includes('2026'));
  expect(months).toEqual([
    'December 2026Money in $0.00Money out −$43.20',
    'November 2026Money in +$1,080.00Money out $0.00',
  ]);
  expect(detail.querySelector('header')!.textContent).toContain('€960,00');
  expect([...detail.querySelectorAll('[data-slot="row-amount"]')].map((a) => a.textContent)).toEqual(['−€10,00', '−€40,00', '€1.000,00']);
});

test('Account page: the 30-day card opens the longer ones, and stays away when nothing is planned', async () => {
  const rent = {
    id: 's1', ledgerId: 'personal', name: 'Rent', type: 'expense', amount: 150, frequency: 'monthly', dayOfMonth: 5,
    accountId: 'chk', account: 'Checking', category: 'food', autoPost: 0, nextRun: '', lastRun: '', startDate: '2027-01-05',
  };
  dom.setStore({ scheduled: [rent], transactions: [makeTx()] });
  let { detail } = await open('chk');
  expect(detail.textContent).toContain('In 30 days−$50.00');
  expect(detail.textContent).toContain('Drops below zero on Jan 5, 2027');
  await dom.click(button(detail, en.accountForecast.more));
  const dialog = document.querySelector('[data-slot="dialog-content"]')!;
  await dom.click(button(dialog, '90d'));
  expect(dialog.textContent).toContain('In 90 days−$350.00');

  // Nothing for 30 days, something later: the way to it stays.
  dom.setStore({ scheduled: [{ ...rent, startDate: '2027-02-20', dayOfMonth: 20 }] });
  ({ detail } = await open('chk'));
  expect(detail.textContent).toContain('No scheduled events in the next 30 days.');
  expect(button(detail, en.accountForecast.more)).toBeDefined();

  dom.setStore();
  ({ detail } = await open('chk'));
  expect(detail.textContent).not.toContain('Next 30 days');
});

test('Account page: a card in debt is not warned about, as on iOS', async () => {
  dom.setStore({
    accounts: [account('visa', 'Visa', { type: 'credit_card', balance: -30 })],
    scheduled: [{
      id: 's1', ledgerId: 'personal', name: 'Phone', type: 'expense', amount: 20, frequency: 'monthly', dayOfMonth: 5,
      accountId: 'visa', account: 'Visa', category: 'food', autoPost: 0, nextRun: '', lastRun: '', startDate: '2027-01-05',
    }],
  });
  const { detail } = await open('visa');
  expect(detail.textContent).toContain('In 30 days−$50.00');
  expect(detail.textContent).not.toContain('below zero');
});

test('A link to an account that is gone says so; one to an archived account opens it', async () => {
  dom.setStore({ accounts: [account('old', 'Old one', { isActive: false, archivedAt: '2026-05-01 10:00:00' })], transactions: [makeTx({ account: 'old' })] });
  const gone = await open('nope');
  expect(gone.detail.textContent).toContain(en.accounts.detail.notFoundHeader);
  expect(links(gone.detail)).toContain('/accounts');

  const { detail } = await open('old');
  expect(detail.textContent).toContain('Archived 2026-05-01');
  expect(detail.textContent).toContain('December 2026');
  await dom.click(detail.querySelector('[aria-label="Actions for Old one"]')!);
  const items = [...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent);
  expect(items).toContain(en.accounts.unarchive.button);
  expect(items).not.toContain(en.accounts.detail.archive);
});

test('An account brings its ledger with it, and switching ledgers closes it', async () => {
  dom.setStore({ ...LEDGERS, accounts: [account('home', 'Home'), account('trip', 'Trip', { ledgerId: 'travel', currency: 'EUR' })] });
  const { list, detail } = await open('trip');
  expect(window.localStorage.getItem('finch.activeLedger')).toBe('travel');
  expect(detail.querySelector('h1')!.textContent).toBe('Trip');
  expect(links(list)).toEqual(['/activity', '/accounts/trip']);
  expect(dom.visits).toEqual([]);

  await act(() => {
    window.localStorage.setItem('finch.activeLedger', 'personal');
    window.dispatchEvent(new StorageEvent('storage', { key: 'finch.activeLedger' }));
  });
  expect(dom.visits).toEqual(['/accounts']);
  expect(window.localStorage.getItem('finch.activeLedger')).toBe('personal');
});
