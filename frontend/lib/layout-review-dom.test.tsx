// The nine fixes of #1033, checked on the real pages: what each one shows, and
// what a click sends to the server.

import { test, expect, beforeAll, afterAll, afterEach, mock, setSystemTime } from 'bun:test';
import { Window } from 'happy-dom';
import * as React from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import en from '@/messages/en.json';

mock.module('@base-ui/utils/useIsoLayoutEffect', () => ({
  useIsoLayoutEffect: React.useLayoutEffect,
}));

let win: Window;
let createRoot: typeof import('react-dom/client').createRoot;
let useFinanceStore: typeof import('@/lib/store').useFinanceStore;
let Providers: (props: { children: React.ReactNode }) => React.ReactNode;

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
  ({ useFinanceStore } = await import('@/lib/store'));
  const { LedgerProvider } = await import('@/components/ledger-provider');
  const { MerchantPickerDialogProvider } = await import('@/components/merchant-picker-dialog');
  const { TransactionDialogProvider } = await import('@/components/transaction-dialog');
  const { CommandPaletteProvider } = await import('@/components/command-palette');
  const { markHydrated } = await import('@/components/use-hydrated');
  markHydrated();
  Providers = function Providers({ children }) {
    return (
      <LedgerProvider>
        <MerchantPickerDialogProvider>
          <TransactionDialogProvider>
            <CommandPaletteProvider>{children}</CommandPaletteProvider>
          </TransactionDialogProvider>
        </MerchantPickerDialogProvider>
      </LedgerProvider>
    );
  };
});

const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLElement | null = null;

async function flush(ms = 20) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

const router = { push() {}, replace() {}, back() {}, forward() {}, refresh() {}, prefetch() {} };

