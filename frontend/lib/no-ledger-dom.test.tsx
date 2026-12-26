// While no ledger has arrived (components/use-hydrated.ts): every page keeps its placeholders,
// says nothing about a ledger, and has no way to add to one.

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import path from 'node:path';
import { act, StrictMode, useEffect, type ComponentType, type ReactElement, type ReactNode } from 'react';
import { TransactionView } from '@/components/transaction-view';
import { _resetHydratedForTests, markHydrated } from '@/components/use-hydrated';
import en from '@/shared/messages/en.json';
import { MOCK } from './data';
import { _setWaitsForTests, useReach } from './reach';
import { useFinanceStore } from './store';
import { initialState } from './store/initial';
import { ForeignAnswer } from './answer.fixtures';
import { makeTx, setupDom } from './dom.fixtures';

const dom = setupDom();
const consoleError = console.error;
afterEach(() => { console.error = consoleError; markHydrated(); });

const APP = path.join(import.meta.dir, '../app');
/** Without a page of their own: they lead to another one. */
const REDIRECTS = ['/', '/goals', '/reports', '/settings/account', '/settings/ledger'];
/** Not about the ledger, or about its file: in use without one. */
const WITHOUT = ['/settings', '/settings/about', '/settings/appearance', '/settings/backups', '/settings/import-export'];
/** Every page there is, by its address. Its file: `(main)` and the like aren't in the address. */
const FILES = new Map([...new Bun.Glob('**/page.tsx').scanSync(APP)]
  .map((file) => [`/${path.dirname(file).replace(/^[.]$/, '').split('/').filter((part) => !/^[(].*[)]$/.test(part)).join('/')}`, path.dirname(file)]));
const PAGES = [...FILES.keys()].filter((route) => !REDIRECTS.includes(route)).sort();

const row = (kind: string) => ({ id: `one-${kind}`, ledgerId: 'personal', name: `Some ${kind}` });
const sampleAccount = MOCK.accounts[0];
/** The store as it is before a ledger has arrived. What the sample has none of there is put
 *  beside it, as if it had. */
const SAMPLE = {
  ...initialState,
  transactions: [
    makeTx({ id: 'one-leg', entryId: 'one-transfer', kind: 'transfer', merchant: 'Some transfer', amount: -5, pending: true }),
    makeTx({ id: 'other-leg', entryId: 'one-transfer', kind: 'transfer', merchant: 'Some transfer', amount: 5, account: 'sav' }),
    ...initialState.transactions,
  ],
  accounts: [{ ...row('account'), id: sampleAccount.id, name: sampleAccount.name, currency: 'USD', type: 'savings', color: null, groupId: null, balance: 100, openingBalance: 0, openingBalanceBase: 0, isActive: true, includeInNetWorth: 1, sortOrder: 0 }],
  budgets: [{ ...row('budget'), type: 'expense', amount: 10, categoryIds: [], accountIds: [], frequency: 'monthly', isRecurring: 1, startDate: '2026-01-01' }],
  // Of another ledger: opening it would go there.
  categories: [{ ...row('category'), ledgerId: 'family', parentId: null, type: 'expense', icon: 'cart', color: null }],
  tags: [{ ...row('tag'), color: null }],
  counterparties: [row('merchant')],
  ledgers: [{ id: 'personal', name: 'Some ledger', base: 'USD', isDefault: 1, color: null, tagline: null, accounts: 1, txns: 2 }],
};
/** For the page of one thing: which one of the sample, and what it is called there. */
const ONE: Record<string, { params: Record<string, string>; name: string }> = {
  '/tx/[id]': { params: { id: 't01' }, name: initialState.transactions.find((tx) => tx.id === 't01')!.merchant },
  '/transfers/[id]': { params: { id: 'one-transfer' }, name: SAMPLE.transactions[0].date.replace(/-/g, '/') },
  '/scheduled/[id]': { params: { id: initialState.scheduled[0].id }, name: initialState.scheduled[0].name },
  '/accounts/[id]': { params: { id: sampleAccount.id }, name: sampleAccount.name },
  '/budgets/[id]': { params: { id: 'one-budget' }, name: 'Some budget' },
  '/categories/[id]': { params: { id: 'one-category' }, name: 'Some category' },
  '/tags/[id]': { params: { id: 'one-tag' }, name: 'Some tag' },
  '/merchants/[id]': { params: { id: 'one-merchant' }, name: 'Some merchant' },
  '/settings/ledgers/[id]': { params: { id: 'personal' }, name: 'Some ledger' },
  '/settings/currencies/[code]': { params: { code: 'eur' }, name: 'EUR' },
};
const addressOf = (route: string) => route.replace(/\[(\w+)\]/g, (_, name: string) => ONE[route].params[name]);

