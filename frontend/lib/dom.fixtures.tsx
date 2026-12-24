// A real DOM and the app's providers for tests that render whole components:
//
//   const dom = setupDom();
//   const el = await dom.render(<TransactionRow tx={…} />);
//
// `setupDom` installs happy-dom before the file's tests and puts every global back
// after them, so files that share a Bun process don't see each other.

import { afterAll, afterEach, beforeAll, mock } from 'bun:test';
import { Window } from 'happy-dom';
import * as React from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathParamsContext, PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import en from '@/shared/messages/en.json';
import { useRateUpdates } from '@/components/use-rate-updates';
import { _forgetRequestsForTests } from './api-client';
import { asFinch, finchAnswer } from './answer.fixtures';
import { _resetStampsForTests } from './store/hydrate';
import { useReach } from './reach';
import { useOutdated } from '@/lib/outdated';
import type { Tx } from '@/shared/types/transactions';

mock.module('@base-ui/utils/useIsoLayoutEffect', () => ({ useIsoLayoutEffect: React.useLayoutEffect }));

const GLOBALS = [
  'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'SVGElement', 'Event', 'CustomEvent',
  'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'FocusEvent', 'InputEvent', 'StorageEvent', 'MutationObserver',
  'ResizeObserver', 'DOMRect',
] as const;

const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;

type ServerStub = (path: string, init?: RequestInit) => Promise<Response | undefined> | Response | undefined;

export interface RenderOptions {
  pathname?: string;
  params?: Record<string, string>;
}

