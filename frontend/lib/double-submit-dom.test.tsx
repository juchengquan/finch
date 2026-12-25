// A write that is waiting for its answer can't be sent again by another click or Enter.
// On the real pages, with the answer held.

import { afterEach, expect, test } from 'bun:test';
import * as React from 'react';
import en from '@/shared/messages/en.json';
import { SAVE_HEADER } from '@/shared/saves';
import { StoreHydration } from '@/components/store-hydration';
import { useFinanceStore } from '@/lib/store';
import { pressMenuItem, setupDom } from './dom.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const act = React.act as (cb: () => void | Promise<void>) => Promise<void>;
const consoleError = console.error;
afterEach(() => { console.error = consoleError; });

const button = (el: ParentNode, name: string) =>
  [...el.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').includes(name))!;
const type = (input: Element, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
});
/** An answer held until `release`. */
function held() {
  let release!: (r: Response) => void;
  const promise = new Promise<Response>((resolve) => { release = resolve; });
  return { promise, release: (body = '{}') => release(new Response(body, { status: 200 })) };
}

const account = (id: string, name: string, balance: number) => ({
  id, ledgerId: 'personal', name, currency: 'USD', type: 'savings', color: null, groupId: null, balance,
  openingBalance: 0, openingBalanceBase: 0, isActive: true, includeInNetWorth: 1, sortOrder: 0,
  lastReconciledAt: null, lastReconciledBalance: null, archivedAt: null,
});

test('reconcile: Add and Enter send one transaction while its answer is on its way', async () => {
  const answer = held();
  const ids: (string | null)[] = [];
  dom.serve((path, init) => {
    if (path !== 'mutate') return undefined;
    ids.push(new Headers(init?.headers).get(SAVE_HEADER));
    return answer.promise;
  });
  dom.setStore({ accounts: [account('chk', 'Checking', 100)], transactions: [] });
  const { default: Layout } = await import('@/app/(main)/accounts/layout');
  const { default: Page } = await import('@/app/(main)/accounts/[id]/page');
  const el = await dom.render(<Layout><Page /></Layout>, { pathname: '/accounts/chk', params: { id: 'chk' } });
  const t = en.accounts.detail.reconcileCard;
  await pressMenuItem(dom, el, 'Actions for Checking', en.accounts.detail.reconcile);
  await dom.click(button(el, t.addMissing));
  const merchant = el.querySelector<HTMLInputElement>(`input[aria-label="${t.merchant}"]`)!;
  const amountField = () => el.querySelector<HTMLInputElement>(`input[aria-label="${t.amountAria.replace('{currency}', 'USD')}"]`);
  const amount = amountField()!;
  await type(merchant, 'Bank fee');
  await type(amount, '12');
  const add = [...el.querySelectorAll('button')].find((b) => b.textContent === t.addButton)!;
  await dom.key('Enter', amount);
  expect(add.disabled).toBe(true);
  await dom.key('Enter', amount);
  await dom.click(add);
  expect(dom.calls.filter((c) => c.action === 'addTransaction')).toHaveLength(1);
  // The form stays for it, so it is the form's own save: no message while it waits (`ownSave`).
  expect(ids).toEqual([null]);
  answer.release();
  await dom.flush();
  expect(amountField() === null).toBe(true); // added: the form closed
});