/** A page with every layout around it but the outermost, as Next.js draws it. */
async function draw(route: string) {
  const folderOf = FILES.get(route)!;
  const { default: Page } = await import(`${APP}/${folderOf}/page.tsx`) as { default: ComponentType };
  let element: ReactElement = <Page />;
  for (let folder = folderOf; folder !== '.'; folder = path.dirname(folder)) {
    if (await Bun.file(`${APP}/${folder}/layout.tsx`).exists()) {
      const { default: Layout } = await import(`${APP}/${folder}/layout.tsx`) as { default: ComponentType<{ children: ReactNode }> };
      element = <Layout>{element}</Layout>;
    }
  }
  return dom.render(element, { pathname: addressOf(route), params: ONE[route]?.params ?? {} });
}
const nameOf = (el: Element) => el.getAttribute('aria-label') ?? el.textContent ?? '';
const adds = (el: ParentNode) => [...el.querySelectorAll('button')].filter((b) => /\b(add|new)\b/i.test(nameOf(b)));
const noLedger = (over: Record<string, unknown> = { transactions: [makeTx({ pending: true })] }) => {
  console.error = () => {};
  dom.setStore(over);
  _resetHydratedForTests();
};
/** Whatever can be named of the sample. Not its ledger, whose name the switcher shows: a known
 *  limit. */
const NAMES = [...new Set([
  ...SAMPLE.transactions.map((tx) => tx.merchant), ...initialState.scheduled.map((item) => item.name),
  ...MOCK.accounts.map((a) => a.name), ...Object.entries(ONE).filter(([route]) => !route.startsWith('/settings/')).map(([, { name }]) => name),
])];
/** What can be pressed without a ledger: it changes nothing in one. The last two are how a
 *  list is looked at; there is nothing to move in it yet. */
const HARMLESS = new Set([
  en.shell.search, en.shell.goBack, en.shell.closeDetail, en.shell.expandSidebar, en.shell.collapseSidebar, en.shell.accountMenu,
  en.accounts.filter.aria, en.budgets.reorder,
]);
/** What Insights shows, and which cards: kept in the browser. */
const INSIGHTS = /^(Trends|Breakdown|Customize|\d[MY]\d+ (months|year))$/;

test('every page about the ledger keeps its placeholders: no figure, no name, and nothing to change it with', async () => {
  // A page of one thing is opened on one that the sample has.
  expect(PAGES.filter((route) => route.includes('['))).toEqual(Object.keys(ONE).sort());
  expect(PAGES.length).toBeGreaterThan(25);
  for (const route of PAGES) {
    noLedger(SAMPLE);
    const el = await draw(route);
    const text = `${el.textContent} ${[...el.querySelectorAll('input, textarea')].map((field) => (field as HTMLInputElement).value).join(' ')}`;
    const waits = el.querySelectorAll('[role="status"][aria-busy]').length > 0;
    expect([route, waits || WITHOUT.includes(route)]).toEqual([route, true]);
    expect([route, /[$€¥]\s?\d|\d[.,]\d\d\b/.exec(text)?.[0], NAMES.filter((name) => text.includes(name))]).toEqual([route, undefined, []]);
    expect([route, adds(el).filter((b) => !b.disabled).map(nameOf)]).toEqual([route, []]);
    const pressed = [...el.querySelectorAll('button')].filter((b) => !b.disabled).map(nameOf);
    if (!WITHOUT.includes(route)) expect([route, pressed.filter((name) => !HARMLESS.has(name) && !(route === '/insights' && INSIGHTS.test(name)))]).toEqual([route, []]);
    // The ledger that a row of the sample is in isn't gone to.
    expect([route, window.sessionStorage.getItem('finch.tabLedger')]).toEqual([route, null]);
  }
}, 60_000);

