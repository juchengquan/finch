// Settings, its pages and the admin lists: every page can be reached, a ledger that
// isn't the active one can be edited, counts are what their rows open, and whatever
// can't be undone asks first.

import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import * as React from 'react';
import en from '@/messages/en.json';
import { makeTx, pressMenuItem, setupDom } from './dom.fixtures';
import { LEDGER_FILE_PAGES, SETTINGS_PAGES } from '@/components/settings-pages';

const dom = setupDom();
beforeEach(() => setSystemTime(new Date('2026-12-22T12:00:00')));
afterEach(() => setSystemTime());

const act = React.act as (cb: () => void | Promise<void>) => Promise<void>;
const button = (el: ParentNode, name: string) => {
  const found = [...el.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name);
  if (!found) throw new Error(`no button "${name}"`);
  return found;
};
const dialog = () => document.body.querySelector<HTMLElement>('[role$="dialog"]')!;
const type = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
});
/** Pick an option of a Select, which only takes a press that starts on it. */
const pick = async (trigger: Element, name: string) => {
  await dom.click(trigger);
  const option = [...document.querySelectorAll('[role="option"]')].findLast((o) => o.textContent === name)!; // a closing list lingers
  await act(() => { option.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' })); });
  await dom.click(option);
};
/** Pick a currency from the search its box opens. */
const pickCurrency = async (el: ParentNode, box: string, query: string) => {
  await dom.click(button(el, box));
  const search = document.querySelector('[role="combobox"]')!;
  await dom.type(search, query);
  await dom.key('Enter', search);
};
const sent = () => dom.calls.filter((c) => c.action);
const rows = (el: ParentNode) => el.querySelectorAll('[data-slot="money-row"]').length;
const countOn = (el: ParentNode, href: string) =>
  Number(el.querySelector(`a[href="${href}"]`)!.closest('.flex:not(a)')!.querySelector('[data-slot="transaction-count"]')!.firstChild!.textContent);

const ledger = (id: string, name: string, over: object = {}) => ({ id, name, base: 'USD', isDefault: 0, color: null, tagline: null, accounts: 1, txns: 2, ...over });
const account = (id: string, ledgerId: string, balance: number, currency = 'USD') => ({
  id, ledgerId, name: id, currency, type: 'savings', color: null, groupId: null, balance, openingBalance: 0, openingBalanceBase: 0, isActive: true, includeInNetWorth: 1, sortOrder: 0,
});
const twoLedgers = {
  ledgers: [ledger('personal', 'Personal', { isDefault: 1 }), ledger('travel', 'Travel', { base: 'EUR' })],
  accounts: [account('chk', 'personal', 100), account('trip', 'travel', 619, 'EUR')],
  displayCurrencyByLedger: {},
  trackedCurrencies: ['EUR', 'JPY'],
  exchangeRates: [{ date: '2026-12-22', currency: 'EUR', rate: 1.1, source: 'ECB' }],
};
const activeLedger = async () => {
  const { useLedger } = await import('@/components/ledger-provider');
  return function Active() { return <output>{useLedger().activeId}</output>; };
};

// --- Getting there ---------------------------------------------------------------

test('the old addresses lead to the new ones', async () => {
  for (const [page, target] of [
    [await import('@/app/(main)/settings/account/page'), '/settings'],
    [await import('@/app/(main)/settings/ledger/page'), '/settings/ledgers'],
  ] as const) {
    let thrown: unknown;
    try { page.default(); } catch (err) { thrown = err; }
    expect((thrown as { digest: string }).digest.split(';')[2]).toBe(target);
  }
});

test('Settings lists every page, and hides amounts right there', async () => {
  const { default: SettingsPage } = await import('@/app/(main)/settings/page');
  dom.setStore();
  const el = await dom.render(<SettingsPage />);
  const links = [...el.querySelectorAll('a[href]')];
  expect(links.map((a) => a.getAttribute('href'))).toEqual(SETTINGS_PAGES.map((p) => p.href));
  expect(links.map((a) => a.textContent)).toContain('Rules');
  const hide = el.querySelector('[role="switch"]')!;
  expect(hide.getAttribute('aria-label')).toBe('Hide amounts');
  await dom.click(hide);
  expect(window.localStorage.getItem('finch.privacy')).toBe('1');
});

test('⌘K lists every Settings page and Rules, and opens them', async () => {
  const { SearchButton } = await import('@/components/command-palette');
  dom.setStore();
  const el = await dom.render(<SearchButton />);
  await dom.click(el.querySelector('button')!);
  const names = SETTINGS_PAGES.map((p) => en.nav[p.id]);
  const listed = () => [...dialog().querySelectorAll('[data-idx]')].map((b) => b.textContent);
  expect(listed()).toEqual(expect.arrayContaining(names));
  await type(dialog().querySelector('input')!, 'settings');
  expect(listed()).toEqual(['Settings', ...names]);
  await dom.click([...dialog().querySelectorAll('[data-idx]')].find((b) => b.textContent === 'Rules')!);
  expect(dom.visits).toEqual(['/rules']);
});

test('the desktop breadcrumb leads back to Settings and to the list an item is in', async () => {
  const { default: MainLayout } = await import('@/app/(main)/layout');
  dom.setStore(twoLedgers);
  const trail = async (pathname: string) => {
    const nav = (await dom.render(<MainLayout>{null}</MainLayout>, { pathname })).querySelector(`nav[aria-label="${en.shell.breadcrumb}"]`)!;
    return [[...nav.querySelectorAll('a')].map((a) => a.getAttribute('href')), nav.lastElementChild!.textContent];
  };
  expect(await trail('/settings/backups')).toEqual([['/settings'], 'Backups']);
  expect(await trail('/settings/ledgers/travel')).toEqual([['/settings', '/settings/ledgers'], 'Travel']);
  expect(await trail('/settings/currencies/EUR')).toEqual([['/settings', '/settings/currencies'], 'EUR']);
  expect(await trail('/categories/veg')).toEqual([['/categories'], 'Vegetables']);
});

test('with a ledger finch can’t open, the pages that rescue it stay in use and the rest are covered', async () => {
  const { StoreHydration } = await import('@/components/store-hydration');
  const fetched = globalThis.fetch;
  const logged = console.error; // the providers log what they couldn't read
  console.error = () => {};
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true, writable: true,
    value: async () => new Response(JSON.stringify({ error: { code: 'error.ledgerRefused.unreadable', params: {}, message: 'x' } }), { status: 409 }),
  });
  try {
    dom.setStore();
    for (const pathname of [...LEDGER_FILE_PAGES, '/settings/ledgers', '/accounts']) {
      const notice = (await dom.render(<StoreHydration />, { pathname })).querySelector('[role="alert"]')!;
      expect([pathname, notice.className.includes('inset-0')]).toEqual([pathname, !LEDGER_FILE_PAGES.includes(pathname)]);
      const ways = [...notice.querySelectorAll('a')].map((a) => a.getAttribute('href'));
      expect(ways).toEqual(['/settings/import-export', '/settings/backups'].filter((href) => href !== pathname));
      // The page starts below the banner.
      expect(document.documentElement.style.getPropertyValue('--finch-notice-height') !== '').toBe(LEDGER_FILE_PAGES.includes(pathname));
    }
  } finally {
    console.error = logged;
    Object.defineProperty(globalThis, 'fetch', { configurable: true, writable: true, value: fetched });
  }
});