export function setupDom() {
  const previous = new Map<string, PropertyDescriptor | undefined>();
  let win: Window;
  let createRoot: typeof import('react-dom/client').createRoot;
  let store: typeof import('@/lib/store').useFinanceStore;
  let Providers: (props: { children: React.ReactNode }) => React.ReactNode;
  let savedState: ReturnType<typeof store.getState> | null = null;
  let root: ReturnType<typeof createRoot> | null = null;
  const calls: { action?: string; args?: Record<string, unknown> }[] = [];
  let refusal: string | null = null;
  let answer: object = { backups: [] };
  let server: ServerStub | null = null;
  const visits: string[] = [];
  /** The browser's history, and where in it the page is. */
  const entries: { state: unknown; url: string }[] = [{ state: null, url: '/' }];
  let at = 0;
  /** A navigation on its way. As in Next.js it takes longer than a drawing, and going back
   *  meanwhile drops it. */
  let going: ReturnType<typeof setTimeout> | undefined;
  const go = (href: string, how: 'pushState' | 'replaceState') => {
    visits.push(href);
    clearTimeout(going);
    going = setTimeout(() => win.history[how](null, '', href), 50);
  };

  const define = (key: string, value: unknown) => {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };

  beforeAll(async () => {
    win = new Window({ url: 'http://localhost/' });
    define('window', win);
    define('document', win.document);
    define('navigator', win.navigator);
    define('localStorage', win.localStorage);
    for (const key of GLOBALS) define(key, win[key]);
    // happy-dom's own history doesn't go back.
    Object.defineProperty(win, 'history', { configurable: true, value: {
      get state() { return entries[at].state; },
      get length() { return entries.length; },
      pushState(state: unknown, _: string, url = entries[at].url) { entries.splice(++at, entries.length, { state, url }); },
      replaceState(state: unknown, _: string, url = entries[at].url) { entries[at] = { state, url }; },
      back() {
        setTimeout(() => {
          if (at === 0) return; // the page would be gone
          at -= 1;
          clearTimeout(going);
          win.dispatchEvent(new win.Event('popstate'));
        });
      },
    } });
    define('getComputedStyle', win.getComputedStyle.bind(win));
    define('requestAnimationFrame', win.requestAnimationFrame.bind(win));
    define('cancelAnimationFrame', win.cancelAnimationFrame.bind(win));
    define('IS_REACT_ACT_ENVIRONMENT', true);
    // Nothing reaches a server. Writes are recorded; a read finds nothing.
    define('fetch', async (url: unknown, init?: RequestInit) => {
      if (typeof init?.body === 'string') calls.push(JSON.parse(init.body));
      const served = await server?.(String(url).replace(/^.*\/api\//, ''), init);
      if (served) return asFinch(served);
      if (init?.body && refusal) return finchAnswer(JSON.stringify({ error: { code: refusal, params: {}, message: refusal } }), { status: 400 });
      return finchAnswer(JSON.stringify(answer), { status: 200 });
    });

    ({ createRoot } = await import('react-dom/client'));
    ({ useFinanceStore: store } = await import('@/lib/store'));
    const { LedgerProvider } = await import('@/components/ledger-provider');
    const { MerchantPickerDialogProvider } = await import('@/components/merchant-picker-dialog');
    const { TransactionDialogProvider } = await import('@/components/transaction-dialog');
    const { AddExpenseDialogProvider } = await import('@/components/add-expense-dialog');
    const { CommandPaletteProvider } = await import('@/components/command-palette');
    const { I18nProvider } = await import('@/components/i18n-provider');
    const { SqliteBackupProvider } = await import('@/components/sqlite-backup-provider');
    const { markHydrated } = await import('@/components/use-hydrated');
    markHydrated();
    Providers = function Providers({ children }) {
      return (
        <I18nProvider>
          <LedgerProvider>
            <SqliteBackupProvider>
              <MerchantPickerDialogProvider>
                <AddExpenseDialogProvider>
                  <TransactionDialogProvider>
                    <CommandPaletteProvider>{children}</CommandPaletteProvider>
                  </TransactionDialogProvider>
                </AddExpenseDialogProvider>
              </MerchantPickerDialogProvider>
            </SqliteBackupProvider>
          </LedgerProvider>
        </I18nProvider>
      );
    };
  });

  /** Take down what the test drew, before the next drawing or the test's end. */
  const unmount = () => {
    if (!root) return;
    const mounted = root;
    root = null;
    void act(() => mounted.unmount());
  };

  afterEach(async () => {
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 10));
    document.body.innerHTML = '';
    window.localStorage.clear();
    window.sessionStorage.clear();
    document.documentElement.removeAttribute('data-sidebar');
    if (savedState) store.setState(savedState, true);
    // Kept outside that store, and as long: what one file's fetch said is not the next one's.
    useRateUpdates.setState(useRateUpdates.getInitialState(), true);
    useOutdated.setState(useOutdated.getInitialState(), true);
    _forgetRequestsForTests();
    _resetStampsForTests();
    useReach.getState().back();
    useReach.getState().sound();
    savedState = null;
    calls.length = 0;
    refusal = null;
    answer = { backups: [] };
    server = null;
    clearTimeout(going);
    visits.length = 0;
  });

  afterAll(() => {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  });

  const draw = async (element: React.ReactElement, { pathname = '/', params = {} }: RenderOptions = {}) => {
    await act(async () => {
      root!.render(
        <AppRouterContext.Provider value={router as never}>
          <PathnameContext.Provider value={pathname}>
            <PathParamsContext.Provider value={params}>
              {/* Outside the app's I18nProvider only so a missing one can't hide. */}
              <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
                <Providers>{element}</Providers>
              </NextIntlClientProvider>
            </PathParamsContext.Provider>
          </PathnameContext.Provider>
        </AppRouterContext.Provider>,
      );
    });
    await flush();
  };

  const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  const router = {
    push: (href: string) => go(href, 'pushState'),
    replace: (href: string) => go(href, 'replaceState'),
    back() {}, forward() {}, refresh() {}, prefetch() {},
  };

  return {
    /** Server actions sent since the test began. */
    calls,
    /** Have the server refuse every write with this error code; null to stop. */
    refuse(code: string | null) { refusal = code; },
    /** Have the server answer with this ledger state. */
    answer(state: object) { answer = state; },
    /** Answer requests yourself: `path` is what follows /api/. Return nothing for the
     *  default answer. It is finch's own unless it is a `ForeignAnswer`. Lasts for the test. */
    serve(stub: ServerStub) { server = stub; },
    /** Addresses the page went to by itself (router.push, router.replace). */
    visits,
    /** Wait until a navigation has arrived, or was dropped. */
    arrive: () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); }),
    /** The address the browser is at. `render` puts it at the page's own. */
    address: () => entries[at].url,
    /** One USD ledger, two accounts and a small category tree, plus `over`.
     *  Clears what was drawn, so a test can draw several times. */
    setStore(over: Record<string, unknown> = {}) {
      unmount();
      savedState ??= store.getState();
      const account = (id: string, name: string) => ({
        id, ledgerId: 'personal', name, currency: 'USD', type: 'savings', color: null, groupId: null, balance: 100,
        openingBalance: 0, openingBalanceBase: 0, isActive: true, includeInNetWorth: 1, sortOrder: 0,
      });
      store.setState({
        counterparties: [],
        categories: [
          { id: 'food', ledgerId: 'personal', parentId: null, name: 'Groceries', type: 'expense', icon: 'cart', color: '#31a773' },
          { id: 'veg', ledgerId: 'personal', parentId: 'food', name: 'Vegetables', type: 'expense', icon: null, color: null },
        ],
        accounts: [account('chk', 'Checking'), account('sav', 'Savings')],
        accountGroups: [],
        ledgers: [{ id: 'personal', name: 'Personal', base: 'USD', isDefault: 1, color: null, tagline: null, accounts: 2, txns: 0 }],
        transactions: [],
        scheduled: [],
        tags: [],
        ...over,
      } as never);
    },
    async render(element: React.ReactElement, options?: RenderOptions) {
      unmount();
      const container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
      clearTimeout(going);
      entries[at].url = options?.pathname ?? '/';
      await draw(element, options);
      return container as HTMLElement;
    },
    /** Draw again in the same place, at another address: what is open stays. */
    rerender: (element: React.ReactElement, options?: RenderOptions) => draw(element, options),
    /** Type into a field. */
    async type(el: Element, value: string) {
      const setter = Object.getOwnPropertyDescriptor((el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement : win.HTMLInputElement).prototype, 'value')!.set!;
      await act(async () => {
        setter.call(el, value);
        el.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
      });
      await flush();
    },
    async key(key: string, el: Element = document.activeElement ?? document.body, init: KeyboardEventInit = {}) {
      await act(async () => {
        el.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init } as never) as unknown as Event);
      });
      await flush();
    },
    /** Press the browser's Back button. */
    async back() {
      await act(async () => { win.history.back(); await new Promise((resolve) => setTimeout(resolve, 5)); });
      await flush();
    },
    flush,
    /** Press as a mouse does: down, up, click. For what listens to more than a click,
     *  such as a press beside a dialog. */
    async press(el: Element, detail = 1) {
      const at = { bubbles: true, cancelable: true, button: 0, detail } as const;
      await act(async () => {
        el.dispatchEvent(new win.PointerEvent('pointerdown', { ...at, pointerType: 'mouse' }) as unknown as Event);
        el.dispatchEvent(new win.MouseEvent('mousedown', at) as unknown as Event);
        el.dispatchEvent(new win.PointerEvent('pointerup', { ...at, pointerType: 'mouse' }) as unknown as Event);
        el.dispatchEvent(new win.MouseEvent('mouseup', at) as unknown as Event);
        el.dispatchEvent(new win.MouseEvent('click', at) as unknown as Event);
      });
      await flush();
    },
    async click(el: Element) {
      await act(async () => {
        el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }) as unknown as Event);
      });
      await flush();
    },
  };
}

