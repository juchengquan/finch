// The Accounts list, the open account and the frame that holds them, drawn whole.
// What only a browser can show (which column is visible at a width, scrolling) is
// left to the browser check in the PR.

import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import * as React from 'react';
import en from '@/shared/messages/en.json';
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
  // 30 days, as on iOS.
  expect(reconcileAge('2026-11-22', '2026-12-22')).toEqual({ days: 30, stale: false });
  expect(reconcileAge('2026-11-21', '2026-12-22')).toEqual({ days: 31, stale: true });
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
  const name = document.querySelector<HTMLInputElement>('#acct-name')!;
  await act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(name, 'First');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await dom.click(document.querySelector('[data-slot="form-sheet"] [data-slot="form-bar"] > button:last-of-type')!);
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
  // By identity, as a boolean: a failed toBe prints the whole element, fibers and all.
  expect(document.activeElement === b).toBe(true);
  expect(mounts).toBe(1);
  expect(el.querySelectorAll('a')[1] === b).toBe(true);
});

test('ColumnFrame: of several rows for one item, the focus goes back to the one pressed, or the first one shown', async () => {
  const { ColumnFrame } = await import('@/components/column-frame');
  let go: (id: string | null) => void = () => {};
  function Section() {
    const [openId, setOpenId] = React.useState<string | null>(null);
    go = setOpenId;
    const rows = ['hidden', 'first', 'second'].map((key) => <a key={key} id={key} href="#a" aria-current={openId ? 'page' : undefined}>{key}</a>);
    return <ColumnFrame listLabel="Things" list={rows} openId={openId}>{openId}</ColumnFrame>;
  }
  const proto = window.HTMLElement.prototype;
  const rects = proto.getClientRects;
  proto.getClientRects = function (this: HTMLElement) { return (this.id === 'hidden' ? [] : [{}]) as never; };
  try {
    dom.setStore();
    const el = await dom.render(<Section />);
    const openAndClose = async () => {
      await act(() => go('a'));
      (document.activeElement as HTMLElement).blur();
      await act(() => go(null));
      return document.activeElement!.id;
    };
    el.querySelector('#second')!.addEventListener('click', (e) => e.preventDefault());
    await dom.click(el.querySelector('#second')!);
    expect(await openAndClose()).toBe('second');
    el.querySelector('#second')!.remove();
    expect(await openAndClose()).toBe('first');
  } finally {
    proto.getClientRects = rects;
  }
});