test('an opened transaction is the ledger’s own once it is there, with nothing left of the sample’s', async () => {
  for (const route of ['/tx/[id]', '/transfers/[id]']) {
    noLedger(SAMPLE);
    const el = await draw(route);
    expect(el.querySelectorAll('input').length).toBe(0);
    const own = route === '/tx/[id]'
      ? [makeTx({ id: 't01', entryId: 'mine', merchant: 'My own shop', amount: -12.5, nativeAmount: -12.5 })]
      : [makeTx({ id: 'l1', entryId: 'one-transfer', kind: 'transfer', merchant: 'My own move', note: 'My own note', amount: -12.5, nativeAmount: -12.5 }), makeTx({ id: 'l2', entryId: 'one-transfer', kind: 'transfer', merchant: 'My own move', note: 'My own note', amount: 12.5, nativeAmount: 12.5, account: 'sav' })];
    // The ledger is put in the store first, and then said to be there.
    await act(async () => { useFinanceStore.setState({ transactions: own, scheduled: [], accounts: SAMPLE.accounts.map((a) => ({ ...a, id: 'chk', name: 'My account' })) as never }); });
    expect(el.querySelectorAll('input').length).toBe(0);
    await act(async () => markHydrated());
    const values = [...el.querySelectorAll<HTMLInputElement>('input, textarea')].map((field) => field.value);
    expect([route, values.includes('12.50'), [el.textContent, ...values].join(' ').includes(own[0].note || own[0].merchant)]).toEqual([route, true, true]);
    expect([route, NAMES.filter((name) => name !== ONE[route].name && [el.textContent, ...values].join(' ').includes(name))]).toEqual([route, []]);
  }
  // The view by itself, as the panel has it.
  noLedger(SAMPLE);
  const view = await dom.render(<TransactionView id="t01" leave={() => {}} onDone={() => {}} onWork={() => {}} openTransaction={() => {}} />);
  expect([view.querySelectorAll('input').length, view.querySelectorAll('[aria-busy]').length]).toEqual([0, 1]);
  // One that only the sample has isn't there.
  noLedger(SAMPLE);
  const el = await draw('/tx/[id]');
  await act(async () => { useFinanceStore.setState({ transactions: [], scheduled: [] }); markHydrated(); });
  expect([el.textContent!.includes(en.txn.notFound), el.textContent!.includes(en.txn.deletedElsewhere)]).toEqual([true, false]);
});

test('a banner along the top leaves the bar of an open transaction clear, and takes its room once', async () => {
  noLedger(SAMPLE);
  markHydrated();
  const { FormSheet } = await import('@/components/form-sheet');
  const view = <TransactionView id="t01" leave={() => {}} onDone={() => {}} onWork={() => {}} openTransaction={() => {}} />;
  for (const [name, show] of [
    ['its own page', () => draw('/tx/[id]')],
    ['a page in the shell', () => draw('/transfers/[id]')],
    ['the panel', () => dom.render(<FormSheet open onLeave={() => {}} title="x" variant="panel">{view}</FormSheet>)],
  ] as const) {
    await show();
    const bar = document.querySelector('[data-slot="form-bar"]')!;
    const rooms: string[] = [];
    for (let el: Element | null = bar; el; el = el.parentElement) if (/finch-notice-height/.test(el.className)) rooms.push(el.className);
    expect([name, rooms.length]).toEqual([name, 1]);
  }
});

test('without a ledger, a report of it and a reset can’t be asked for; the rest of those pages can', async () => {
  for (const [route, off, on] of [
    ['/settings/import-export', en.settings.importExport.pdf.button, [en.settings.importExport.db.button, en.settings.importExport.csv.button, en.settings.importExport.import.button]],
    ['/settings/about', en.settings.about.reset.button, []],
  ] as const) {
    noLedger(SAMPLE);
    const el = await draw(route);
    const usable = (name: string) => ![...el.querySelectorAll('button')].find((b) => nameOf(b) === name)!.disabled;
    expect([usable(off), on.map(usable)]).toEqual([false, on.map(() => true)]);
    await act(async () => markHydrated());
    expect(usable(off)).toBe(true);
  }
});