/** Open a ⋯ menu by its trigger's name and press one of its items. */
export async function pressMenuItem(dom: ReturnType<typeof setupDom>, el: ParentNode, menu: string, item: string) {
  await dom.click(el.querySelector(`[aria-label="${menu}"]`)!);
  const found = [...document.querySelectorAll('[role^="menuitem"]')].find((i) => i.textContent === item);
  if (!found) throw new Error(`no menu item "${item}"`);
  await dom.click(found);
}

/** A row's second line as it reads: its parts in order, joined as they are drawn. */
export const detailsOf = (row: ParentNode | null): string =>
  [...(row?.querySelectorAll('[data-part]') ?? [])]
    .map((part) => {
      const copy = part.cloneNode(true) as Element;
      copy.querySelectorAll('[aria-hidden]').forEach((n) => n.remove());
      return copy.textContent;
    })
    .join(' · ');

/** A posted USD purchase; override what the test is about. */
export const makeTx = (over: Partial<Tx> = {}): Tx => ({
  id: 't1', entryId: `e-${over.id ?? 't1'}`, merchant: 'Target', category: 'food', amount: -58.2, nativeAmount: -58.2,
  currency: 'USD', account: 'chk', date: '2026-12-20', time: '12:00', pending: false, kind: 'expense', ledgerId: 'personal',
  accountLegCount: 1, ...over,
});