test('ColumnFrame: the open row is brought into view when it changes, arrives late, or the list appears', async () => {
  const { ColumnFrame } = await import('@/components/column-frame');
  let set: (next: { openId: string | null; rows: string[] }) => void = () => {};
  function Section() {
    const [{ openId, rows }, setState] = React.useState<{ openId: string | null; rows: string[] }>({ openId: 'a', rows: [] });
    set = setState;
    return (
      <ColumnFrame
        listLabel="Things"
        openId={openId}
        list={rows.map((id) => <a key={id} href={`#${id}`} aria-current={openId === id ? 'page' : undefined}>{id}</a>)}
      >
        {openId && <button type="button">close</button>}
      </ColumnFrame>
    );
  }
  // happy-dom has no layout, so say which elements CSS is showing, and when a size changes.
  let listShown = true;
  let resized: () => void = () => {};
  const seen: string[] = [];
  const proto = window.HTMLElement.prototype;
  const original = { scroll: proto.scrollIntoView, rects: proto.getClientRects, observer: globalThis.ResizeObserver };
  proto.scrollIntoView = function (this: HTMLElement) { seen.push(this.textContent!); } as never;
  proto.getClientRects = function (this: HTMLElement) { return (this.closest('section') && !listShown ? [] : [{}]) as never; };
  globalThis.ResizeObserver = class { constructor(cb: () => void) { resized = cb; } observe() {} unobserve() {} disconnect() {} } as never;
  const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
  const change = async (next: Parameters<typeof set>[0]) => { await act(() => set(next)); await wait(); };
  try {
    dom.setStore();
    const el = await dom.render(<Section />);
    const list = el.querySelector('section')!;
    expect(seen).toEqual([]);
    await change({ openId: 'a', rows: ['a', 'b'] }); // the ledger has loaded
    expect(seen).toEqual(['a']);
    await change({ openId: 'a', rows: ['a', 'b', 'c'] }); // nothing about the open item changed
    expect(seen).toEqual(['a']);
    await change({ openId: 'b', rows: ['a', 'b', 'c'] });
    expect(seen).toEqual(['a', 'b']);

    // Under the open item on a narrow window, then beside it on a wide one.
    listShown = false;
    resized();
    listShown = true;
    resized();
    expect(seen).toEqual(['a', 'b', 'b']);

    // Closed on a phone: the list appears, at the row that was open.
    listShown = false;
    resized();
    listShown = true;
    await change({ openId: null, rows: ['a', 'b', 'c'] });
    expect(seen).toEqual(['a', 'b', 'b', 'b']);

    // Closed beside the list, which was there all along: it stays where it is.
    await change({ openId: 'c', rows: ['a', 'b', 'c'] });
    await change({ openId: null, rows: ['a', 'b', 'c'] });
    expect(seen).toEqual(['a', 'b', 'b', 'b', 'c']);

    // Its group is closed, so it has no row: the list gets the focus, not another row.
    await change({ openId: 'a', rows: ['a', 'b'] });
    await change({ openId: 'c', rows: ['a', 'b'] });
    el.querySelector('button')!.focus();
    await change({ openId: null, rows: ['a', 'b'] });
    expect(document.activeElement === list).toBe(true);
  } finally {
    proto.scrollIntoView = original.scroll;
    proto.getClientRects = original.rects;
    globalThis.ResizeObserver = original.observer;
  }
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

  for (const [action, title] of [[t.edit, en.accounts.form.editTitle], [t.adjustBalance, 'Adjust Checking'], [t.openingBalance, 'Opening balance for Checking'], [t.archive, 'Archive Checking?']]) {
    dom.setStore({ transactions: [makeTx()] });
    await pressMenuItem(dom, (await open('chk')).detail, 'Actions for Checking', action);
    const shown = document.querySelector('[data-slot="dialog-title"], [data-slot="form-bar"] span');
    expect(shown!.textContent).toBe(title);
  }
  // Archiving leaves the page, which is not one to come Back to.
  await dom.click(button(document.querySelector('[data-slot="dialog-content"]')!, t.archiveDialog.confirm));
  expect(dom.calls).toEqual([{ action: 'archiveAccount', args: { id: 'chk' } }] as never);
  expect(dom.visits).toEqual(['/accounts']);
});