// --- Ledgers ----------------------------------------------------------------------

test('Ledgers: each with its balance, in its own currency', async () => {
  const { default: LedgersPage } = await import('@/app/(main)/settings/ledgers/page');
  dom.setStore(twoLedgers);
  const el = await dom.render(<LedgersPage />);
  const row = (id: string) => el.querySelector(`a[href="/settings/ledgers/${id}"]`)!.textContent;
  expect(row('personal')).toContain('$100.00');
  expect(row('personal')).toContain('Current ledger');
  expect(row('travel')).toContain('€619,00');
  dom.setStore({ ...twoLedgers, displayCurrencyByLedger: { travel: 'USD' } });
  expect((await dom.render(<LedgersPage />)).textContent).toContain('$680.90');
});

test('Ledgers: a new one doesn’t become the active one', async () => {
  const { default: LedgersPage } = await import('@/app/(main)/settings/ledgers/page');
  const Active = await activeLedger();
  dom.setStore(twoLedgers);
  const el = await dom.render(<><LedgersPage /><Active /></>);
  await dom.click(button(el, 'New ledger'));
  await type(dialog().querySelector('input')!, 'Studio');
  await dom.click(button(dialog(), 'Create ledger'));
  expect(sent().map((c) => c.action)).toEqual(['createLedger']);
  expect(el.querySelector('output')!.textContent).toBe('personal');
});

