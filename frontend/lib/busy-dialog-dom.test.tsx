// A dialog whose save is on its way can't be dismissed: a refusal would have no form to
// come back to, and what was typed would be gone. Every plain dialog that saves while it
// stays open is here, on its real page, with the answer held.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import * as React from 'react';
import { AccountHoldings } from '@/components/account-holdings';
import { AccountsList } from '@/components/accounts-list';
import { BudgetsList } from '@/components/budgets-list';
import { NewLedgerDialog } from '@/components/new-ledger-dialog';
import { ReachNotice } from '@/components/reach-notice';
import { RuleBuilderDialog } from '@/components/rule-builder-dialog';
import en from '@/shared/messages/en.json';
import { applyServerState } from '@/lib/store/hydrate';
import { pressMenuItem, setupDom } from './dom.fixtures';
import { _setWaitsForTests } from './reach';

const dom = setupDom();
const consoleError = console.error;
beforeEach(() => { console.error = () => {}; });
afterEach(() => { console.error = consoleError; _setWaitsForTests(null); });

const dialogs = () => [...document.querySelectorAll<HTMLElement>('[data-slot="dialog-content"]')].filter((d) => !d.closest('[data-closed], [data-ending-style]'));
const dialog = () => dialogs().at(-1)!;
const named = (root: ParentNode, name: string) => {
  const found = [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name);
  if (!found) throw new Error(`no button "${name}"`);
  return found;
};
/** A menu under a button, and one of its items. */
const choose = async (el: ParentNode, menu: string, item: string) => {
  await dom.click(named(el, menu));
  await dom.click([...document.querySelectorAll('[role^="menuitem"]')].find((i) => i.textContent === item)!);
};

const account = {
  id: 'chk', ledgerId: 'personal', name: 'Checking', currency: 'USD', type: 'investment', color: null, groupId: null, groupName: null, balance: 100,
  openingBalance: 0, openingBalanceBase: 0, isActive: true, includeInNetWorth: 1, sortOrder: 0,
  lastReconciledAt: null, lastReconciledBalance: null, archivedAt: null,
};
const holding = { id: 'h1', ledgerId: 'personal', accountId: 'chk', symbol: 'VTI', name: null, shares: 1, costBasis: 10, currency: 'USD', lastPrice: 12, lastPriceDate: '2026-12-01', notes: null };
const ledger = (id: string, name: string) => ({ id, name, base: 'USD', isDefault: id === 'personal' ? 1 : 0, color: '#112233', tagline: null, accounts: 1, txns: 0 });
const STORE = {
  accounts: [account], holdings: [holding], ledgers: [ledger('personal', 'Personal'), ledger('travel', 'Travel')], rules: [],
  tags: [{ id: 'a', ledgerId: 'personal', name: 'Alpha', color: null }, { id: 'b', ledgerId: 'personal', name: 'Beta', color: null }, { id: 'c', ledgerId: 'travel', name: 'Gamma', color: null }],
  counterparties: [{ id: 'm', name: 'Market', verified: true }],
};

const accountPage = async () => {
  const { default: Page } = await import('@/app/(main)/accounts/[id]/page');
  return dom.render(<Page />, { pathname: '/accounts/chk', params: { id: 'chk' } });
};
const holdings = () => dom.render(<AccountHoldings accountId="chk" ledgerId="personal" accountCurrency="USD" />);
function Hosted({ draw }: { draw: (open: boolean, setOpen: (open: boolean) => void) => React.ReactNode }) {
  const [open, setOpen] = React.useState(true);
  return draw(open, setOpen);
}
const h = en.holdings;