test('Account page: a month’s heading adds up the rows under it, in the account’s currency', async () => {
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
    'December 2026Money in €0,00Money out −€40,00',
    'November 2026Money in +€1.000,00Money out €0,00',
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

test('Account page: "To confirm" is what is due, and what is dated later is under "Upcoming"', async () => {
  dom.setStore({
    transactions: [
      makeTx({ id: 'today', merchant: 'Due today', date: '2026-12-22', pending: true, pendingKind: 'upcoming' }),
      makeTx({ id: 'later', merchant: 'Next month', date: '2027-01-15', pending: true, pendingKind: 'upcoming' }),
      makeTx({ id: 'done', merchant: 'Posted' }),
    ] as never,
  });
  const { detail } = await open('chk');
  const headings = [...detail.querySelectorAll('h2')].map((h) => h.textContent);
  expect(headings).toEqual(['To confirm · 1', 'Upcoming · 1', 'December 2026']);
  const rowsUnder = (heading: string) =>
    [...detail.querySelectorAll('h2')].find((h) => h.textContent === heading)!.closest('section')!.querySelectorAll('[data-slot="money-row"]');
  expect(rowsUnder('To confirm · 1')[0].textContent).toContain('Due today');
  expect(rowsUnder('Upcoming · 1')[0].textContent).toContain('Next month');
  // Either can be confirmed from here.
  await dom.click(detail.querySelector('[aria-label="Confirm Next month"]')!);
  expect(dom.calls.at(-1)).toMatchObject({ args: { id: 'later' } });
});

test('Account page: balances are worked out from the whole list, not the page of it on screen', async () => {
  dom.setStore({
    accounts: [account('chk', 'Checking', { balance: 1000 })],
    transactions: Array.from({ length: 60 }, (_, i) => makeTx({ id: `t${i}`, merchant: `Shop ${i}`, amount: -1, nativeAmount: -1 })),
  });
  const { detail } = await open('chk');
  const balances = () => [...detail.querySelectorAll('[data-slot="row-amount-note"]')].map((n) => n.textContent!.replace(en.transactionRow.balanceAfter, '').trim());
  const first = balances();
  expect([first.length, first[0], first[49]]).toEqual([50, '$1,000.00', '$1,049.00']);
  await dom.click(button(detail, 'Show more'));
  expect(balances().slice(0, 50)).toEqual(first);
  expect(balances()[59]).toBe('$1,059.00');
});

const RENT = {
  id: 's1', ledgerId: 'personal', name: 'Rent', type: 'expense', amount: 15, frequency: 'monthly', dayOfMonth: 5,
  accountId: 'chk', account: 'Checking', category: 'food', autoPost: 0, nextRun: '', lastRun: '', startDate: '2027-01-05',
};

test('Account page: holdings and the forecast are there, and step aside while reconciling', async () => {
  dom.setStore({ accounts: [account('chk', 'Checking', { type: 'investment' })], scheduled: [RENT], holdings: [], transactions: [makeTx()] });
  const { detail } = await open('chk');
  expect(detail.textContent).toContain('Next 30 days');
  expect(detail.textContent).toContain('Holdings · 0');
  await pressMenuItem(dom, detail, 'Actions for Checking', en.accounts.detail.reconcile);
  expect(detail.textContent).toContain(en.accounts.detail.reconcileCard.title);
  expect(detail.textContent).not.toContain('Next 30 days');
  expect(detail.textContent).not.toContain('Holdings');
});

/** Type into a field the way React hears it. */
async function type(field: Element, value: string) {
  await act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test('An open reconcile session is still there after another account, and ends only when finished or cancelled', async () => {
  const t = en.accounts.detail;
  const store = { transactions: [makeTx({ clearedAt: '2026-12-21' })], accounts: [account('chk', 'Checking', { balance: -58.2 }), account('sav', 'Savings')] };
  const field = (el: ParentNode, selector: string) => el.querySelector<HTMLInputElement>(selector)!;
  const merchant = `input[aria-label="${t.reconcileCard.merchant}"]`;
  const reopen = async (id: string) => { dom.setStore(store); return (await open(id)).detail; };

  let page = await reopen('chk');
  await pressMenuItem(dom, page, 'Actions for Checking', t.reconcile);
  await type(field(page, '#recon-balance'), '-70.5');
  await type(field(page, '#recon-date'), '2026-12-15');
  await dom.click(button(page, t.reconcileCard.addMissing));
  await type(field(page, merchant), 'Bank fee');

  page = await reopen('sav');
  expect(page.textContent).not.toContain(t.reconcileCard.title);
  const scrolled: Element[] = [];
  const original = window.HTMLElement.prototype.scrollIntoView;
  window.HTMLElement.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); } as never;
  try {
    page = await reopen('chk');
  } finally {
    window.HTMLElement.prototype.scrollIntoView = original;
  }
  expect([field(page, '#recon-balance').value, field(page, '#recon-date').value, field(page, merchant).value]).toEqual(['-70.5', '2026-12-15', 'Bank fee']);
  // It shows itself: the card is brought to the top of the page.
  expect(scrolled.some((el) => el.textContent!.startsWith(t.reconcileCard.title))).toBe(true);

  await dom.click(page.querySelector(`[aria-label="${t.reconcileCard.cancelAria}"]`)!);
  expect((await reopen('chk')).textContent).not.toContain(t.reconcileCard.title);

  page = await reopen('chk');
  await pressMenuItem(dom, page, 'Actions for Checking', t.reconcile);
  await dom.click(button(page, t.reconcileCard.doneButton));
  expect(dom.calls.at(-1)).toMatchObject({ action: 'reconcileAccount' });
  expect((await reopen('chk')).textContent).not.toContain(t.reconcileCard.title);
});

const REC = en.accounts.detail.reconcileCard;
const statement = (el: ParentNode) => el.querySelector<HTMLInputElement>('#recon-balance')!;
const inSession = (el: ParentNode) => el.textContent!.includes(REC.title);
/** The account page over these figures. −$30 of what is on it has been cleared. */
const reconciling = async (over: object = {}, transactions = [makeTx({ amount: -30, nativeAmount: -30, clearedAt: '2026-12-21' })]) => {
  dom.setStore({ accounts: [account('chk', 'Checking', { balance: 137.5, openingBalance: 137.5, ...over })], transactions });
  return (await open('chk')).detail;
};
const startReconcile = async (over: object = {}) => {
  const page = await reconciling(over);
  await pressMenuItem(dom, page, 'Actions for Checking', en.accounts.detail.reconcile);
  return page;
};

test('Reconcile: a balance and a date nobody typed follow the account, and are not kept', async () => {
  let page = await startReconcile();
  expect([statement(page).value, page.querySelector<HTMLInputElement>('#recon-date')!.value]).toEqual(['137.5', '2026-12-22']);
  setSystemTime(new Date('2026-12-23T12:00:00'));
  page = await reconciling({ balance: 107.5 });
  expect(inSession(page)).toBe(true);
  expect([statement(page).value, page.querySelector<HTMLInputElement>('#recon-date')!.value]).toEqual(['107.5', '2026-12-23']);
  // It matches what is cleared, so there is nothing to book.
  expect(button(page, 'Post adjustment')).toBeUndefined();
});

test('Reconcile: a typed balance is kept, the difference is today’s, and what is booked is what the button says', async () => {
  let page = await startReconcile();
  await type(statement(page), '120');
  expect(button(page, 'Post adjustment').textContent).toBe('Post adjustment for $12.50'); // 120 − (137.50 − 30)
  // Cleared while the user was elsewhere.
  page = await reconciling({ balance: 97.5 }, [
    makeTx({ amount: -30, nativeAmount: -30, clearedAt: '2026-12-21' }),
    makeTx({ id: 'late', amount: -10, nativeAmount: -10, clearedAt: '2026-12-22' }),
  ]);
  expect(statement(page).value).toBe('120');
  expect(button(page, 'Post adjustment').textContent).toBe('Post adjustment for $22.50');

  // The server has other figures: nothing is booked and the session is still open.
  dom.refuse('error.reconcile.adjustmentChanged');
  await dom.click(button(page, 'Post adjustment'));
  expect(dom.calls.at(-1)).toMatchObject({ action: 'reconcileAccount', args: { statementBalance: 120, postAdjustment: true, expectedAdjustment: 22.5 } });
  expect([inSession(page), statement(page).value]).toEqual([true, '120']);
  dom.refuse(null);
  await dom.click(button(page, 'Post adjustment'));
  expect(inSession(page)).toBe(false);
});

test('Reconcile: archiving the account ends the session once the server has done it, and a failed archive keeps it', async () => {
  const archive = async (page: ParentNode) => {
    await pressMenuItem(dom, page, 'Actions for Checking', en.accounts.detail.archive);
    await dom.click(button(document.querySelector('[data-slot="dialog-content"]')!, en.accounts.detail.archiveDialog.confirm));
    expect(dom.calls.at(-1)).toMatchObject({ action: 'archiveAccount' });
  };
  const page = await startReconcile();
  await type(statement(page), '120');
  dom.refuse('error.notFound.account');
  await archive(page);
  dom.refuse(null);
  const back = await reconciling();
  expect([inSession(back), statement(back)?.value]).toEqual([true, '120']);

  dom.answer({ accounts: [account('chk', 'Checking', { isActive: false })] });
  await archive(back);
  expect(inSession(await reconciling({ isActive: false }))).toBe(false);
  expect(inSession(await reconciling())).toBe(false);
});

test('Reconcile: after a refusal the balance the user was looking at stays, though nobody typed it', async () => {
  const { applyServerState } = await import('@/lib/store/hydrate');
  const press = async (openingBalance: number, name: string) => {
    const page = await startReconcile({ openingBalance });
    expect(statement(page).value).toBe('137.5');
    dom.refuse('error.reconcile.adjustmentChanged');
    await dom.click(button(page, name));
    dom.refuse(null);
    // The reload that follows: $7 more was spent, and cleared, somewhere else.
    await act(() => applyServerState({
      accounts: [account('chk', 'Checking', { balance: 130.5, openingBalance })],
      transactions: [
        makeTx({ amount: -30, nativeAmount: -30, clearedAt: '2026-12-21' }),
        makeTx({ id: 'late', amount: -7, nativeAmount: -7, clearedAt: '2026-12-22' }),
      ],
    }));
    expect(statement(page).value).toBe('137.5');
    expect(button(page, REC.doneButton).hasAttribute('disabled')).toBe(true);
    const shown = button(page, 'Post adjustment').textContent;
    await dom.click(page.querySelector(`[aria-label="${REC.cancelAria}"]`)!);
    return shown;
  };
  expect(await press(167.5, REC.doneButton)).toBe('Post adjustment for $7.00');
  expect(await press(137.5, 'Post adjustment')).toBe('Post adjustment for $37.00'); // it said $30.00
});

test('Reconcile: Done is refused when the cleared rows no longer add up to what is on screen, and the session stays', async () => {
  const { SYNC_FAILED_EVENT } = await import('@/lib/store/hydrate');
  const page = await startReconcile();
  await type(statement(page), '107.5'); // 137.50 less the $30 that is cleared
  dom.refuse('error.reconcile.adjustmentChanged');
  let told = '';
  const listen = (e: Event) => { told = (e as CustomEvent<{ error: { code: string } }>).detail.error.code; };
  window.addEventListener(SYNC_FAILED_EVENT, listen);
  await dom.click(button(page, REC.doneButton));
  window.removeEventListener(SYNC_FAILED_EVENT, listen);
  expect(dom.calls.at(-1)).toMatchObject({ action: 'reconcileAccount', args: { statementBalance: 107.5, postAdjustment: false, expectedAdjustment: 0 } });
  // What StoreHydration puts in the message, as for Post adjustment.
  expect(told).toBe('error.reconcile.adjustmentChanged');
  expect([inSession(page), statement(page).value]).toEqual([true, '107.5']);
  dom.refuse(null);
  await dom.click(button(page, REC.doneButton));
  expect(inSession(page)).toBe(false);
});

test('Reconcile: Cancel is off while Done is on its way, so it cannot seem to stop it', async () => {
  const { useFinanceStore } = await import('@/lib/store');
  const { reconcileAccount } = useFinanceStore.getState();
  let answer: (result: { ok: boolean }) => void = () => {};
  dom.setStore({ reconcileAccount: () => new Promise((resolve) => { answer = resolve; }) });
  try {
    const page = await startReconcile();
    await type(statement(page), '107.5');
    const cancel = () => page.querySelector<HTMLButtonElement>(`button[aria-label="${REC.cancelAria}"]`)!;
    expect(cancel().disabled).toBe(false);
    await dom.click(button(page, REC.doneButton));
    expect(cancel().disabled).toBe(true);
    await act(async () => answer({ ok: false }));
    expect([cancel().disabled, inSession(page)]).toEqual([false, true]);
  } finally {
    dom.setStore({ reconcileAccount });
  }
});

test('Reconcile: the session ends when the server says the account is gone or archived, not while accounts are loading', async () => {
  const { applyServerState } = await import('@/lib/store/hydrate');
  const server = (accounts: object[]) => act(() => applyServerState({ accounts }));
  const checking = account('chk', 'Checking');

  await startReconcile();
  dom.setStore({ accounts: [] }); // before the ledger has loaded
  await open('chk');
  await server([checking, account('sav', 'Savings')]);
  expect(inSession(await reconciling())).toBe(true);

  await server([account('sav', 'Savings')]);
  expect(inSession(await reconciling())).toBe(false); // the same id, back again

  await startReconcile();
  await server([{ ...checking, isActive: false }]); // archived in another tab
  expect(inSession(await reconciling())).toBe(false);

  // One started on an archived account goes on.
  await startReconcile({ isActive: false });
  await server([{ ...checking, isActive: false }]);
  expect(inSession(await reconciling({ isActive: false }))).toBe(true);
});

test('Reconcile: a restore, an import or a reset ends every session, and a failed one does not', async () => {
  const { useBackup } = await import('@/components/sqlite-backup-provider');
  const { useFinanceStore } = await import('@/lib/store');
  let backup: ReturnType<typeof useBackup>;
  function Grab() { const value = useBackup(); React.useEffect(() => { backup = value; }); return null; }
  const replacements: Record<string, () => Promise<unknown>> = {
    restore: () => backup.restore('copy.finch'),
    import: () => backup.importFile(new File(['x'], 'copy.finch')),
    reset: () => useFinanceStore.getState().reset(),
  };
  for (const [name, replace] of Object.entries(replacements)) {
    for (const refused of [true, false]) {
      await startReconcile();
      dom.setStore();
      await dom.render(<Grab />);
      dom.refuse(refused ? 'error.import' : null);
      await act((async () => { await replace().catch(() => {}); }) as never);
      dom.refuse(null);
      expect([name, refused, inSession(await reconciling())]).toEqual([name, refused, refused]);
      if (refused) await dom.click(document.querySelector(`[aria-label="${REC.cancelAria}"]`)!);
    }
  }
});

test('The sidebar marks Accounts while an account is open', async () => {
  const { default: MainLayout } = await import('@/app/(main)/layout');
  dom.setStore();
  const el = await dom.render(<MainLayout>{null}</MainLayout>, { pathname: '/accounts/chk' });
  expect([...el.querySelectorAll('aside [aria-current="page"]')].map((a) => a.textContent)).toEqual(['Accounts']);
});

test('Unarchiving names the account, from the list and from its page', async () => {
  const { toast } = await import('sonner');
  const store = { accounts: [account('old', 'Old one', { isActive: false, archivedAt: '2026-05-01 10:00:00' })] };
  const said = () => (toast.getHistory().at(-1) as { title?: string }).title;
  dom.setStore(store);
  await dom.click(button((await open('old')).detail, en.accounts.unarchive.button));
  expect(said()).toBe('Unarchived Old one');
  toast.success('something else');
  dom.setStore(store);
  const { list } = await open();
  await dom.click(list.querySelector(`[aria-label="${en.accounts.filter.aria}"]`)!);
  await dom.click(document.querySelector('[role="menuitemcheckbox"]')!);
  await dom.click(button(list, en.accounts.unarchive.button));
  expect(said()).toBe('Unarchived Old one');
});

test('A link to another ledger’s account shows that ledger in this tab only; a picked ledger closes it', async () => {
  const picked = () => window.localStorage.getItem('finch.activeLedger');
  window.localStorage.setItem('finch.activeLedger', 'personal');
  dom.setStore({ ...LEDGERS, accounts: [account('home', 'Home'), account('trip', 'Trip', { ledgerId: 'travel', currency: 'EUR' })] });
  const { list, detail } = await open('trip');
  expect(detail.querySelector('h1')!.textContent).toBe('Trip');
  expect(links(list)).toEqual(['/activity', '/accounts/trip']);
  // Other tabs read this, and hear of it when it changes.
  expect(picked()).toBe('personal');
  expect(dom.visits).toEqual([]);

  // The user picks a ledger, here in another tab: the same one that was saved before.
  await act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'finch.activeLedger' })); });
  expect(dom.visits).toEqual(['/accounts']);
  expect(links(list)).toEqual(['/activity', '/accounts/home']);
});