test('a ledger that isn’t the active one is edited without switching to it', async () => {
  const { default: LedgerPage } = await import('@/app/(main)/settings/ledgers/[id]/page');
  const Active = await activeLedger();
  dom.setStore(twoLedgers);
  const el = await dom.render(<><LedgerPage /><Active /></>, { params: { id: 'travel' } });
  const active = () => el.querySelector('output')!.textContent;

  await dom.click(button(el, 'Edit'));
  await type(dialog().querySelector('input')!, 'Trips');
  await dom.click(button(dialog(), 'Save'));
  await dom.click(button(el, 'Make default'));
  await pickCurrency(el, 'Display currency: EUR', 'US Dollar');
  await pickCurrency(el, 'Base currency: EUR', 'JPY');
  expect(sent()).toHaveLength(3); // the base asks first: it rewrites every transaction
  expect(dialog().textContent).toContain('2 transactions');
  await dom.click(button(dialog(), 'Change base'));

  expect(sent()).toMatchObject([
    { action: 'updateLedger', args: { id: 'travel', patch: { name: 'Trips' } } },
    { action: 'setDefaultLedger', args: { id: 'travel' } },
    { action: 'setDisplayCurrency', args: { ledgerId: 'travel', currency: 'USD' } },
    { action: 'changeLedgerBase', args: { ledgerId: 'travel', newBase: 'JPY' } },
  ]);
  expect(active()).toBe('personal');
  await dom.click(button(el, 'Switch to it'));
  expect(active()).toBe('travel');
});

test('deleting a ledger wants its name typed; its page then closes, and the active one stays', async () => {
  const { default: LedgerPage } = await import('@/app/(main)/settings/ledgers/[id]/page');
  const Active = await activeLedger();
  dom.setStore(twoLedgers);
  const el = await dom.render(<><LedgerPage /><Active /></>, { params: { id: 'travel' } });
  await dom.click(button(el, 'Delete…'));
  const confirm = () => button(dialog(), 'Delete ledger');
  expect(confirm().disabled).toBe(true);
  await type(dialog().querySelector('input')!, 'Travels');
  expect(confirm().disabled).toBe(true);
  await type(dialog().querySelector('input')!, 'Travel');
  await dom.click(confirm());
  expect(sent()).toMatchObject([{ action: 'deleteLedger', args: { id: 'travel' } }]);
  expect(dom.visits).toEqual(['/settings/ledgers']);
  expect(el.querySelector('output')!.textContent).toBe('personal');
});

test('the only ledger can’t be deleted', async () => {
  const { default: LedgerPage } = await import('@/app/(main)/settings/ledgers/[id]/page');
  dom.setStore();
  const el = await dom.render(<LedgerPage />, { params: { id: 'personal' } });
  expect(button(el, 'Delete…').disabled).toBe(true);
});

// --- Categories, tags, merchants ----------------------------------------------------

const share = (categoryId: string, amountBase: number) => ({ id: categoryId, categoryId, amount: amountBase, amountBase, description: null });
const filed = {
  ledgers: twoLedgers.ledgers,
  tags: [{ id: 'biz', ledgerId: 'personal', name: 'business', color: null }, { id: 'none', ledgerId: 'personal', name: 'unused', color: null }],
  counterparties: [{ id: 'tgt', name: 'Target', verified: true }, { id: 'new', name: 'Corner Shop', verified: false }],
  categories: [
    { id: 'food', ledgerId: 'personal', parentId: null, name: 'Groceries', type: 'expense', icon: 'cart', color: '#31a773', sortOrder: 0 },
    { id: 'veg', ledgerId: 'personal', parentId: 'food', name: 'Vegetables', type: 'expense', icon: null, color: null, sortOrder: 0 },
    { id: 'pay', ledgerId: 'personal', parentId: null, name: 'Salary', type: 'income', icon: null, color: null, sortOrder: 1 },
    // Money back for groceries, kept under them: income inside a spending category.
    { id: 'coupon', ledgerId: 'personal', parentId: 'food', name: 'Coupons', type: 'income', icon: null, color: null, sortOrder: 2 },
  ],
  transactions: [
    makeTx({ id: 'a', tags: ['biz'], amount: -10 }),
    makeTx({ id: 'two-a', entryId: 'two', tags: ['biz'], amount: -30 }),
    makeTx({ id: 'two-b', entryId: 'two', tags: ['biz'], amount: -20, account: 'sav' }),
    makeTx({ id: 'split', merchant: 'Market', amount: -100, date: '2026-11-05', splits: [share('food', -70), share('veg', -30)] }),
    makeTx({ id: 'wait', tags: ['biz'], pending: true, amount: -7 }),
    makeTx({ id: 'far', tags: ['biz'], ledgerId: 'travel' }),
  ],
};