async function render(element: React.ReactElement, params: Record<string, string> = {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await show(element, params);
  return container;
}

/** Draw into the current root: again with other route params, the page keeps its state. */
async function show(element: React.ReactElement, params: Record<string, string> = {}) {
  await act(async () => {
    root!.render(
      <AppRouterContext.Provider value={router as never}>
        <PathParamsContext.Provider value={params}>
          <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
            <Providers>{element}</Providers>
          </NextIntlClientProvider>
        </PathParamsContext.Provider>
      </AppRouterContext.Provider>,
    );
  });
  await flush();
}

/** One USD ledger with two accounts; each test adds what it is about. */
function setupStore(over: Record<string, unknown>) {
  previousState = useFinanceStore.getState();
  const account = (id: string, name: string) => ({
    id, ledgerId: 'personal', name, currency: 'USD', type: 'checking', color: null, groupId: null,
    balance: 100, openingBalance: 0, openingBalanceBase: 0, isActive: true, includeInNetWorth: 1, sortOrder: 0,
  });
  useFinanceStore.setState({
    counterparties: [],
    categories: [{ id: 'food', ledgerId: 'personal', parentId: null, name: 'Food', type: 'expense' }],
    accounts: [account('chk', 'Checking'), account('sav', 'Savings')],
    ledgers: [{ id: 'personal', name: 'Personal', base: 'USD', isDefault: 1, color: null, tagline: null, accounts: 2, txns: 0 }],
    transactions: [],
    scheduled: [],
    scheduledSkips: {},
    exchangeRates: [],
    ...over,
  } as never);
}

const txn = (id: string, over: Record<string, unknown> = {}) => ({
  id, entryId: `e-${id}`, merchant: id, category: 'food', amount: -12, nativeAmount: -12, currency: 'USD',
  account: 'chk', date: '2026-05-20', pending: false, kind: 'expense', ledgerId: 'personal', ...over,
});

const template = (id: string, over: Record<string, unknown> = {}) => ({
  id, ledgerId: 'personal', name: id, type: 'expense', amount: 50, frequency: 'monthly', dayOfMonth: 10,
  accountId: 'chk', account: 'Checking', autoPost: 0, nextRun: '', lastRun: '', startDate: '2026-01-10', ...over,
});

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
  setSystemTime();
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

const bodies = () => calls.map((c) => JSON.parse(String(c.init?.body)));
/** The smallest scheduled card holding `name`. */
function cardOf(el: HTMLElement, name: string): HTMLElement {
  const card = ([...el.querySelectorAll('.bg-card')] as HTMLElement[]).find((c) => c.querySelector('.text-sm.font-medium')?.textContent === name);
  if (!card) throw new Error(`no card for ${name}`);
  return card;
}

test('Pending: the button counts and confirms only what is due, a transfer once', async () => {
  setSystemTime(new Date('2026-05-25T12:00:00'));
  const { default: PendingPage } = await import('@/app/(main)/pending/page');
  setupStore({
    transactions: [
      txn('Lunch', { date: '2026-05-24', pending: true, pendingKind: 'due' }),
      // Written for the future; its day has come and the cached kind is stale.
      txn('Gym', { date: '2026-05-25', pending: true, pendingKind: 'upcoming' }),
      txn('out', { date: '2026-05-23', pending: true, kind: 'transfer', entryId: 'e-tr', category: null }),
      txn('in', { date: '2026-05-23', pending: true, kind: 'transfer', entryId: 'e-tr', category: null, account: 'sav', amount: 12, nativeAmount: 12 }),
      txn('Rent', { date: '2026-06-01', pending: true, pendingKind: 'upcoming' }),
    ],
  });
  const el = await render(<PendingPage />);
  expect(el.textContent).toContain('4 items');
  await click(buttonByText(el, 'Confirm due (3)'));

  expect(bodies()).toEqual([{ action: 'confirmAllPending', args: { ledgerId: 'personal', dueAsOf: '2026-05-25' } }]);
  expect(useFinanceStore.getState().transactions.filter((t) => t.pending).map((t) => t.id)).toEqual(['Rent']);
  // The future row is still listed and has its own Confirm; the bulk one has nothing left.
  expect(el.textContent).toContain('Rent');
  expect(buttonByText(el, 'Confirm due (0)').disabled).toBe(true);
});

test('Account: the whole history is reachable, a page at a time', async () => {
  const { default: AccountPage } = await import('@/app/(main)/accounts/[id]/page');
  setupStore({ transactions: Array.from({ length: 120 }, (_, i) => txn(`shop-${i}`)) });
  const el = await render(<AccountPage />, { id: 'chk' });
  const shown = () => ([...el.querySelectorAll('button')] as HTMLButtonElement[]).filter((b) => b.textContent?.includes('shop-')).length;

  expect(shown()).toBe(50);
  await click(buttonByText(el, 'Show more (70 left)'));
  expect(shown()).toBe(100);
  await click(buttonByText(el, 'Show more (20 left)'));
  expect(shown()).toBe(120);
  expect(el.textContent).not.toContain('Show more');
});

test('Account: another account starts from its first page again', async () => {
  const { default: AccountPage } = await import('@/app/(main)/accounts/[id]/page');
  setupStore({
    transactions: [
      ...Array.from({ length: 120 }, (_, i) => txn(`shop-${i}`)),
      ...Array.from({ length: 120 }, (_, i) => txn(`saved-${i}`, { account: 'sav' })),
    ],
  });
  const el = await render(<AccountPage />, { id: 'chk' });
  await click(buttonByText(el, 'Show more (70 left)'));
  expect(el.textContent).toContain('Show more (20 left)');

  await show(<AccountPage />, { id: 'sav' });
  expect(el.textContent).toContain('saved-0');
  expect(el.textContent).toContain('Show more (70 left)');
});

test('Activity: a pending row whose day has come is under Pending, whatever its cached kind says', async () => {
  setSystemTime(new Date('2026-05-25T12:00:00'));
  const { default: ActivityPage } = await import('@/app/(main)/activity/page');
  const { I18nProvider } = await import('@/components/i18n-provider');
  setupStore({ transactions: [txn('Gym', { date: '2026-05-25', pending: true, pendingKind: 'upcoming' })] });
  const el = await render(<I18nProvider><ActivityPage /></I18nProvider>);
  expect(el.textContent).toContain('Gym');
  expect(el.textContent).toContain(en.badges.pending);
  expect(el.textContent).not.toContain(en.badges.upcoming);
});

test('Account: reconcile mode shows every row at once', async () => {
  const { default: AccountPage } = await import('@/app/(main)/accounts/[id]/page');
  setupStore({ transactions: Array.from({ length: 60 }, (_, i) => txn(`shop-${i}`)) });
  const el = await render(<AccountPage />, { id: 'chk' });
  await click(buttonByText(el, en.accounts.detail.reconcile));
  expect(el.querySelectorAll('button[aria-pressed="false"]').length).toBeGreaterThanOrEqual(60);
  expect(el.textContent).toContain('shop-59');
  expect(el.textContent).not.toContain('Show more');
});

test('Account: no invented sync facts and no dead Filter label', async () => {
  const { default: AccountPage } = await import('@/app/(main)/accounts/[id]/page');
  setupStore({ transactions: [txn('shop')] });
  const el = await render(<AccountPage />, { id: 'chk' });
  await click(el.querySelector(`[aria-label="${en.accounts.detail.detailsAria}"]`)!);
  const text = document.body.textContent!;
  expect(text).toContain(en.accounts.detail.detailsDialog.title);
  for (const gone of ['Last sync', '2 min ago', 'Linked since', 'Auto-categorize', 'Filter']) expect(text).not.toContain(gone);
  expect(text).toContain(en.accounts.detail.details.currency);
});

test('Scheduled: the type gives the sign and colour, and no amount reads Variable', async () => {
  setSystemTime(new Date('2026-05-05T12:00:00'));
  const { default: ScheduledPage } = await import('@/app/(main)/scheduled/page');
  setupStore({
    scheduled: [
      template('Rent'),
      template('Salary', { type: 'income' }),
      template('Save', { type: 'transfer', accountId: 'sav', fromAccountId: 'chk' }),
      template('Power', { amount: null }),
    ],
  });
  const el = await render(<ScheduledPage />);
  const amount = (name: string) => cardOf(el, name).querySelector('.tabular-nums.font-medium') as HTMLElement | null;
  expect(amount('Rent')!.textContent).toBe('−$50.00');
  expect(amount('Rent')!.className).toContain('text-negative');
  expect(amount('Salary')!.textContent).toBe('+$50.00');
  expect(amount('Salary')!.className).toContain('text-success');
  expect(amount('Save')!.textContent).toBe('$50.00');
  expect(amount('Save')!.className).toContain('text-chart-4');
  expect(cardOf(el, 'Power').textContent).toContain('Variable');
  expect(cardOf(el, 'Power').textContent).not.toContain('0.00');
});

test('Scheduled: a skipped date keeps its row marked Skipped, loses its dot, and can be un-skipped', async () => {
  setSystemTime(new Date('2026-05-05T12:00:00'));
  const { default: ScheduledPage } = await import('@/app/(main)/scheduled/page');
  setupStore({
    scheduled: [template('Rent'), template('Gym', { dayOfMonth: 12, startDate: '2026-01-12' })],
    scheduledSkips: { Rent: ['2026-05-10'] },
  });
  const el = await render(<ScheduledPage />);
  const day = (n: number) => el.querySelector(`[aria-label="May ${n}"]`) as HTMLElement;
  const dots = (n: number) => day(n).querySelectorAll('.rounded-full').length;
  expect(dots(10)).toBe(0);
  expect(dots(12)).toBe(1);
  expect(cardOf(el, 'Gym').textContent).toContain('Upcoming');

  await click(day(10));
  const card = cardOf(el, 'Rent');
  expect(card.textContent).toContain('Skipped');
  expect(card.textContent).not.toContain('Upcoming');
  expect(card.querySelector('.line-through')!.textContent).toBe('−$50.00');

  // The row opens the detail dialog, where the skip is undone as before.
  await click(card.querySelector('button')!);
  await click(buttonByText(document.body, en.scheduled.detail.unskip));
  expect(bodies().at(-1)).toMatchObject({ action: 'unskipScheduledOccurrence', args: { templateId: 'Rent' } });
  expect(cardOf(el, 'Rent').textContent).toContain('Upcoming');
  expect(dots(10)).toBe(1);
});

/** A weekly item on the Mondays of May 2026 (4, 11, 18, 25), with some skipped. */
async function renderWeekly(skipped: string[]) {
  setSystemTime(new Date('2026-05-02T12:00:00'));
  const { default: ScheduledPage } = await import('@/app/(main)/scheduled/page');
  setupStore({
    scheduled: [template('Class', { frequency: 'weekly', weekDay: 1, startDate: '2026-05-04' })],
    scheduledSkips: { Class: skipped },
  });
  return render(<ScheduledPage />);
}
const badges = (el: HTMLElement) =>
  ([...el.querySelectorAll('.bg-card .uppercase')] as HTMLElement[])
    .map((n) => n.textContent!)
    .filter((s) => s === en.badges.skipped || s === en.badges.upcoming);

test('Scheduled: a weekly item with one date skipped speaks for its next date, not as skipped', async () => {
  const el = await renderWeekly(['2026-05-04']);
  expect(badges(el)).toEqual(['Upcoming']);
  expect(cardOf(el, 'Class').textContent).toContain('weekly11'); // the day it speaks for
  expect(el.querySelector('.line-through')).toBeNull();
});

test('Scheduled: a weekly item reads Skipped once every date in the month is', async () => {
  const el = await renderWeekly(['2026-05-04', '2026-05-11', '2026-05-18', '2026-05-25']);
  expect(badges(el)).toEqual(['Skipped']);
  expect(el.querySelector('.line-through')!.textContent).toBe('−$50.00');
});

test('Scheduled: a selected skipped day reads Skipped, and each later date has its own row', async () => {
  const errors: string[] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };
  try {
    const el = await renderWeekly(['2026-05-04', '2026-05-18']);
    await click(el.querySelector('[aria-label="May 4"]')!);
    expect(badges(el)).toEqual(['Skipped', 'Upcoming', 'Skipped', 'Upcoming']); // 4, then 11, 18, 25
    expect(errors.filter((e) => e.includes('same key'))).toEqual([]);
  } finally {
    console.error = consoleError;
  }
});

