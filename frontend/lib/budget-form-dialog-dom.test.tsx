// The budget form sends only the fields the user changed (so an amount-only
// edit can be staged by the server) and starts fresh on each open.

import { test, expect, beforeAll, afterAll, afterEach, mock } from 'bun:test';
import { Window } from 'happy-dom';
import * as React from 'react';
import en from '@/messages/en.json';
import type { BudgetRow } from '@/lib/db/domain/budgets/types';

mock.module('@base-ui/utils/useIsoLayoutEffect', () => ({
  useIsoLayoutEffect: React.useLayoutEffect,
}));

let win: Window;
let createRoot: typeof import('react-dom/client').createRoot;
let BudgetFormDialog: typeof import('@/components/budget-form-dialog').BudgetFormDialog;
let LedgerProvider: typeof import('@/components/ledger-provider').LedgerProvider;
let I18nProvider: typeof import('@/components/i18n-provider').I18nProvider;
let useFinanceStore: typeof import('@/lib/store').useFinanceStore;

const previousGlobals = new Map<string, PropertyDescriptor | undefined>();
let previousActEnvironment: PropertyDescriptor | undefined;
let previousState: ReturnType<typeof useFinanceStore.getState> | null = null;
let restoreFetch: typeof fetch | null = null;
let calls: { url: string; init?: RequestInit }[] = [];

beforeAll(async () => {
  win = new Window({ url: 'http://localhost/' });
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLButtonElement: win.HTMLButtonElement,
    Element: win.Element,
    Node: win.Node,
    SVGElement: win.SVGElement,
    Event: win.Event,
    CustomEvent: win.CustomEvent,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.PointerEvent,
    FocusEvent: win.FocusEvent,
    InputEvent: win.InputEvent,
    MutationObserver: win.MutationObserver,
    ResizeObserver: win.ResizeObserver,
    DOMRect: win.DOMRect,
    NodeFilter: win.NodeFilter,
    TreeWalker: win.TreeWalker,
    Document: win.Document,
    ShadowRoot: win.ShadowRoot,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
  };
  for (const [key, value] of Object.entries(globals)) {
    previousGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  previousActEnvironment = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true, writable: true });

  restoreFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;

  ({ createRoot } = await import('react-dom/client'));
  ({ BudgetFormDialog } = await import('@/components/budget-form-dialog'));
  ({ LedgerProvider } = await import('@/components/ledger-provider'));
  ({ I18nProvider } = await import('@/components/i18n-provider'));
  ({ useFinanceStore } = await import('@/lib/store'));
});

const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLElement | null = null;

async function flush(ms = 20) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function wrap(node: React.ReactNode) {
  return (
    <I18nProvider>
      <LedgerProvider>{node}</LedgerProvider>
    </I18nProvider>
  );
}

function setupStore() {
  previousState = useFinanceStore.getState();
  useFinanceStore.setState({
    accounts: [{ id: 'chk', ledgerId: 'personal', name: 'Checking', currency: 'USD', type: 'checking', color: null, groupId: null }] as never,
    categories: [{ id: 'food', ledgerId: 'personal', parentId: null, name: 'Food', kind: 'expense' }] as never,
    tags: [], counterparties: [], budgetGroups: [], exchangeRates: [],
    displayCurrencyByLedger: {},
    ledgers: [{ id: 'personal', name: 'Personal', base: 'USD', isDefault: 1, color: null, tagline: null, accounts: 1, txns: 1 }] as never,
  } as never);
}

const budget = (p: Partial<BudgetRow>): BudgetRow => ({
  id: 'bgt-1',
  ledgerId: 'personal',
  groupId: null,
  name: 'Groceries',
  type: 'expense',
  amount: 500,
  saved: 0,
  carryForward: 0,
  frequency: 'monthly',
  startDate: '2026-05-01',
  endDate: null,
  isRecurring: 1,
  rollover: 0,
  rolloverLimit: null,
  pendingAmount: null,
  lastRolledPeriod: null,
  accountIds: [],
  categoryIds: ['food'],
  warningPct: 80,
  notes: null,
  icon: null,
  color: null,
  ...p,
});

async function renderDialog(props: React.ComponentProps<typeof BudgetFormDialog>) {
  if (!root) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  }
  await act(async () => {
    root!.render(wrap(<BudgetFormDialog {...props} />));
  });
  await flush();
}

function nameInput(): HTMLInputElement {
  const el = document.querySelector('#b-name') as HTMLInputElement | null;
  if (!el) throw new Error('no #b-name input');
  return el;
}