test('Picking a ledger in the switcher is remembered, and wins over the one a link showed', async () => {
  const { LedgerSwitcher } = await import('@/components/ledger-switcher');
  dom.setStore(LEDGERS);
  window.sessionStorage.setItem('finch.tabLedger', 'travel');
  const el = await dom.render(<LedgerSwitcher variant="header" />);
  expect(el.textContent).toContain('Travel');
  await dom.click(el.querySelector('button')!);
  await dom.click([...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent!.includes('Personal'))!);
  expect(el.textContent).toContain('Personal');
  expect(window.localStorage.getItem('finch.activeLedger')).toBe('personal');
  expect(window.sessionStorage.getItem('finch.tabLedger')).toBeNull();
});

test('When the ledger a link showed is gone, the tab falls back to the one the user picked', async () => {
  const { LedgerSwitcher } = await import('@/components/ledger-switcher');
  window.localStorage.setItem('finch.activeLedger', 'travel');
  window.sessionStorage.setItem('finch.tabLedger', 'deleted');
  dom.setStore(LEDGERS);
  expect((await dom.render(<LedgerSwitcher variant="header" />)).textContent).toContain('Travel');
});

test('Accounts: money without an exchange rate stays in its own currency and out of the totals, which say so', async () => {
  const accounts = [account('usd', 'Dollars'), account('kwd', 'Dinars', { currency: 'KWD', balance: 1000 })];
  dom.setStore({ accounts, exchangeRates: [] });
  let { list, detail } = await open('kwd');
  expect(row(list, 'kwd').textContent).toBe('DinarsKWD\u00a01,000.000');
  expect(list.querySelector('dl')!.textContent).toBe('Net worth$100.00Liabilities$0.00');
  expect(list.textContent).toContain('No exchange rate for KWD');
  expect(detail.textContent).not.toContain('≈');

  dom.setStore({ accounts, exchangeRates: [{ date: '2026-12-01', currency: 'KWD', rate: 3.25, source: 'manual' }] });
  ({ list, detail } = await open('kwd'));
  expect(row(list, 'kwd').textContent).toBe('Dinars$3,250.00');
  expect(list.querySelector('dl')!.textContent).toBe('Net worth$3,350.00Liabilities$0.00');
  expect(list.textContent).not.toContain('No exchange rate');
  expect(detail.textContent).toContain('≈ $3,250.00');
});

