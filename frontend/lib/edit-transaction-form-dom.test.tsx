// The edit-transaction form opens a foreign-currency row in that row's own
// currency — ¥3820 on a USD card reads ¥3820 and saves currency JPY, not
// $3820 — and switching to an account in another currency converts the figure.

import { test, expect, beforeAll, afterAll, afterEach } from 'bun:test';
import { Window } from 'happy-dom';
import * as React from 'react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/messages/en.json';

let win: Window;
let createRoot: typeof import('react-dom/client').createRoot;
let EditTransactionForm: typeof import('@/components/edit-transaction-form').EditTransactionForm;
let MerchantPickerDialogProvider: typeof import('@/components/merchant-picker-dialog').MerchantPickerDialogProvider;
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
  ({ EditTransactionForm } = await import('@/components/edit-transaction-form'));
  ({ MerchantPickerDialogProvider } = await import('@/components/merchant-picker-dialog'));
  ({ useFinanceStore } = await import('@/lib/store'));
});

const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLElement | null = null;

async function flush(ms = 30) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function wrap(node: React.ReactNode) {
  return (
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <MerchantPickerDialogProvider>{node}</MerchantPickerDialogProvider>
    </NextIntlClientProvider>
  );
}

async function render(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(wrap(element));
  });
  await flush();
  return container;
}

function setupStore() {
  previousState = useFinanceStore.getState();
  useFinanceStore.setState({
    transactions: [{
      id: 't-1', merchant: 'Yodobashi Camera', category: 'shop', amount: -24.83,
      nativeAmount: -3820, currency: 'JPY', account: 'cc', date: '2026-05-13',
      time: '16:20', note: 'Earbuds · rate locked at import', pending: false,
      kind: 'expense', ledgerId: 'personal',
    }],
    accounts: [
      { id: 'cc', ledgerId: 'personal', name: 'Amex Gold', currency: 'USD', type: 'credit', color: null, groupId: null },
      { id: 'eur1', ledgerId: 'personal', name: 'Euro Wallet', currency: 'EUR', type: 'cash', color: null, groupId: null },
    ],
    categories: [
      { id: 'shop', ledgerId: 'personal', parentId: null, name: 'Shopping', kind: 'expense' },
      { id: 'food', ledgerId: 'personal', parentId: null, name: 'Food', kind: 'expense' },
    ],
    counterparties: [],
    ledgers: [{ id: 'personal', name: 'Personal', base: 'USD', isDefault: 1, color: null, tagline: null, accounts: 2, txns: 1 }],
    exchangeRates: [
      { date: '2026-05-13', currency: 'JPY', rate: 0.0065, source: 'ECB' },
      { date: '2026-05-13', currency: 'EUR', rate: 1.0872, source: 'ECB' },
    ],
  } as never);
}

function buttonByText(rootEl: HTMLElement, text: string): HTMLButtonElement {
  const buttons = [...rootEl.querySelectorAll('button')] as HTMLButtonElement[];
  const found = buttons.find((b) => b.textContent?.includes(text));
  if (!found) throw new Error(`no button containing "${text}": ${buttons.map((b) => b.textContent).join(' | ')}`);
  return found;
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


async function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    if (setter) setter.call(el, value); else el.value = value;
    el.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
  });
  await flush();
}

test('a foreign-currency row opens in its own currency and saves that native figure', async () => {
  setupStore();
  const el = await render(<EditTransactionForm txId="t-1" />);
  const amount = el.querySelector('input[aria-label="Amount"]') as HTMLInputElement | null;
  expect(amount).toBeTruthy();
  // ¥3820 in JPY, not $3820.
  expect(amount!.value).toBe('3820');
  expect(el.textContent).toContain('¥');
  expect(el.textContent).toContain('JPY');

  await click(buttonByText(el, en.editTxnForm.save));
  await flush(60);
  expect(calls).toHaveLength(1);
  const body = JSON.parse(String(calls[0]!.init?.body));
  expect(body.action).toBe('updateTransaction');
  expect(body.args.patch.currency).toBe('JPY');
  expect(body.args.patch.amount).toBe(-3820);
  expect(body.args.patch.nativeAmount).toBe(-3820);
});

test('an adjustment form hides Category and omits it from the patch', async () => {
  setupStore();
  const txs = useFinanceStore.getState().transactions;
  useFinanceStore.setState({
    transactions: [{ ...txs[0]!, kind: 'adjustment', category: null, merchant: 'Balance adjustment' }],
  } as never);
  const el = await render(<EditTransactionForm txId="t-1" />);
  expect(el.textContent).not.toContain(en.editTxnForm.category);
  await click(buttonByText(el, en.editTxnForm.save));
  await flush(60);
  expect(calls).toHaveLength(1);
  const body = JSON.parse(String(calls[0]!.init?.body));
  expect(body.action).toBe('updateTransaction');
  expect('category' in body.args.patch).toBe(false);
});

test('the Pending toggle saves status=pending, not a pending flag', async () => {
  setupStore();
  const el = await render(<EditTransactionForm txId="t-1" />);
  await click(buttonByText(el, en.editTxnForm.statusPending));
  await click(buttonByText(el, en.editTxnForm.save));
  await flush(60);
  expect(calls).toHaveLength(1);
  const body = JSON.parse(String(calls[0]!.init?.body));
  expect(body.action).toBe('updateTransaction');
  expect(body.args.patch.status).toBe('pending');
  expect('pending' in body.args.patch).toBe(false);
});

test('clearing note and time sends null so the server clears them', async () => {
  setupStore();
  const el = await render(<EditTransactionForm txId="t-1" />);
  const note = el.querySelector(`input[aria-label="${en.editTxnForm.noteAria}"]`) as HTMLInputElement;
  const time = el.querySelector(`input[aria-label="${en.editTxnForm.timeAria}"]`) as HTMLInputElement;
  expect(note.value).toBe('Earbuds · rate locked at import');
  expect(time.value).toBe('16:20');
  await setInputValue(note, '');
  await setInputValue(time, '');
  await click(buttonByText(el, en.editTxnForm.save));
  await flush(60);
  expect(calls).toHaveLength(1);
  const body = JSON.parse(String(calls[0]!.init?.body));
  expect(body.args.patch.note).toBeNull();
  expect(body.args.patch.time).toBeNull();
});
