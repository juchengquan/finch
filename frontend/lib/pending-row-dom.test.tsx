// What PendingRow actually sends when the user confirms: a typed name creates
// that merchant, and an ambiguous row links the candidate chip they clicked —
// not the top suggestion.

import { test, expect, beforeAll, afterAll, afterEach, mock } from 'bun:test';
import { Window } from 'happy-dom';
import * as React from 'react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/messages/en.json';

mock.module('@base-ui/utils/useIsoLayoutEffect', () => ({
  useIsoLayoutEffect: React.useLayoutEffect,
}));

let win: Window;
let createRoot: typeof import('react-dom/client').createRoot;
let PendingRow: typeof import('@/components/pending-row').PendingRow;
let PendingTransferRow: typeof import('@/components/pending-row').PendingTransferRow;
let LedgerProvider: typeof import('@/components/ledger-provider').LedgerProvider;
let MerchantPickerDialogProvider: typeof import('@/components/merchant-picker-dialog').MerchantPickerDialogProvider;
let TransactionDialogProvider: typeof import('@/components/transaction-dialog').TransactionDialogProvider;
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
  ({ PendingRow, PendingTransferRow } = await import('@/components/pending-row'));
  ({ LedgerProvider } = await import('@/components/ledger-provider'));
  ({ MerchantPickerDialogProvider } = await import('@/components/merchant-picker-dialog'));
  ({ TransactionDialogProvider } = await import('@/components/transaction-dialog'));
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
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <LedgerProvider>
        <MerchantPickerDialogProvider>
          <TransactionDialogProvider>{node}</TransactionDialogProvider>
        </MerchantPickerDialogProvider>
      </LedgerProvider>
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

function setupStore(counterparties: { id: string; name: string; verified: boolean }[], merchant: string) {
  previousState = useFinanceStore.getState();
  useFinanceStore.setState({
    counterparties: counterparties.map((c) => ({
      id: c.id, name: c.name, verified: c.verified,
    })) as never,
    categories: [{ id: 'food', ledgerId: 'personal', parentId: null, name: 'Food', kind: 'expense' }] as never,
    accounts: [{ id: 'chk', ledgerId: 'personal', name: 'Checking', currency: 'USD', type: 'checking', color: null, groupId: null }] as never,
    ledgers: [{ id: 'personal', name: 'Personal', base: 'USD', isDefault: 1, color: null, tagline: null, accounts: 1, txns: 1 }] as never,
    transactions: [{
      id: 't-1', merchant, category: 'food', amount: -12, nativeAmount: -12, currency: 'USD',
      account: 'chk', date: '2026-05-25', pending: true, kind: 'expense', ledgerId: 'personal',
      counterpartyId: undefined,
    }] as never,
  } as never);
}

function tx() {
  return useFinanceStore.getState().transactions[0]!;
}

async function click(el: Element) {
  const pointerDown = new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
  await act(async () => {
    el.dispatchEvent(pointerDown as unknown as Event);
  });
  const pointerUp = new win.PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0 });
  const mouseDown = new win.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
  const mouseUp = new win.MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 });
  const clickEv = new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  await act(async () => {
    el.dispatchEvent(mouseDown as unknown as Event);
    el.dispatchEvent(mouseUp as unknown as Event);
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

function buttonByText(rootEl: HTMLElement, text: string): HTMLButtonElement {
  const buttons = [...rootEl.querySelectorAll('button')] as HTMLButtonElement[];
  const found = buttons.find((b) => b.textContent?.includes(text));
  if (!found) throw new Error(`no button containing "${text}": ${buttons.map((b) => b.textContent).join(' | ')}`);
  return found;
}

test('clicking an ambiguous candidate confirms with that candidate, not the top suggestion', async () => {
  setupStore(
    [
      { id: 'cp-1', name: 'Starbucks Suntec', verified: true },
      { id: 'cp-2', name: 'Starbucks MB', verified: true },
    ],
    'STARBUCKS',
  );
  const el = await render(<PendingRow tx={tx()} />);
  // Both candidates are offered as chips; the second one is clicked.
  const chips = [...el.querySelectorAll('button[aria-pressed]')] as HTMLButtonElement[];
  expect(chips.length).toBeGreaterThanOrEqual(2);
  const second = chips.find((b) => b.textContent?.includes('Starbucks MB'))!;
  expect(second).toBeTruthy();
  await click(second);
  // The clicked candidate is now the row's shown resolution.
  expect(el.textContent).toContain('Starbucks MB');
  await click(buttonByText(el, en.pendingRow.confirm.default));
  await flush();
  expect(calls).toHaveLength(1);
  const body = JSON.parse(String(calls[0]!.init?.body));
  expect(body.action).toBe('confirmPendingWithMerchant');
  expect(body.args.counterpartyId).toBe('cp-2');
  expect(body.args.newCounterpartyName).toBeNull();
});

test('a no-match row confirms with the name the user typed', async () => {
  setupStore([], 'BLUE BOTTLE COFFEE #42');
  const el = await render(<PendingRow tx={tx()} />);
  const input = el.querySelector('input[aria-label]') as HTMLInputElement | null;
  expect(input).toBeTruthy();
  const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(input, 'My Corner Shop');
    input!.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
  });
  await flush();
  await click(buttonByText(el, en.pendingRow.confirm.create));
  await flush();
  expect(calls).toHaveLength(1);
  const body = JSON.parse(String(calls[0]!.init?.body));
  expect(body.action).toBe('confirmPendingWithMerchant');
  expect(body.args.counterpartyId).toBeNull();
  expect(body.args.newCounterpartyName).toBe('My Corner Shop');
});