test('Accounts: a display currency without a rate falls back to the ledger’s own, symbol and all', async () => {
  dom.setStore({ accounts: [account('usd', 'Dollars')], exchangeRates: [], displayCurrencyByLedger: { personal: 'KWD' } });
  const { list } = await open();
  expect(row(list, 'usd').textContent).toBe('Dollars$100.00');
});

test('Account page: a dinar account can be adjusted by less than half a cent', async () => {
  const adjustTo = async (target: string) => {
    dom.setStore({ accounts: [account('kwd', 'Dinars', { currency: 'KWD', balance: 10.001 })] });
    await pressMenuItem(dom, (await open('kwd')).detail, 'Actions for Dinars', en.accounts.detail.adjustBalance);
    const dialog = document.querySelector('[data-slot="dialog-content"]')!;
    await dom.type(dialog.querySelector('input')!, target);
    await dom.click([...dialog.querySelectorAll('button')].find((b) => b.textContent === en.accounts.detail.adjustDialog.submit)!);
  };
  await adjustTo('10.001');
  expect(dom.calls).toEqual([]);
  await adjustTo('10.004');
  expect(dom.calls).toMatchObject([{ action: 'adjustAccountBalance', args: { accountId: 'kwd', targetBalance: 10.004 } }]);
});

test('Reconcile: a missing transaction is valued at the stored rate for its day', async () => {
  const t = en.accounts.detail;
  dom.setStore({
    accounts: [account('eur', 'Euro', { currency: 'EUR' })],
    exchangeRates: [{ date: '2026-12-01', currency: 'EUR', rate: 1.2, source: 'manual' }, { date: '2026-12-30', currency: 'EUR', rate: 2, source: 'manual' }],
  });
  const page = (await open('eur')).detail;
  await pressMenuItem(dom, page, 'Actions for Euro', t.reconcile);
  await dom.click(button(page, t.reconcileCard.addMissing));
  await dom.type(page.querySelector(`input[aria-label="${t.reconcileCard.merchant}"]`)!, 'Bakery');
  await dom.type(page.querySelector('input[aria-label="Amount (EUR)"]')!, '10');
  await dom.click(button(page, t.reconcileCard.addButton));
  expect(dom.calls.at(-1)).toMatchObject({ action: 'addTransaction', args: { amount: -10, amountBase: -12, currency: 'EUR' } });
});