async function click(el: Element) {
  const pointerDown = new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
  const pointerUp = new win.PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0 });
  const clickEv = new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  await act(async () => {
    el.dispatchEvent(pointerDown as unknown as Event);
    el.dispatchEvent(pointerUp as unknown as Event);
    el.dispatchEvent(clickEv as unknown as Event);
  });
  await flush();
}

async function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    if (setter) setter.call(el, value); else el.value = value;
    el.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
  });
  await flush();
}

afterEach(async () => {
  if (root) {
    await act(async () => { root!.unmount(); });
    root = null;
  }
  await new Promise((resolve) => setTimeout(resolve, 10));
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  if (previousState) {
    useFinanceStore.setState(previousState, true);
    previousState = null;
  }
  calls = [];
});

afterAll(() => {
  if (restoreFetch) globalThis.fetch = restoreFetch;
  for (const [key, descriptor] of previousGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  if (previousActEnvironment) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousActEnvironment);
  else delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
});

test('an amount-only save sends only { amount } so the server stages it', async () => {
  setupStore();
  const a = budget({});
  await renderDialog({ open: true, onOpenChange: () => {}, budget: a });
  await setInputValue(document.querySelector('#b-amount') as HTMLInputElement, '650');
  const save = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(en.common.save));
  expect(save).toBeTruthy();
  await click(save!);
  await flush(60);
  expect(calls).toHaveLength(1);
  const body = JSON.parse(String(calls[0]!.init?.body));
  expect(body.action).toBe('updateBudget');
  expect(body.args.id).toBe('bgt-1');
  expect(body.args.patch).toEqual({ amount: 650 });
});

test('reopening the dialog loads the newly selected budget, not the previous one', async () => {
  setupStore();
  const a = budget({ id: 'bgt-1', name: 'Groceries' });
  const b = budget({ id: 'bgt-2', name: 'Dining', amount: 250 });
  await renderDialog({ open: false, onOpenChange: () => {}, budget: a });
  await renderDialog({ open: true, onOpenChange: () => {}, budget: a });
  expect(nameInput().value).toBe('Groceries');
  await renderDialog({ open: false, onOpenChange: () => {}, budget: a });
  await renderDialog({ open: true, onOpenChange: () => {}, budget: b });
  expect(nameInput().value).toBe('Dining');
  expect((document.querySelector('#b-amount') as HTMLInputElement).value).toBe('250');
});

test('a double click on Save sends the cycle change once', async () => {
  setupStore();
  const a = budget({ startDate: '2026-05-01' });
  await renderDialog({ open: true, onOpenChange: () => {}, budget: a });
  await setInputValue(document.querySelector('#b-start') as HTMLInputElement, '2026-05-15');
  const save = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(en.common.save));
  expect(save).toBeTruthy();
  // Two clicks in ONE act: no render happens between them, so only the
  // in-flight ref (not the disabled attribute) can stop the second.
  await act(async () => {
    const ev = () => new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }) as unknown as Event;
    save!.dispatchEvent(ev());
    save!.dispatchEvent(ev());
  });
  await flush(60);
  const cycleCalls = calls.filter((c) => JSON.parse(String(c.init?.body)).action === 'updateBudgetCycle');
  expect(cycleCalls).toHaveLength(1);
});

test('a cycle change is sent after the other edits, so they cannot recalculate the new cycle', async () => {
  setupStore();
  const a = budget({ startDate: '2026-05-01', carryForward: 40, lastRolledPeriod: '2026-05-01', categoryIds: ['food'], isRecurring: 0 });
  useFinanceStore.setState({ budgets: [a] } as never);
  await renderDialog({ open: true, onOpenChange: () => {}, budget: a });
  await setInputValue(document.querySelector('#b-start') as HTMLInputElement, '2026-05-15');
  await click(document.querySelector('#b-recurring')!);
  await click([...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Food')!);
  await click([...document.querySelectorAll('button')].find((b) => b.textContent?.includes(en.common.save))!);
  await flush(60);
  const sent = calls.map((c) => JSON.parse(String(c.init?.body)));
  expect(sent.map((c) => c.action)).toEqual(['updateBudget', 'updateBudgetCycle']);
  expect(sent[0].args.patch).toEqual({ isRecurring: 1, categoryIds: [] });
});

test('a cycle change shows nothing carried over before the server answers', async () => {
  setupStore();
  useFinanceStore.setState({ budgets: [budget({ carryForward: 40 })] } as never);
  await act(async () => { void useFinanceStore.getState().updateBudgetCycle('bgt-1', { frequency: 'weekly', startDate: '2026-05-04' }); });
  expect(useFinanceStore.getState().budgets[0]).toMatchObject({ frequency: 'weekly', carryForward: 0 });
});