test('picking a non-candidate merchant through Other shows it and confirms with it', async () => {
  setupStore(
    [
      { id: 'cp-1', name: 'Starbucks Suntec', verified: true },
      { id: 'cp-2', name: 'Starbucks MB', verified: true },
      { id: 'cp-3', name: 'Starbucks ION', verified: true },
      { id: 'cp-4', name: 'Starbucks Jewel', verified: true },
    ],
    'STARBUCKS',
  );
  const el = await render(<PendingRow tx={tx()} />);
  // The top 3 are candidate chips; the 4th is reached through Other….
  expect(el.textContent).not.toContain('Starbucks Jewel');
  await click(buttonByText(el, en.pendingRow.other));
  await flush(60);
  const options = [...document.body.querySelectorAll('button')] as HTMLButtonElement[];
  const other = options.find((b) => b.textContent?.includes('Starbucks Jewel'));
  expect(other).toBeTruthy();
  await click(other!);
  await flush(60);
  // The chosen merchant is visible as the row's resolution chip.
  expect(el.textContent).toContain('Starbucks Jewel');
  await click(buttonByText(el, en.pendingRow.confirm.default));
  await flush();
  expect(calls).toHaveLength(1);
  const body = JSON.parse(String(calls[0]!.init?.body));
  expect(body.action).toBe('confirmPendingWithMerchant');
  expect(body.args.counterpartyId).toBe('cp-4');
});


test('a pending transfer shows both accounts and confirms with a plain status flip', async () => {
  previousState = useFinanceStore.getState();
  useFinanceStore.setState({
    counterparties: [],
    categories: [{ id: 'food', ledgerId: 'personal', parentId: null, name: 'Food', kind: 'expense' }] as never,
    accounts: [
      { id: 'chk', ledgerId: 'personal', name: 'Checking', currency: 'USD', type: 'checking', color: null, groupId: null },
      { id: 'sav', ledgerId: 'personal', name: 'Savings', currency: 'USD', type: 'savings', color: null, groupId: null },
    ] as never,
    ledgers: [{ id: 'personal', name: 'Personal', base: 'USD', isDefault: 1, color: null, tagline: null, accounts: 2, txns: 1 }] as never,
    transactions: [
      {
        id: 'p-out', merchant: 'Transfer to Savings', category: null, amount: -50, nativeAmount: -50,
        currency: 'USD', account: 'chk', date: '2026-05-25', pending: true, kind: 'transfer',
        ledgerId: 'personal', entryId: 'e-xfer', transferGroupId: 'e-xfer', accountLegCount: 2,
      },
      {
        id: 'p-in', merchant: 'Transfer from Checking', category: null, amount: 50, nativeAmount: 50,
        currency: 'USD', account: 'sav', date: '2026-05-25', pending: true, kind: 'transfer',
        ledgerId: 'personal', entryId: 'e-xfer', transferGroupId: 'e-xfer', accountLegCount: 2,
      },
    ] as never,
  } as never);
  const legs = useFinanceStore.getState().transactions;
  const el = await render(<PendingTransferRow legs={legs} />);
  expect(el.textContent).toContain('Checking');
  expect(el.textContent).toContain('Savings');
  expect(el.textContent).not.toContain(en.pendingRow.merchantLabel);
  expect(el.querySelector('input')).toBeNull();
  await click(buttonByText(el, en.pendingRow.confirm.default));
  await flush(60);
  expect(calls).toHaveLength(1);
  const body = JSON.parse(String(calls[0]!.init?.body));
  expect(body.action).toBe('confirmTransaction');
  expect(body.args).toEqual({ id: 'p-out' });
  expect(useFinanceStore.getState().transactions.every((t) => !t.pending)).toBe(true);
});