test('Forms: the Note field has a note icon, not the wallet', async () => {
  const { AddExpenseForm } = await import('@/components/add-expense-form');
  const { EditTransactionForm } = await import('@/components/edit-transaction-form');
  setupStore({ transactions: [txn('t-1')] });
  const el = await render(<><AddExpenseForm /><EditTransactionForm txId="t-1" /></>);
  const rows = ([...el.querySelectorAll('.border-b')] as HTMLElement[]).filter((r) => r.textContent?.trim() === 'Note');
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.querySelector('svg')!.getAttribute('class')).toContain('lucide-notebook-pen');
  }
});

test('Merchants: each row counts its real transactions', async () => {
  const { default: MerchantsPage } = await import('@/app/(main)/merchants/page');
  setupStore({
    counterparties: [
      { id: 'mine', name: 'Corner Shop', verified: true },
      { id: 'cp-02', name: 'Grab', verified: true }, // a demo id, whose demo count must not show
    ],
    transactions: [
      txn('a', { counterpartyId: 'mine' }),
      txn('b', { counterpartyId: 'mine', ledgerId: 'family' }),
      txn('c1', { counterpartyId: 'mine', entryId: 'e-c' }),
      txn('c2', { counterpartyId: 'mine', entryId: 'e-c', account: 'sav' }),
    ],
  });
  const el = await render(<MerchantsPage />);
  expect(([...el.querySelectorAll('.font-mono.text-\\[11px\\]')] as HTMLElement[]).map((n) => n.textContent)).toEqual(['3×', '0×']);
});