test('Categories, Tags and Merchants: the count on a row is what the row opens', async () => {
  const lists = [
    [await import('@/app/(main)/categories/page'), await import('@/app/(main)/categories/[id]/page'), { '/categories/food': 3 }, 'food'],
    [await import('@/app/(main)/tags/page'), await import('@/app/(main)/tags/[id]/page'), { '/tags/biz': 2, '/tags/none': 0 }, 'biz'],
    [await import('@/app/(main)/merchants/page'), await import('@/app/(main)/merchants/[id]/page'), { '/merchants/tgt': 2, '/merchants/new': 0 }, 'tgt'],
  ] as const;
  for (const [{ default: List }, { default: Item }, counts, id] of lists) {
    dom.setStore(filed);
    const el = await dom.render(<List />);
    for (const [href, count] of Object.entries(counts)) expect([href, countOn(el, href)]).toEqual([href, count]);
    const page = await dom.render(<Item />, { params: { id } });
    // One pending row besides, under To confirm.
    expect([id, rows(page)]).toEqual([id, Object.values(counts)[0] + 1]);
    expect(page.textContent).toContain('To confirm');
  }
});

test('a category’s page adds up its own part of a split purchase', async () => {
  const { default: CategoryPage } = await import('@/app/(main)/categories/[id]/page');
  dom.setStore(filed);
  const el = await dom.render(<CategoryPage />, { params: { id: 'veg' } });
  expect(el.querySelector('h1')!.textContent).toBe('Vegetables');
  expect([...el.querySelectorAll('[data-slot="row-amount"]')].map((n) => n.textContent)).toEqual(['−$30.00']);
});

test('Categories: spending and income apart, and a search looks in both', async () => {
  const { default: CategoriesPage } = await import('@/app/(main)/categories/page');
  dom.setStore(filed);
  const el = await dom.render(<CategoriesPage />);
  const names = () => [...el.querySelectorAll('a[href^="/categories/"]')].map((a) => a.getAttribute('href')!.slice(12));
  expect(names()).toEqual(['food']);
  await dom.click(button(el, 'Expand Groceries'));
  expect(names()).toEqual(['food', 'veg']);
  await dom.click(button(el, 'Income'));
  expect(names()).toEqual(['pay', 'coupon']);
  await type(el.querySelector('input')!, 'a');
  expect(names()).toEqual(['food', 'veg', 'pay']); // Groceries only for what is in it
  // Nothing was a write.
  expect(sent()).toEqual([]);
});

