// A dialog whose save is on its way can't be dismissed: a refusal would have no form to
// come back to, and what was typed would be gone. Every plain dialog that saves while it
// stays open is here, on its real page, with the answer held.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import * as React from 'react';
import { AccountHoldings } from '@/components/account-holdings';
import { AccountsList } from '@/components/accounts-list';
import { useBulkActions } from '@/components/bulk-actions';
import { BudgetsList } from '@/components/budgets-list';
import { DeleteRateDialog } from '@/components/exchange-rate-dialogs';
import { NewLedgerDialog } from '@/components/new-ledger-dialog';
import { ReachNotice } from '@/components/reach-notice';
import { RuleBuilderDialog } from '@/components/rule-builder-dialog';
import type { ActivityRow } from '@/lib/activity';
import en from '@/shared/messages/en.json';
import { SAVE_HEADER } from '@/shared/saves';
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

const rule = { id: 'r', ledgerId: 'personal', name: 'Ramen', isActive: true, priority: 0, condition: { op: 'and', children: [{ field: 'merchant', op: 'contains', value: 'Ramen' }] }, actions: [{ type: 'set_category', categoryId: 'food' }], lastAppliedAt: null };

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

/** Every save waits for `answer`. `ids`: the id each was sent with (shared/saves.ts), or null:
 *  a save without one is the dialog's own, and gets no message while it waits (`ownSave`). */
function hold() {
  let answer!: (r: Response) => void;
  const answered = new Promise<Response>((resolve) => { answer = resolve; });
  const ids: (string | null)[] = [];
  dom.serve((path, init) => {
    if (path !== 'mutate') return undefined;
    ids.push(new Headers(init?.headers).get(SAVE_HEADER));
    return answered.then((res) => res.clone());
  });
  return { answer, ids };
}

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
  'editing a rule': {
    open: () => dom.render(<Hosted draw={(open, setOpen) => <RuleBuilderDialog rule={rule as never} open={open} onClose={() => setOpen(false)} />} />),
    field: '#rule-name', value: 'Noodles', submit: en.ruleBuilder.footer.saveChanges, action: 'updateRule',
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
  'editing a category': {
    open: async () => {
      const { default: Page } = await import('@/app/(main)/categories/page');
      await pressMenuItem(dom, await dom.render(<Page />), 'Actions for Groceries', en.common.edit);
    },
    field: '#category-name', value: 'Food', submit: en.common.save, action: 'updateCategory',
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
  const { answer, ids } = hold();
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
  expect(ids).toEqual([null]);
});

test.each(Object.keys(CASES))('%s: it stays, with what was typed, until the answer is there', async (name) => {
  const { open, field, value, fill, submit, action } = CASES[name];
  const { answer, ids } = hold();
  dom.setStore(STORE);
  await open();
  expect(dialogs().length).toBe(1);
  if (field) await dom.type(dialog().querySelector(field)!, value!);
  await fill?.();
  await dom.click(named(dialog(), submit));
  const sent = () => dom.calls.filter((c) => c.action === action).length;
  expect([sent(), ids]).toEqual([1, [null]]);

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

const rulesPage = async () => {
  const { default: Page } = await import('@/app/(main)/rules/page');
  return dom.render(<Page />);
};
const fromRule = async (button: string) => {
  const el = await rulesPage();
  await dom.click([...el.querySelectorAll('button')].find((b) => b.textContent!.startsWith('Ramen'))!);
  await dom.click([...dialog().querySelectorAll('button')].find((b) => b.textContent === button)!);
};
/** The bar of picked rows, with one pending row in it. */
function Bulk() {
  const bulk = useBulkActions(() => {});
  const tx = { id: 'p1', entryId: 'e1', ledgerId: 'personal', account: 'chk', merchant: 'Market', amount: -5, currency: 'USD', date: '2026-12-01', pending: true, category: 'food' };
  const rows = [{ key: 'e1', tx, legs: [tx], date: tx.date, pending: true, total: -5 }] as unknown as ActivityRow[];
  return <><button onClick={() => bulk.confirm(rows)}>Confirm rows</button><button onClick={() => bulk.remove(rows)}>Delete rows</button>{bulk.prompt}</>;
}

// A question that stays open until its answer is there is marked as well.
test.each<[string, () => Promise<unknown>, string, string]>([
  ['deleting a rate', () => dom.render(<DeleteRateDialog open onOpenChange={() => {}} rate={{ currency: 'EUR', date: '2026-12-01' }} />), en.common.delete, 'deleteExchangeRate'],
  ['archiving an account', async () => pressMenuItem(dom, await accountPage(), 'Actions for Checking', en.accounts.detail.archive), en.accounts.detail.archiveDialog.confirm, 'archiveAccount'],
  ['deleting an account', async () => pressMenuItem(dom, await accountPage(), 'Actions for Checking', en.accounts.detail.delete), en.common.delete, 'deleteAccount'],
  ['deleting a rule', () => fromRule(en.common.delete), en.rules.deleteDialog.confirm, 'deleteRule'],
  ['applying a rule to what is there', () => fromRule(en.rules.detail.applyExisting), en.rules.backfillDialog.confirm, 'backfillRule'],
  ['resetting the ledger', async () => {
    const { default: Page } = await import('@/app/(main)/settings/about/page');
    await dom.click(named(await dom.render(<Page />), en.settings.about.reset.button));
  }, en.settings.about.reset.dialog.confirm, 'reset'],
  ['deleting the picked rows', async () => dom.click(named(await dom.render(<Bulk />), 'Delete rows')), en.common.delete, 'deleteTransactions'],
])('%s: the question’s own save', async (_, open, submit, action) => {
  const { answer, ids } = hold();
  dom.setStore({ ...STORE, holdings: [], rules: [rule] });
  await open();
  await dom.click(named(dialog(), submit));
  expect([dom.calls.filter((c) => c.action === action).length, ids]).toEqual([1, [null]]);
  expect(named(dialog(), en.common.cancel).disabled).toBe(true);
  answer(new Response(JSON.stringify({ error: { message: 'no' } }), { status: 400 }));
  await dom.flush();
});

// What the page itself changes has an id: when it goes from the screen unanswered, that is said.
test('the picked rows confirmed, and a rule switched off, are the page’s', async () => {
  const { answer, ids } = hold();
  dom.setStore({ ...STORE, rules: [rule] });
  await dom.click(named(await dom.render(<Bulk />), 'Confirm rows'));
  await dom.click((await rulesPage()).querySelector('[role="switch"]')!);
  expect(dom.calls.map((c) => c.action).filter(Boolean)).toEqual(['confirmAllPending', 'updateRule']);
  expect(ids).toEqual([expect.stringMatching(/^[a-z0-9]{8}:\d+$/), expect.stringMatching(/^[a-z0-9]{8}:\d+$/)]);
  answer(new Response(JSON.stringify({ error: { message: 'no' } }), { status: 400 }));
  await dom.flush();
});