test('the top bar names nothing of the sample on a page of one thing, and its name once there is a ledger', async () => {
  noLedger(SAMPLE);
  const { default: MainLayout } = await import('@/app/(main)/layout');
  const pages = Object.entries(ONE).filter(([route]) => FILES.get(route)!.startsWith('(main)')); // the others have no top bar
  const named = async (route: string) => (await dom.render(<MainLayout>{null}</MainLayout>, { pathname: addressOf(route) }))
    .querySelector(`nav[aria-label="${en.shell.breadcrumb}"]`)!.lastElementChild!.textContent;
  // A currency's code is of the address.
  for (const [route, { name }] of pages) expect([route, await named(route)]).toEqual([route, route.includes('[code]') ? name : '']);
  markHydrated();
  for (const [route, { name }] of pages) expect([route, await named(route)]).toEqual([route, name]);
});

test('the top bar takes no account’s name from the sample when the ledger has no accounts', async () => {
  noLedger({ accounts: [] });
  markHydrated();
  const { default: MainLayout } = await import('@/app/(main)/layout');
  const el = await dom.render(<MainLayout>{null}</MainLayout>, { pathname: `/accounts/${sampleAccount.id}` });
  // As for any account that isn't there.
  expect(el.querySelector(`nav[aria-label="${en.shell.breadcrumb}"]`)!.lastElementChild!.textContent).toBe(sampleAccount.id);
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

test('neither ledger switcher has anything of the sample’s ledger, for a screen reader neither', async () => {
  const { LedgerSwitcher } = await import('@/components/ledger-switcher');
  for (const [variant, label] of [['header', en.ledgerSwitcher.switchAria], ['sidebar', en.ledgerSwitcher.switchAria]] as const) {
    noLedger({ ledgers: [], accounts: [] }); // as it is: the sample's ledger isn't in the store
    const el = await dom.render(<LedgerSwitcher variant={variant} />);
    const [button] = el.querySelectorAll('button');
    expect([variant, el.textContent, button.getAttribute('aria-label'), button.disabled]).toEqual([variant, '', label, true]);
    // Its name, its currency and its colour; and the wheel beside it doesn't lead to its page.
    expect([variant, /Personal|USD|#[0-9a-f]{6}|rgb/i.exec(button.outerHTML)?.[0]]).toEqual([variant, undefined]);
    expect([variant, el.querySelectorAll('[aria-hidden] , .animate-pulse').length > 0]).toEqual([variant, true]);
    const wheel = () => el.querySelector(`a[aria-label="${en.ledgerSwitcher.settingsAria}"]`)?.getAttribute('href');
    expect([variant, wheel()]).toEqual([variant, variant === 'sidebar' ? '/settings/ledgers' : undefined]);
    await act(async () => {
      useFinanceStore.setState({ ledgers: [{ id: 'mine', name: 'My own ledger', base: 'EUR', isDefault: 1, color: '#123456', tagline: null, accounts: 0, txns: 0 }] as never });
      markHydrated();
    });
    expect([variant, el.textContent!.includes('My own ledger'), el.querySelectorAll('.animate-pulse').length, button.disabled]).toEqual([variant, true, 0, false]);
    expect([variant, wheel()]).toEqual([variant, variant === 'sidebar' ? '/settings/ledgers/mine' : undefined]);
  }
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

describe('what is read about the ledger’s file, after an error of finch’s own', () => {
  const READS = ['backups', 'db-info', 'export/metadata'];
  const answers: Record<string, string> = {
    backups: '{"backups":[],"failedAt":null}',
    'db-info': '{"path":"/somewhere/finch.sqlite3","audit":{"problemCount":0,"problems":[]}}',
    'export/metadata': JSON.stringify({ appVersion: '9.9.9', schemaVersion: '1', updatedAt: '2026-12-20T10:00:00.000Z' }),
  };
  const stopping = () => new Response('{"error":{"code":"error.shuttingDown","params":{},"message":"stopping"}}', { status: 503 });
  /** Backups and About, with those reads failing until `works()`. */
  async function open(retryDelaysMs: number[], failure: () => Response = stopping) {
    noLedger();
    _setWaitsForTests({ retryDelaysMs, askAgainMs: 60_000 });
    let there = false;
    const asked: string[] = [];
    dom.serve((p) => {
      if (!READS.includes(p)) return undefined;
      asked.push(p);
      return there ? new Response(answers[p]) : failure();
    });
    const { default: BackupsPage } = await import('@/app/(main)/settings/backups/page');
    const { default: AboutPage } = await import('@/app/(main)/settings/about/page');
    const el = await dom.render(<><BackupsPage /><AboutPage /></>);
    await act(async () => { await Bun.sleep(5); });
    const shown = () => [en.settings.backups.restore.none, '/somewhere/finch.sqlite3', '9.9.9'].map((text) => el.textContent!.includes(text));
    expect(shown()).toEqual([false, false, false]);
    return { asked, shown, works: () => { there = true; } };
  }
  afterEach(() => _setWaitsForTests(null));

  test('each is read again after a pause: the backend was only stopping', async () => {
    const { shown, works } = await open([20, 40]);
    works();
    await act(async () => { await Bun.sleep(80); });
    expect(shown()).toEqual([true, true, true]);
  });

  test('and when a ledger arrives, or the server can be reached again', async () => {
    for (const again of [() => markHydrated(), () => { useReach.getState().lost(); useReach.getState().back(); }]) {
      const { shown, works } = await open([]); // no pauses: nothing by itself
      works();
      await act(async () => { await Bun.sleep(30); });
      expect(shown()).toEqual([false, false, false]);
      await act(async () => { again(); await Bun.sleep(20); });
      expect(shown()).toEqual([true, true, true]);
    }
  });

  test('one that goes on failing is asked for with pauses, the last one from then on', async () => {
    const { asked } = await open([20, 60]);
    asked.length = 0;
    await act(async () => { await Bun.sleep(330); });
    const each = READS.map((read) => asked.filter((a) => a === read).length);
    // After 20 ms and then every 60: at most 7, fewer on a slow machine.
    for (const n of each) expect([n >= 2, n <= 7]).toEqual([true, true]);
  });

  test('a ledger that finch refuses isn’t asked about by itself, only once there is one', async () => {
    const { asked, shown, works } = await open([10], () => new Response('{"error":{"code":"error.ledgerRefused.unreadable","params":{},"message":"x"}}', { status: 409 }));
    asked.length = 0;
    await act(async () => { await Bun.sleep(60); });
    expect(asked).toEqual([]);
    works();
    await act(async () => { markHydrated(); await Bun.sleep(20); });
    expect(shown()).toEqual([true, true, true]);
  });

  test('taken off the screen while they are on their way: nothing is asked again', async () => {
    for (const failure of [stopping, () => new ForeignAnswer(null, { status: 502 })]) {
      noLedger();
      _setWaitsForTests({ retryDelaysMs: [20], askAgainMs: 60_000 });
      let fail!: () => void;
      const held = new Promise<void>((done) => { fail = done; });
      let asked = 0;
      dom.serve(async (p) => {
        if (!READS.includes(p)) return undefined;
        asked += 1;
        await held;
        return failure();
      });
      await dom.render(<p />);
      expect(asked).toBe(3);
      dom.setStore(); // takes down what was drawn
      fail();
      await Bun.sleep(80);
      expect(asked).toBe(3);
    }
  });

  test('in a strict drawing, whose effects run twice, they are read again all the same', async () => {
    noLedger();
    _setWaitsForTests({ retryDelaysMs: [20], askAgainMs: 60_000 });
    const asked: string[] = [];
    let there = false;
    dom.serve((p) => { if (!READS.includes(p)) return undefined; asked.push(p); return there ? new Response(answers[p]) : stopping(); });
    const { SqliteBackupProvider, useBackup } = await import('@/components/sqlite-backup-provider');
    let began = 0;
    const Shown = () => { const { backups, serverPath, metadata } = useBackup(); useEffect(() => { began += 1; }, []); return <p id="read">{[backups, serverPath, metadata].filter(Boolean).length}</p>; };
    // Into what is drawn already: only then are they run twice.
    await dom.render(<p />);
    await dom.rerender(<StrictMode><SqliteBackupProvider><Shown /></SqliteBackupProvider></StrictMode>);
    expect(began).toBe(2);
    expect(document.querySelector('#read')!.textContent).toBe('0');
    there = true;
    await act(async () => { await Bun.sleep(60); });
    expect(document.querySelector('#read')!.textContent).toBe('3');
  });

  test('taken off the screen it asks no more', async () => {
    const { asked } = await open([30]);
    dom.setStore(); // takes down what was drawn
    asked.length = 0;
    await Bun.sleep(80);
    expect(asked).toEqual([]);
  });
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