test('Categories: a drag never moves one across the spending/income switch unseen', async () => {
  const { default: CategoriesPage } = await import('@/app/(main)/categories/page');
  const category = (id: string, type: string, parentId: string | null, sortOrder: number) => ({ id, ledgerId: 'personal', parentId, name: id, type, icon: null, color: null, sortOrder });
  // Income shows pay, coupon and gift side by side, but coupon is inside food.
  const categories = [category('food', 'expense', null, 0), category('pay', 'income', null, 1), category('coupon', 'income', 'food', 2), category('gift', 'income', null, 3)];
  const drop = async (id: string, where: 'before' | 'into' | 'after', targetId: string) => {
    dom.setStore({ ...filed, categories });
    dom.calls.length = 0;
    const el = await dom.render(<CategoriesPage />);
    await dom.click(button(el, 'Income'));
    const row = (rowId: string) => el.querySelector(`a[href="/categories/${rowId}"]`)!.closest('[draggable="true"]')!;
    row(targetId).getBoundingClientRect = () => ({ top: 0, height: 100 }) as DOMRect;
    const fire = (on: Element, name: string) => act(() => {
      const event = new window.Event(name, { bubbles: true, cancelable: true });
      Object.assign(event, { clientY: { before: 5, into: 50, after: 95 }[where], dataTransfer: { clearData() {}, setData() {} } });
      on.dispatchEvent(event);
    });
    await fire(row(id), 'dragstart');
    await fire(row(targetId), 'drop');
    return sent().map((c) => (c as unknown as { args: { moves: unknown } }).args.moves);
  };
  // Beside coupon is inside food, out of sight; and coupon would leave food unnoticed.
  expect(await drop('pay', 'after', 'coupon')).toEqual([]);
  expect(await drop('pay', 'before', 'coupon')).toEqual([]);
  expect(await drop('coupon', 'after', 'gift')).toEqual([]);
  expect(await drop('coupon', 'into', 'gift')).toEqual([]);
  // What the page shows is what happens.
  expect(await drop('pay', 'into', 'coupon')).toMatchObject([[{ id: 'pay', parentId: 'coupon' }]]);
  expect(await drop('gift', 'before', 'pay')).toMatchObject([[{ id: 'food', parentId: null }, { id: 'gift', parentId: null }, { id: 'pay', parentId: null }]]);
});

test('coming back to Categories finds the row that was opened, unfolded and focused', async () => {
  const { default: CategoriesPage } = await import('@/app/(main)/categories/page');
  const { default: CategoryPage } = await import('@/app/(main)/categories/[id]/page');
  dom.setStore(filed);
  await dom.render(<CategoryPage />, { params: { id: 'veg' } });
  await dom.render(<CategoriesPage />);
  expect(document.activeElement!.getAttribute('href')).toBe('/categories/veg');
  // Once: the next visit starts at the top.
  const again = await dom.render(<CategoriesPage />);
  expect(again.querySelector('a[href="/categories/veg"]')).toBeNull();
});

test('importing, merging and adding inside a row are in ⋯, by name; deleting asks', async () => {
  const { default: CategoriesPage } = await import('@/app/(main)/categories/page');
  dom.setStore(filed);
  const el = await dom.render(<CategoriesPage />);
  await pressMenuItem(dom, el, en.common.moreActions, en.copy.actionCategories);
  expect(dialog().textContent).toContain(en.copy.titleCategories);
  await dom.click(button(dialog(), 'Cancel'));
  await pressMenuItem(dom, el, 'Actions for Groceries', 'New subcategory');
  expect(dialog().textContent).toContain('Added under "Groceries"');
  await dom.click(button(dialog(), 'Cancel'));
  await pressMenuItem(dom, el, 'Actions for Groceries', 'Delete');
  expect(sent()).toEqual([]);
  expect(dialog().textContent).toContain('Delete Groceries?');
  await dom.click(button(dialog(), 'Delete'));
  expect(sent()).toMatchObject([{ action: 'deleteCategory', args: { id: 'food' } }]);
});

test('Merchants: one used elsewhere says so, on its row and on its page', async () => {
  const { default: MerchantsPage } = await import('@/app/(main)/merchants/page');
  const { default: MerchantPage } = await import('@/app/(main)/merchants/[id]/page');
  dom.setStore(filed);
  expect((await dom.render(<MerchantsPage />)).querySelector('a[href="/merchants/tgt"]')!.textContent).toContain('1 in other ledgers');
  expect((await dom.render(<MerchantPage />, { params: { id: 'tgt' } })).textContent).toContain('1 more in other ledgers');
});

test('a link to something that is gone says so, with a way back', async () => {
  const { default: TagPage } = await import('@/app/(main)/tags/[id]/page');
  dom.setStore(filed);
  const el = await dom.render(<TagPage />, { params: { id: 'gone' } });
  expect(el.querySelector('h1')!.textContent).toBe('Tag not found');
  expect(el.querySelector('a[href="/tags"]')).not.toBeNull();
  expect(dom.visits).toEqual([]);
});

// --- Rules ------------------------------------------------------------------------