interface Case {
  /** Draw the page and open its dialog. */
  open: () => Promise<unknown>;
  /** What is typed, and where; a dialog of ticks and lists has none. */
  field?: string;
  value?: string;
  /** More to do before it can be sent. */
  fill?: () => Promise<unknown>;
  submit: string;
  action: string;
}
const CASES: Record<string, Case> = {
  'a new ledger': {
    open: () => dom.render(<Hosted draw={(open, setOpen) => <NewLedgerDialog open={open} onOpenChange={setOpen} />} />),
    field: '#new-ledger-name', value: 'Studio', submit: en.ledgerSwitcher.newDialog.create, action: 'createLedger',
  },
  'editing a ledger': {
    open: async () => {
      const { default: Page } = await import('@/app/(main)/settings/ledgers/[id]/page');
      await dom.click(named(await dom.render(<Page />, { params: { id: 'travel' } }), en.common.edit));
    },
    field: '#edit-ledger-name', value: 'Trips', submit: en.common.save, action: 'updateLedger',
  },
  'a rule': {
    open: () => dom.render(<Hosted draw={(open, setOpen) => (
      <RuleBuilderDialog rule={null} open={open} onClose={() => setOpen(false)}
        prefill={{ name: '', leaves: [{ field: 'merchant', op: 'contains', value: 'Ramen' }], actions: [{ type: 'set_category', categoryId: 'food' }] }} />
    )} />),
    field: '#rule-name', value: 'Ramen', submit: en.ruleBuilder.footer.createRule, action: 'createRule',
  },
  'a new tag': {
    open: async () => {
      const { default: Page } = await import('@/app/(main)/tags/page');
      await dom.click(named(await dom.render(<Page />), en.tags.newAria));
    },
    field: '#new-tag-name', value: 'Trip', submit: en.common.create, action: 'createTag',
  },
  'editing a tag': {
    open: async () => {
      const { default: Page } = await import('@/app/(main)/tags/page');
      await pressMenuItem(dom, await dom.render(<Page />), 'Actions for Alpha', en.common.edit);
    },
    field: '#tag-name', value: 'Trip', submit: en.common.save, action: 'updateTag',
  },
  'merging tags': {
    open: async () => {
      const { default: Page } = await import('@/app/(main)/tags/page');
      await pressMenuItem(dom, await dom.render(<Page />), 'Actions for Alpha', en.tags.merge.action);
    },
    fill: async () => {
      await dom.press(dialog().querySelector('[role="combobox"]')!);
      await dom.press([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === 'Beta')!);
    },
    submit: en.tags.merge.confirm, action: 'mergeTag',
  },
  'copying tags from another ledger': {
    open: async () => {
      const { default: Page } = await import('@/app/(main)/tags/page');
      const el = await dom.render(<Page />);
      await choose(el, en.common.moreActions, en.copy.actionTags);
    },
    submit: en.copy.confirm, action: 'copyTags',
  },
  'a new merchant': {
    open: async () => {
      const { default: Page } = await import('@/app/(main)/merchants/page');
      await dom.click(named(await dom.render(<Page />), en.merchants.newAria));
    },
    field: '#new-merchant-name', value: 'Bakery', submit: en.merchants.createDialog.create, action: 'createCounterparty',
  },
  'editing a merchant': {
    open: async () => {
      const { default: Page } = await import('@/app/(main)/merchants/page');
      await pressMenuItem(dom, await dom.render(<Page />), 'Actions for Market', en.common.edit);
    },
    field: '#merchant-name', value: 'Bakery', submit: en.common.save, action: 'updateCounterparty',
  },
  'a category': {
    open: async () => {
      const { default: Page } = await import('@/app/(main)/categories/page');
      await dom.click(named(await dom.render(<Page />), en.categories.newAria));
    },
    field: '#category-name', value: 'Travel', submit: en.common.create, action: 'createCategory',
  },
  'a budget group': {
    open: async () => choose(await dom.render(<BudgetsList selectedId={null} />), en.budgets.newButton, en.budgets.menu.newGroup),
    field: '#bg-name', value: 'Living', submit: en.common.create, action: 'createBudgetGroup',
  },
  'an account group': {
    open: async () => choose(await dom.render(<AccountsList selectedId={null} />), en.accounts.addAria, en.accounts.menu.newGroup),
    field: '#group-name', value: 'Cards', submit: en.common.create, action: 'createAccountGroup',
  },
  'adjusting a balance': {
    open: async () => pressMenuItem(dom, await accountPage(), 'Actions for Checking', en.accounts.detail.adjustBalance),
    field: '#adjust-target', value: '150', submit: en.accounts.detail.adjustDialog.submit, action: 'adjustAccountBalance',
  },
  'an opening balance': {
    open: async () => pressMenuItem(dom, await accountPage(), 'Actions for Checking', en.accounts.detail.openingBalance),
    field: '#opening-amount', value: '75', submit: en.common.save, action: 'setOpeningBalance',
  },
  'a new holding': {
    open: async () => dom.click(named(await holdings(), h.addButton)),
    fill: async () => {
      await dom.type(dialog().querySelector('#h-shares')!, '2');
      await dom.type(dialog().querySelector('#h-cost')!, '20');
    },
    field: '#h-symbol', value: 'BND', submit: h.addDialog.addButton, action: 'createHolding',
  },
  'editing a holding': {
    open: async () => dom.click(named(await holdings(), h.editAria.replace('{symbol}', 'VTI'))),
    field: '#he-name', value: 'Total market', submit: en.common.save, action: 'updateHolding',
  },
  'the price of a holding': {
    open: async () => dom.click(named(await holdings(), h.updatePriceAria.replace('{symbol}', 'VTI'))),
    field: '#hp-price', value: '33', submit: en.common.save, action: 'setHoldingPrice',
  },
};