test('adjust balance: repeated clicks send one adjustment while its answer is on its way', async () => {
  const answer = held();
  dom.serve((path) => (path === 'mutate' ? answer.promise : undefined));
  dom.setStore({ accounts: [account('chk', 'Checking', 100)], transactions: [] });
  const { default: Layout } = await import('@/app/(main)/accounts/layout');
  const { default: Page } = await import('@/app/(main)/accounts/[id]/page');
  const el = await dom.render(<Layout><Page /></Layout>, { pathname: '/accounts/chk', params: { id: 'chk' } });
  await pressMenuItem(dom, el, 'Actions for Checking', en.accounts.detail.adjustBalance);
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  await type(dialog.querySelector('#adjust-target')!, '150');
  const submit = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === en.accounts.detail.adjustDialog.submit)!;
  await dom.click(submit);
  expect(submit.disabled).toBe(true);
  await dom.click(submit);
  expect(dom.calls.filter((c) => c.action === 'adjustAccountBalance')).toHaveLength(1);
  answer.release();
  await dom.flush();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test('tags: repeated Enter and Create send one tag while its answer is on its way', async () => {
  const answer = held();
  dom.serve((path) => (path === 'mutate' ? answer.promise : undefined));
  dom.setStore({ tags: [] });
  const { default: TagsPage } = await import('@/app/(main)/tags/page');
  const el = await dom.render(<TagsPage />);
  await dom.click(el.querySelector(`button[aria-label="${en.tags.newAria}"]`)!);
  const input = document.querySelector<HTMLInputElement>('#new-tag-name')!;
  await type(input, 'Trip');
  const create = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === en.common.create)!;
  await dom.key('Enter', input);
  expect(create.disabled).toBe(true);
  await dom.key('Enter', input);
  await dom.click(create);
  expect(dom.calls.filter((c) => c.action === 'createTag')).toHaveLength(1);
  answer.release();
  await dom.flush();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test('merchants: repeated Enter and Create send one merchant while its answer is on its way', async () => {
  const answer = held();
  dom.serve((path) => (path === 'mutate' ? answer.promise : undefined));
  dom.setStore({ counterparties: [] });
  const { default: MerchantsPage } = await import('@/app/(main)/merchants/page');
  const el = await dom.render(<MerchantsPage />);
  await dom.click(el.querySelector(`button[aria-label="${en.merchants.newAria}"]`)!);
  const input = document.querySelector<HTMLInputElement>('#new-merchant-name')!;
  await type(input, 'Corner Bakery');
  const create = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === en.merchants.createDialog.create)!;
  await dom.key('Enter', input);
  expect(create.disabled).toBe(true);
  await dom.key('Enter', input);
  await dom.click(create);
  expect(dom.calls.filter((c) => c.action === 'createCounterparty')).toHaveLength(1);
  answer.release();
  await dom.flush();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test('editing a ledger: a refusal keeps the typed name, colour and tagline', async () => {
  console.error = () => {};
  const server = await ledgerServer(dom);
  await server.load();
  const { default: LedgerPage } = await import('@/app/(main)/settings/ledgers/[id]/page');
  const el = await dom.render(<><StoreHydration /><LedgerPage /></>, { pathname: '/settings/ledgers/family', params: { id: 'family' } });
  await dom.flush();
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
  const field = (selector: string) => dialog().querySelector<HTMLInputElement>(selector)!;
  await dom.click(button(el, en.common.edit));
  await type(field('#edit-ledger-name'), 'Family trips');
  await type(field('#edit-ledger-color'), '#123456');
  await type(field('#edit-ledger-tagline'), 'A new line');
  server.writes.length = 0;
  server.breaks((w) => (w === 'updateLedger' ? 'refused' : undefined));
  const save = [...dialog().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === en.common.save)!;
  const cancel = [...dialog().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === en.common.cancel)!;
  // Held on its way: nothing can be sent a second time, and the form cannot be left.
  const release = server.hold();
  try {
    await dom.click(save);
    expect(save.disabled).toBe(true);
    expect(cancel.disabled).toBe(true);
  } finally {
    release();
  }
  await dom.flush();
  await dom.flush();
  await dom.flush();
  expect(server.writes).toEqual(['updateLedger']);
  expect(dialog() !== null).toBe(true);
  expect([field('#edit-ledger-name').value, field('#edit-ledger-color').value, field('#edit-ledger-tagline').value])
    .toEqual(['Family trips', '#123456', 'A new line']);
  // The store took the old values back; the form kept what was typed over them.
  expect(useFinanceStore.getState().ledgers.find((l) => l.id === 'family')!.name).toBe('Family');
  server.breaks(null);
});