test('Rules: names, never ids, also for what was deleted; the switch turns one on and off', async () => {
  const { default: RulesPage } = await import('@/app/(main)/rules/page');
  dom.setStore({
    ...filed,
    rules: [{
      id: 'rule-1', ledgerId: 'personal', name: 'Greens', priority: 10, isActive: true, runOnEdit: false, lastAppliedAt: null,
      condition: { all: [
        { field: 'account_id', op: 'is', value: 'chk' }, { field: 'category_id', op: 'in', value: ['veg', 'cat-gone'] },
        { field: 'counterparty_id', op: 'is', value: 'cp-gone' }, { field: 'kind', op: 'is', value: 'expense' },
      ] },
      actions: [
        { type: 'set_category', categoryId: 'cat-gone' }, { type: 'add_tag', tagId: 'biz' }, { type: 'remove_tag', tagId: 'tag-gone' },
        { type: 'split', splits: [{ fraction: 0.5, categoryId: 'food' }, { fraction: 0.5, categoryId: 'cat-gone' }] },
      ],
    }],
  });
  const el = await dom.render(<RulesPage />);
  const reads = (text: string) => {
    expect(text).toContain('account = Checking AND category in {Groceries › Vegetables, (deleted category)} AND counterparty = (deleted merchant) AND kind = Expense');
    expect(text).toContain('set category → (deleted category)');
    expect(text).toContain('add tag business');
    expect(text).toContain('remove tag (deleted tag)');
    expect(text).toContain('50% → Groceries · 50% → (deleted category)');
    expect(text).not.toMatch(/(cat|cp|tag)-gone|biz|"type"/);
  };
  reads(el.textContent!);

  const toggle = () => el.querySelector('[role="switch"]')!;
  expect(toggle().getAttribute('aria-label')).toBe('Use rule Greens');
  await dom.click(toggle());
  expect(sent()).toMatchObject([{ action: 'updateRule', args: { id: 'rule-1', patch: { isActive: false } } }]);
  expect(toggle().getAttribute('aria-checked')).toBe('false');
  expect(dialog()).toBeNull(); // the switch doesn't open the rule
  await dom.click([...el.querySelectorAll('button')].find((b) => b.textContent!.startsWith('Greens'))!);
  reads(dialog().textContent!);
});

// --- Currencies and rates -------------------------------------------------------------

const rates = {
  ...twoLedgers,
  exchangeRates: [
    { date: '2026-12-20', currency: 'JPY', rate: 0.0064, source: 'manual' },
    { date: '2026-12-22', currency: 'JPY', rate: 0.00625, source: 'ECB' },
    { date: '2026-12-22', currency: 'EUR', rate: 1.1, source: 'ECB' },
  ],
};

test('Currencies: one row each, its rate beside its switch, and the row opens its past rates', async () => {
  const { default: CurrenciesPage } = await import('@/app/(main)/settings/currencies/page');
  const { default: CurrencyPage } = await import('@/app/(main)/settings/currencies/[code]/page');
  dom.setStore(rates);
  const el = await dom.render(<CurrenciesPage />);
  const yen = el.querySelectorAll('a[href="/settings/currencies/JPY"]');
  expect(yen).toHaveLength(1);
  expect(yen[0].textContent).toContain('1 USD = 160 JPY');
  expect(yen[0].querySelector('[role="switch"]')).toBeNull(); // beside it, not inside
  await dom.click(el.querySelector('[role="switch"][aria-label="Use JPY"]')!);
  expect(sent()).toMatchObject([{ action: 'setTrackedCurrencies', args: { codes: ['EUR'] } }]);
  expect(el.querySelector('[aria-label="Use USD"]')).toBeNull();

  const page = await dom.render(<CurrencyPage />, { params: { code: 'JPY' } });
  expect(page.textContent).toMatch(/Dec 22, 2026.*1 USD = 160 JPY.*Dec 20, 2026.*1 USD = 156\.25 JPY/);
});