test('Transfer details: plain labels, no column names or internal id row', async () => {
  const { default: TransferPage } = await import('@/app/(main)/transfers/[id]/page');
  const leg = { kind: 'transfer', category: null, transferGroupId: 'tg-1', entryId: 'tg-1' };
  setupStore({
    transactions: [txn('out', leg), txn('in', { ...leg, account: 'sav', amount: 12, nativeAmount: 12 })],
  });
  const el = await render(<TransferPage />, { id: 'tg-1' });
  for (const label of ['Base amount', 'Exchange rate', 'From currency', 'To currency', 'Time', 'Note']) expect(el.textContent).toContain(label);
  expect(el.textContent).not.toMatch(/[a-z]+_[a-z]+/);
});

test('Exchange rates: deleting asks first, naming the currency and date', async () => {
  const { ExchangeRates } = await import('@/components/exchange-rates');
  setupStore({ exchangeRates: [{ date: '2026-05-13', currency: 'JPY', rate: 0.0064, source: 'manual' }] });
  const el = await render(<ExchangeRates />);
  await click(el.querySelector('button[aria-expanded]')!);
  const trash = () => el.querySelector('[aria-label="Delete latest JPY rate"]')!;

  await click(trash());
  const dialog = () => document.body.querySelector('[role="dialog"]') as HTMLElement;
  expect(dialog().textContent).toContain('JPY');
  expect(dialog().textContent).toContain('2026-05-13');
  expect(calls).toHaveLength(0);
  await click(buttonByText(dialog(), 'Cancel'));
  await flush(60);
  expect(calls).toHaveLength(0);
  expect(useFinanceStore.getState().exchangeRates).toHaveLength(1);

  await click(trash());
  await click(buttonByText(dialog(), 'Delete'));
  expect(bodies()).toEqual([{ action: 'deleteExchangeRate', args: { date: '2026-05-13', currency: 'JPY' } }]);
});