test('the server is frozen: the bar says so, and the dialog and Back are held until the answer', async () => {
  _setWaitsForTests({ saveQuietMs: 20, readLimitMs: 30, retryDelaysMs: [0], askAgainMs: 40 });
  const bar = () => document.querySelectorAll('[data-slot="reach-notice"]').length;
  let frozen = true;
  let answer!: (r: Response) => void;
  const answered = new Promise<Response>((resolve) => { answer = resolve; });
  dom.setStore(STORE);
  const { default: Page } = await import('@/app/(main)/tags/page');
  await dom.click(named(await dom.render(<><ReachNotice /><Page /></>), en.tags.newAria));
  dom.serve((path) => (path === 'mutate' ? answered : frozen ? new Promise<Response>(() => {}) : undefined));
  await dom.type(dialog().querySelector('#new-tag-name')!, 'Trip');
  await dom.click(named(dialog(), en.common.create));
  await React.act(async () => { await Bun.sleep(90); });
  expect(bar()).toBe(1);
  await dom.key('Escape');
  await dom.back();
  expect([dialogs().length, dialog().querySelector<HTMLInputElement>('#new-tag-name')!.value, window.history.state?.finchGuard !== undefined]).toEqual([1, 'Trip', true]);
  frozen = false;
  answer(new Response(JSON.stringify({ tags: STORE.tags }), { status: 200 }));
  await dom.flush();
  await dom.flush();
  expect([bar(), dialogs().length, window.history.state?.finchGuard]).toEqual([0, 0, undefined]);
  expect(dom.calls.filter((c) => c.action === 'createTag').length).toBe(1);
});

test('deleting a holding: asked once, and the question stays until the answer is there', async () => {
  let answer!: (r: Response) => void;
  const answered = new Promise<Response>((resolve) => { answer = resolve; });
  dom.serve((path) => (path === 'mutate' ? answered : undefined));
  dom.setStore(STORE);
  await dom.click(named(await holdings(), h.deleteAria.replace('{symbol}', 'VTI')));
  const confirm = named(dialog(), en.common.delete);
  await React.act(async () => { confirm.click(); confirm.click(); });
  await dom.flush();
  const buttons = () => [en.common.cancel, en.common.delete].map((name) => named(dialog(), name).disabled);
  expect(buttons()).toEqual([true, true]);
  await dom.key('Escape');
  await dom.back();
  expect([dialogs().length, window.history.state?.finchGuard !== undefined]).toEqual([1, true]);
  answer(new Response(JSON.stringify({ error: { message: 'no' } }), { status: 400 }));
  await dom.flush();
  expect(buttons()).toEqual([false, false]);
  // It takes its history entry off a moment later, and that one only.
  await dom.flush();
  expect([window.history.state?.finchGuard, dom.address()]).toEqual([undefined, '/']);
  expect(dom.calls.filter((c) => c.action === 'deleteHolding').length).toBe(1);
});

test.each(Object.keys(CASES))('%s: it stays, with what was typed, until the answer is there', async (name) => {
  const { open, field, value, fill, submit, action } = CASES[name];
  let answer!: (r: Response) => void;
  const answered = new Promise<Response>((resolve) => { answer = resolve; });
  dom.serve((path) => (path === 'mutate' ? answered : undefined));
  dom.setStore(STORE);
  await open();
  expect(dialogs().length).toBe(1);
  if (field) await dom.type(dialog().querySelector(field)!, value!);
  await fill?.();
  await dom.click(named(dialog(), submit));
  const sent = () => dom.calls.filter((c) => c.action === action).length;
  expect(sent()).toBe(1);

  const kept = (after: string) => expect([after, dialogs().length, field && dialog()?.querySelector<HTMLInputElement>(field)?.value]).toEqual([after, 1, value]);
  const close = () => dialog().querySelector<HTMLButtonElement>('button[data-slot="dialog-close"].absolute')!;
  await dom.key('Escape');
  kept('Escape');
  await dom.press(document.querySelector('[data-slot="dialog-overlay"]')!);
  kept('a press beside it');
  expect(close().disabled).toBe(true);
  await dom.press(close());
  kept('✕');
  const cancel = named(dialog(), en.common.cancel);
  expect(cancel.disabled).toBe(true);
  await dom.press(cancel);
  kept('Cancel');

  // Nor does a read of the ledger, which hasn't got it: the page goes on without a save that hangs.
  await React.act(async () => applyServerState(STORE));
  await dom.flush();
  kept('a read');
  expect(named(dialog(), en.common.cancel).disabled).toBe(true);

  // Refused: it is all still there, and now it can be left.
  answer(new Response(JSON.stringify({ error: { message: 'no' } }), { status: 400 }));
  await dom.flush();
  kept('the refusal');
  expect([close().disabled, sent()]).toEqual([false, 1]);
  await dom.key('Escape');
  expect(dialogs().length).toBe(0);
});