test('Refresh now says what it did, and the page shows the new rate', async () => {
  const { default: CurrenciesPage } = await import('@/app/(main)/settings/currencies/page');
  const status = { allowed: true, auto: true, lastUpdated: null as string | null, lastFailed: null as string | null };
  let result: object = { kind: 'failed' };
  dom.serve((path, init) => {
    if (path !== 'rates') return undefined;
    if (init?.method === 'GET') return Response.json(status);
    if (init?.method === 'PUT') return Response.json(Object.assign(status, JSON.parse(String(init.body))));
    return Response.json({ result, status, rates: [{ date: '2026-12-22', currency: 'JPY', rate: 0.005, source: 'ECB' }] });
  });
  dom.setStore(rates);
  const el = await dom.render(<CurrenciesPage />);
  const auto = () => el.querySelector(`[role="switch"][aria-label="${en.exchangeRates.auto.label}"]`)!;
  expect(auto().getAttribute('aria-checked')).toBe('true');
  await dom.click(auto());
  expect(auto().getAttribute('aria-checked')).toBe('false');
  expect(dom.calls as unknown[]).toEqual([{ auto: false }]);

  await dom.click(button(el, 'Refresh'));
  expect(el.querySelector('[role="status"]')!.textContent).toBe(en.exchangeRates.auto.unreachable);
  result = { kind: 'done', written: 1, same: 0, kept: 1, missing: ['KPW'] };
  await dom.click(button(el, 'Refresh'));
  expect(el.querySelector('[role="status"]')!.textContent).toBe('Updated 1 rate.Kept a rate you typed.No rate found for KPW.');
  expect(el.textContent).toContain('1 USD = 200 JPY');
  expect((dom.calls as unknown[]).at(-1)).toEqual({ force: true });
});

test('a rate is deleted only after asking, naming its currency and date', async () => {
  const { default: CurrencyPage } = await import('@/app/(main)/settings/currencies/[code]/page');
  dom.setStore(rates);
  const el = await dom.render(<CurrencyPage />, { params: { code: 'JPY' } });
  const trash = () => button(el, 'Delete the JPY rate for 2026-12-20');
  await dom.click(trash());
  expect(dialog().textContent).toContain('JPY');
  expect(dialog().textContent).toContain('2026-12-20');
  await dom.click(button(dialog(), 'Cancel'));
  expect(sent()).toEqual([]);
  await dom.click(trash());
  await dom.click(button(dialog(), 'Delete'));
  expect(sent()).toEqual([{ action: 'deleteExchangeRate', args: { date: '2026-12-20', currency: 'JPY' } }] as never);
});

test('a new rate changes the figures that are converted with it, once the server has answered', async () => {
  const { default: LedgersPage } = await import('@/app/(main)/settings/ledgers/page');
  const { useFinanceStore } = await import('@/lib/store');
  const travelInDollars = { ...rates, displayCurrencyByLedger: { travel: 'USD' } };
  dom.setStore(travelInDollars);
  const el = await dom.render(<LedgersPage />);
  expect(el.textContent).toContain('$680.90');
  dom.answer({ exchangeRates: [{ date: '2026-12-22', currency: 'EUR', rate: 2, source: 'manual' }] });
  await act(async () => {
    useFinanceStore.getState().setExchangeRate({ date: '2026-12-22', currency: 'EUR', rate: 2, source: 'manual' });
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  expect(el.textContent).toContain('$1,238.00');
});

// --- The ledger file --------------------------------------------------------------------

test('restoring asks, and asks again when it would lose changes', async () => {
  const { default: BackupsPage } = await import('@/app/(main)/settings/backups/page');
  dom.setStore();
  dom.answer({ backups: [{ path: '/b/one.bak', name: 'one.bak', size: 2048, createdAt: '2026-12-20T10:00:00Z', kept: true }] });
  const el = await dom.render(<BackupsPage />);
  expect(el.textContent).toContain('2.0 KB · kept copy');
  await dom.click([...el.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Restore the backup of'))!);
  expect(dialog().textContent).toContain('one.bak');
  expect(dom.calls).toEqual([]);

  dom.refuse('error.importOverwrite.unknown');
  await dom.click(button(dialog(), 'Restore'));
  expect(dom.calls as unknown[]).toEqual([{ name: 'one.bak' }]);
  const warning = [...document.querySelectorAll('[role$="dialog"]')].at(-1)!;
  expect(warning.textContent).toContain(en.error.importOverwrite.unknown);
  await dom.click(button(warning, 'Replace anyway'));
  expect((dom.calls as unknown[]).at(-1)).toEqual({ name: 'one.bak', confirmOverwrite: true });
});

test('importing asks, and asks again when it would lose changes', async () => {
  const { default: ImportExportPage } = await import('@/app/(main)/settings/import-export/page');
  dom.setStore();
  // What the page sends is a form with the file, which dom.calls doesn't record.
  const imports: FormData[] = [];
  const fetched = globalThis.fetch;
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true, writable: true,
    value: async (url: unknown, init?: RequestInit) => {
      if (init?.body instanceof FormData) imports.push(init.body);
      return fetched(url as string, init);
    },
  });
  try {
    const el = await dom.render(<ImportExportPage />);
    dom.refuse('error.importOverwrite.unknown');
    const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
    const choose = () => act(() => {
      Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'mine.finch')] });
      input.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    await choose();
    expect(dialog().textContent).toContain('mine.finch');
    await dom.click(button(dialog(), 'Cancel'));
    expect(imports).toHaveLength(0);

    await choose();
    await dom.click(button(dialog(), 'Import'));
    expect(imports.map((form) => [(form.get('file') as File).name, form.get('confirmOverwrite')])).toEqual([['mine.finch', null]]);
    const warning = [...document.querySelectorAll('[role$="dialog"]')].at(-1)!;
    expect(warning.textContent).toContain(en.error.importOverwrite.unknown);
    await dom.click(button(warning, 'Replace anyway'));
    expect(imports.map((form) => form.get('confirmOverwrite'))).toEqual([null, 'true']);
  } finally {
    Object.defineProperty(globalThis, 'fetch', { configurable: true, writable: true, value: fetched });
  }
});

