// While no ledger has arrived (components/use-hydrated.ts): every page keeps its placeholders,
// says nothing about a ledger, and has no way to add to one.

import { afterEach, expect, spyOn, test } from 'bun:test';
import path from 'node:path';
import { act, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { _resetHydratedForTests, markHydrated } from '@/components/use-hydrated';
import en from '@/shared/messages/en.json';
import { useReach } from './reach';
import { ForeignAnswer } from './answer.fixtures';
import { makeTx, setupDom } from './dom.fixtures';

const dom = setupDom();
const consoleError = console.error;
afterEach(() => { console.error = consoleError; markHydrated(); });

const ROOT = path.join(import.meta.dir, '../app/(main)');
/** Without a page of their own: they lead to another one. */
const REDIRECTS = ['/goals', '/reports', '/settings/account', '/settings/ledger'];
/** Not about the ledger, or about its file: in use without one. */
const WITHOUT = ['/settings', '/settings/about', '/settings/appearance', '/settings/backups', '/settings/import-export'];
const PAGES = [...new Bun.Glob('**/page.tsx').scanSync(ROOT)]
  .map((file) => `/${path.dirname(file)}`).filter((route) => !REDIRECTS.includes(route)).sort();
const PARAMS: Record<string, string> = { id: 'id-of-a-link', code: 'eur' };

/** A page with every layout around it, as Next.js draws it. */
async function draw(route: string) {
  const { default: Page } = await import(`${ROOT}${route}/page.tsx`) as { default: ComponentType };
  let element: ReactElement = <Page />;
  for (let folder = route; ; folder = path.dirname(folder)) {
    if (await Bun.file(`${ROOT}${folder}/layout.tsx`).exists()) {
      const { default: Layout } = await import(`${ROOT}${folder}/layout.tsx`) as { default: ComponentType<{ children: ReactNode }> };
      element = <Layout>{element}</Layout>;
    }
    if (folder === '/') break;
  }
  const pathname = route.replace(/\[(\w+)\]/g, (_, name: string) => PARAMS[name]);
  const el = await dom.render(element, { pathname, params: PARAMS });
  return el;
}
const nameOf = (el: Element) => el.getAttribute('aria-label') ?? el.textContent ?? '';
const adds = (el: ParentNode) => [...el.querySelectorAll('button')].filter((b) => /\b(add|new)\b/i.test(nameOf(b)));
const noLedger = () => {
  console.error = () => {};
  dom.setStore({ transactions: [makeTx({ pending: true })] });
  _resetHydratedForTests();
};

test('every page about the ledger keeps its placeholders: no figure, no name, and nothing to add with', async () => {
  expect(PAGES.length).toBeGreaterThan(20);
  noLedger();
  for (const route of PAGES) {
    const el = await draw(route);
    const text = el.textContent ?? '';
    const waits = el.querySelectorAll('[role="status"][aria-busy]').length > 0;
    expect([route, waits || WITHOUT.includes(route)]).toEqual([route, true]);
    expect([route, /[$€¥]\s?\d|\d[.,]\d\d\b/.exec(text)?.[0], ['Savings', 'Groceries', 'Target', PARAMS.id].filter((name) => text.includes(name))]).toEqual([route, undefined, []]);
    expect([route, adds(el).filter((b) => !b.disabled).map(nameOf)]).toEqual([route, []]);
    // The + of the shell is there, for when there is one.
    expect(adds(el).length).toBeGreaterThan(0);
  }
}, 60_000);

test('the top bar names nothing of the sample on a page of one thing, and its name once there is a ledger', async () => {
  noLedger();
  const { initialState } = await import('./store/initial');
  const { default: MainLayout } = await import('@/app/(main)/layout');
  const { MOCK } = await import('./data');
  const scheduled = initialState.scheduled[0];
  const account = MOCK.accounts[0];
  const transfer = { ...initialState.transactions[0], entryId: 'one-transfer' };
  const row = (kind: string) => [{ id: `one-${kind}`, ledgerId: 'personal', name: `Some ${kind}` }];
  // What the sample has none of is put beside it, as if it had.
  dom.setStore({ ...initialState, transactions: [transfer], budgets: row('budget'), categories: row('category'), tags: row('tag'), counterparties: row('merchant'), ledgers: [{ ...row('ledger')[0], base: 'USD', isDefault: 1, color: null, tagline: null, accounts: 0, txns: 0 }] });
  const pages: [path: string, name: string][] = [
    [`/scheduled/${scheduled.id}`, scheduled.name],
    [`/transfers/${transfer.entryId}`, transfer.date.replace(/-/g, '/')],
    ['/budgets/one-budget', 'Some budget'],
    ['/categories/one-category', 'Some category'],
    ['/tags/one-tag', 'Some tag'],
    ['/merchants/one-merchant', 'Some merchant'],
    ['/settings/ledgers/one-ledger', 'Some ledger'],
    [`/accounts/${account.id}`, account.name],
  ];
  const named = async (pathname: string) => (await dom.render(<MainLayout>{null}</MainLayout>, { pathname }))
    .querySelector(`nav[aria-label="${en.shell.breadcrumb}"]`)!.lastElementChild!.textContent;
  for (const [pathname] of pages) expect([pathname, await named(pathname)]).toEqual([pathname, '']);
  // This one is of the address.
  expect(await named('/settings/currencies/eur')).toBe('EUR');
  markHydrated();
  for (const [pathname, name] of pages) expect([pathname, await named(pathname)]).toEqual([pathname, name]);
  // Every page of one thing is in the list above.
  const kinds = (paths: string[]) => [...new Set(paths.map((p) => p.replace(/[/][^/]+$/, '')))].sort();
  expect(kinds([...pages.map(([pathname]) => pathname), '/settings/currencies/eur'])).toEqual(kinds(PAGES.filter((route) => route.endsWith(']') && !route.startsWith('/tx/'))));
});

test('they are there with the ledger', async () => {
  noLedger();
  const el = await draw('/accounts');
  expect(el.textContent).not.toContain('Checking');
  await act(async () => markHydrated());
  expect(el.textContent).toContain('Checking');
  expect(adds(el).filter((b) => b.disabled)).toEqual([]);
});

test('the search finds pages only, and the ledger switcher doesn’t open', async () => {
  noLedger();
  const el = await draw('/accounts');
  const switchers = [...el.querySelectorAll<HTMLButtonElement>('button')].filter((b) => /ledger/i.test(nameOf(b)));
  expect(switchers.length).toBeGreaterThan(0);
  expect(switchers.every((b) => b.disabled)).toBe(true);
  const found = async (query: string) => {
    const input = document.querySelector<HTMLInputElement>(`input[aria-label="${en.palette.ariaLabel}"]`)!;
    await dom.type(input, query);
    return [...document.querySelectorAll('[data-idx]')].map((row) => row.textContent);
  };
  await dom.click(el.querySelector(`[aria-label="${en.shell.search}"]`)!);
  expect([await found('expense'), await found('target'), await found('checking')]).toEqual([[], [], []]);
  expect(await found('backups')).toEqual([en.nav.backups]);
  await act(async () => markHydrated());
  expect((await found('checking')).length).toBe(1);
  expect((await found('expense')).length).toBeGreaterThan(0);
});

test('the pending dot is about the user’s transactions, not the sample’s', async () => {
  noLedger();
  const { default: MainLayout } = await import('@/app/(main)/layout');
  const el = await dom.render(<MainLayout>{null}</MainLayout>, { pathname: '/accounts' });
  const dots = () => el.querySelectorAll('nav .bg-warning').length;
  expect(dots()).toBe(0);
  await act(async () => markHydrated());
  expect(dots()).toBe(1);
});

const backup = { name: 'finch-1.finch.bak', createdAt: '2026-12-20T10:00:00.000Z', size: 1000, kept: false };

test('Backups without a ledger: its files can be used, what the ledger keeps is left out', async () => {
  noLedger();
  dom.serve((p) => (p === 'backups' ? new Response(JSON.stringify({ backups: [backup], failedAt: null })) : undefined));
  const el = await draw('/settings/backups');
  const button = (name: RegExp) => [...el.querySelectorAll('button')].find((b) => name.test(nameOf(b)))!;
  for (const name of [/^Snapshot/, /^Restore/, /^Actions/]) expect([name.source, button(name).disabled]).toEqual([name.source, false]);
  const kept = () => [en.settings.backups.frequency.row, en.settings.backups.retention.row].map((label) => {
    const box = el.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    return [box.textContent, box.disabled];
  });
  expect(kept()).toEqual([['…', true], ['…', true]]);
  await act(async () => markHydrated());
  expect(kept().map(([, disabled]) => disabled)).toEqual([false, false]);
  expect(kept()).toEqual([[expect.stringMatching(/^(At most|After|daily|weekly|never)/i), false], [expect.stringMatching(/^\d+ files$/), false]]);
});

test('Backups: none is said only once the list was read; that and the file’s details come by themselves', async () => {
  noLedger();
  const { _setWaitsForTests } = await import('./reach');
  _setWaitsForTests({ retryDelaysMs: [] });
  let there = false;
  dom.serve((p) => {
    if (!there) return new ForeignAnswer(null, { status: 502 });
    if (p === 'backups') return new Response('{"backups":[],"failedAt":null}');
    if (p === 'db-info') return new Response('{"path":"/somewhere/finch.sqlite3","audit":{"problemCount":0,"problems":[]}}');
    return new Response(JSON.stringify({ appVersion: '9.9.9', schemaVersion: '1', updatedAt: '2026-12-20T10:00:00.000Z' }));
  });
  try {
    const { default: BackupsPage } = await import('@/app/(main)/settings/backups/page');
    const { default: AboutPage } = await import('@/app/(main)/settings/about/page');
    const el = await dom.render(<><BackupsPage /><AboutPage /></>);
    expect([el.textContent!.includes(en.settings.backups.restore.none), el.querySelectorAll('[aria-busy]').length]).toEqual([false, 1]);
    there = true;
    await act(async () => { useReach.getState().back(); await Bun.sleep(20); });
    expect([el.textContent!.includes(en.settings.backups.restore.none), el.querySelectorAll('[aria-busy]').length]).toEqual([true, 0]);
    expect([el.textContent!.includes('9.9.9'), el.textContent!.includes('/somewhere/finch.sqlite3')]).toEqual([true, true]);
    // Of the store, which has no ledger yet.
    expect(el.textContent).not.toContain(en.settings.about.rows);
    await act(async () => markHydrated());
    expect(el.textContent).toContain(en.settings.about.rows);
  } finally {
    _setWaitsForTests(null);
  }
});

test('the theme is the browser’s: it can be read and changed without a ledger', async () => {
  noLedger();
  const { ThemeProvider } = await import('next-themes');
  const { default: AppearancePage } = await import('@/app/(main)/settings/appearance/page');
  Object.assign(window, { matchMedia: () => ({ matches: false, addListener() {}, removeListener() {} }) });
  const el = await dom.render(<ThemeProvider attribute="class"><AppearancePage /></ThemeProvider>);
  const box = () => el.querySelector(`button[aria-label="${en.settings.appearance.theme}"]`)!;
  // Kept in the browser by next-themes: the server has none to draw.
  expect(box().textContent).not.toBe(en.settings.appearance.themes.dark);
  await act(async () => { window.dispatchEvent(new window.StorageEvent('storage', { key: 'theme', newValue: 'dark' })); });
  expect(box().textContent).toBe(en.settings.appearance.themes.dark);
  document.documentElement.className = '';
});

test('the server draws no theme: it can’t know the browser’s, and the two have to agree', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const themes = await import('next-themes');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { I18nProvider } = await import('@/components/i18n-provider');
  const { default: AppearancePage } = await import('@/app/(main)/settings/appearance/page');
  const spy = spyOn(themes, 'useTheme').mockReturnValue({ theme: 'dark', setTheme() {}, themes: [] });
  try {
    const html = renderToStaticMarkup(<AppRouterContext.Provider value={{} as never}><I18nProvider><AppearancePage /></I18nProvider></AppRouterContext.Provider>);
    expect(html).toContain(en.settings.appearance.theme);
    expect(html).not.toContain(en.settings.appearance.themes.dark);
  } finally {
    spy.mockRestore();
  }
});