test('starting over with sample data asks first', async () => {
  const { default: AboutPage } = await import('@/app/(main)/settings/about/page');
  dom.setStore();
  const el = await dom.render(<AboutPage />);
  await dom.click(button(el, 'Reset…'));
  expect(dialog().textContent).toContain('This erases all ledgers');
  await dom.click(button(dialog(), 'Cancel'));
  expect(sent()).toEqual([]);
  await dom.click(button(el, 'Reset…'));
  await dom.click(button(dialog(), 'Erase and reset'));
  expect(sent()).toMatchObject([{ action: 'reset' }]);
});

// --- Hidden amounts -----------------------------------------------------------------------

test('with amounts hidden none of these pages prints one', async () => {
  const pages = [
    [await import('@/app/(main)/settings/ledgers/page'), {}],
    [await import('@/app/(main)/settings/ledgers/[id]/page'), { id: 'travel' }],
    [await import('@/app/(main)/categories/[id]/page'), { id: 'food' }],
    [await import('@/app/(main)/merchants/[id]/page'), { id: 'tgt' }],
    [await import('@/app/(main)/tags/[id]/page'), { id: 'biz' }],
  ] as const;
  for (const [{ default: Page }, params] of pages) {
    dom.setStore({ ...filed, accounts: twoLedgers.accounts });
    window.localStorage.setItem('finch.privacy', '1');
    const el = await dom.render(<Page />, { params });
    expect(el.textContent).toContain('••••');
    expect(el.textContent).not.toMatch(/[$€£¥]\s?\d|\d[.,]\d\d\b/);
  }
});

test('a merchant has the same colour on its page and in the picker', async () => {
  const counterparties = [{ id: 'cp-02', name: 'Grab', verified: true }, { id: 'new', name: 'Corner Kiosk', verified: true }];
  const colours = (el: ParentNode) => Object.fromEntries([...el.querySelectorAll<HTMLElement>('[data-slot="merchant-glyph"]')].map((g) => [g.textContent, g.style.background]));
  dom.setStore({ counterparties });
  const { default: MerchantsPage } = await import('@/app/(main)/merchants/page');
  const onPage = colours(await dom.render(<MerchantsPage />));
  expect(Object.keys(onPage).sort()).toEqual(['CO', 'GR']);
  dom.setStore({ counterparties });
  const { MerchantPicker } = await import('@/components/form-pickers');
  await dom.render(<MerchantPicker open onOpenChange={() => {}} onPick={() => {}} />);
  expect(colours(document)).toEqual(onPage);
});

test('a display currency without a rate stays chosen, and the figures say what they are in', async () => {
  dom.setStore({ ...twoLedgers, displayCurrencyByLedger: { travel: 'KWD' } });
  const { default: Page } = await import('@/app/(main)/settings/ledgers/[id]/page');
  const el = await dom.render(<Page />, { pathname: '/settings/ledgers/travel', params: { id: 'travel' } });
  expect(el.textContent).toContain('Net worth€619,00');
  expect(button(el, `${en.settings.ledgers.displayCurrency}: KWD`).textContent).toBe('KWD');
  expect(el.textContent).toContain('There is no rate between KWD and EUR yet');
});
