// The Transactions page over the real write path: its filters and orders, what can be
// done with picked rows, and the calendar, here and on an account's page.

import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import * as React from 'react';
import en from '@/shared/messages/en.json';
import { Toaster } from '@/components/ui/sonner';
import { pressMenuItem, setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import { ledgerServer } from './ledger-server.fixtures';

const dom = setupDom();
const { button, field, pick, search } = formTester(dom);
beforeEach(() => {
  setSystemTime(new Date('2026-12-22T12:00:00'));
  // A phone: the list, not the wide table.
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
});
const consoleError = console.error;
afterEach(() => { setSystemTime(); console.error = consoleError; });

const t = en.activity;
const cal = en.transactionsCalendar;
type Server = Awaited<ReturnType<typeof ledgerServer>>;

const add = (s: Server, merchant: string, amount: number, date: string, over: object = {}) =>
  s.elsewhere('addTransaction', { ledgerId: 'personal', accountId: 'chk', merchant, amount, currency: 'USD', date, time: '10:00', ...over });

/** A ledger with only these rows in it. */
async function stage(prepare: (s: Server) => Promise<unknown>) {
  const server = await ledgerServer(dom);
  await server.exec('DELETE FROM entries');
  await server.exec('UPDATE accounts SET current_balance = 0');
  await prepare(server);
  await server.load();
  return server;
}
async function open(prepare: (s: Server) => Promise<unknown>) {
  const server = await stage(prepare);
  const { default: Page } = await import('@/app/(main)/activity/page');
  const el = await dom.render(<><Page /><Toaster /></>, { pathname: '/activity' });
  return { server, el };
}
const rows = (el: ParentNode) => [...el.querySelectorAll<HTMLElement>('[data-slot="money-row"]')];
/** Rows by the merchants they mention, in the order drawn. */
const shown = (el: ParentNode, names: string[]) => rows(el).map((r) => names.find((n) => r.textContent!.includes(n)) ?? r.textContent);
const settle = () => React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
const menu = (el: ParentNode, item: string) => pressMenuItem(dom, el, en.common.moreActions, item);

describe('filters', () => {
  const NAMES = ['Bakery', 'Cinema', 'Salary', 'Market'];
  const page = async () => {
    const opened = await open(async (s) => {
      await add(s, 'Bakery', -10, '2026-12-01', { categoryId: 'food-coffee', tagIds: ['tag-business'] });
      await add(s, 'Cinema', -20, '2026-12-02', { categoryId: 'enter', tagIds: ['tag-business', 'tag-tax'], accountId: 'cc' });
      await add(s, 'Salary', 900, '2026-12-03');
      await add(s, 'Market', -30, '2026-12-04', { splits: [{ categoryId: 'food', amount: -12 }, { categoryId: 'shop', amount: -18 }] });
      await s.elsewhere('createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 50, date: '2026-12-05' });
    });
    await dom.click(button(t.filter, opened.el));
    const panel = () => opened.el.querySelector<HTMLElement>(`[role="group"][aria-label="${t.filter}"]`)!;
    const choose = async (row: string, query: string) => { await dom.click(field(row, panel())); await pick(query); };
    return { ...opened, panel, choose };
  };

  test('a category takes the ones under it along, and any part of a split', async () => {
    const { el, choose } = await page();
    await choose('Category', 'Food & Dining');
    expect(shown(el, NAMES)).toEqual(['Market', 'Bakery']);
    expect(rows(el)[0].textContent).toContain('−$30.00'); // the whole purchase
    await choose('Category', t.filterPanel.any);
    expect(rows(el)).toHaveLength(5);
  });

  test('an account shows its own side of a transfer, which then counts in the totals', async () => {
    const { el, choose } = await page();
    expect(el.textContent).toContain('Money in +$900.00Money out −$60.00');
    await choose('Account', 'Marcus');
    expect(rows(el)).toHaveLength(1);
    expect(el.textContent).toContain('Money in +$50.00Money out $0.00');
  });

  test('several tags: any of them, or all of them', async () => {
    const { el, panel } = await page();
    await dom.click(field('Tags', panel()));
    await pick('Business');
    await pick('Tax');
    await dom.key('Escape', search());
    expect(shown(el, NAMES)).toEqual(['Cinema', 'Bakery']);
    await dom.click(button(t.filterPanel.tagsMatches.all, panel()));
    expect(shown(el, NAMES)).toEqual(['Cinema']);
    expect(button('Filter, 1 on', el)).toBeTruthy(); // the tags are one filter
  });

  test('money in, a date and an amount narrow together', async () => {
    const { el, panel } = await page();
    await dom.click(button(t.filters.out, panel()));
    await dom.type(panel().querySelector('#filter-fromDate')!, '2026-12-02');
    await dom.type(panel().querySelector('#filter-maxAmount')!, '30');
    expect(shown(el, NAMES)).toEqual(['Market', 'Cinema']);
    expect(button('Filter, 3 on', el)).toBeTruthy();
  });
});

describe('order', () => {
  const NAMES = ['Bakery', 'Cinema', 'Rent', 'Pay'];
  const page = () => open(async (s) => {
    await add(s, 'Rent', -800, '2026-11-05');
    await add(s, 'Bakery', -5, '2026-11-20');
    await add(s, 'Pay', 900, '2026-12-01');
    await add(s, 'Cinema', -20, '2026-12-10');
  });

  for (const [order, grouped, flat] of [
    ['newest', ['Cinema', 'Pay', 'Bakery', 'Rent'], ['Cinema', 'Pay', 'Bakery', 'Rent']],
    ['oldest', ['Rent', 'Bakery', 'Pay', 'Cinema'], ['Rent', 'Bakery', 'Pay', 'Cinema']],
    ['largest', ['Pay', 'Cinema', 'Rent', 'Bakery'], ['Pay', 'Rent', 'Cinema', 'Bakery']],
    ['smallest', ['Cinema', 'Pay', 'Bakery', 'Rent'], ['Bakery', 'Cinema', 'Rent', 'Pay']],
  ] as const) {
    test(`${order}, by month and as one list`, async () => {
      const { el } = await page();
      await menu(el, t.sort[order]);
      expect(shown(el, NAMES)).toEqual([...grouped]);
      await menu(el, t.groupByMonth);
      expect(shown(el, NAMES)).toEqual([...flat]);
      expect(el.textContent).not.toContain('November 2026');
      // The device remembers the grouping, not the order.
      expect(window.localStorage.getItem('finch.transactions.byMonth')).toBe('off');
    });
  }
});

describe('picked rows', () => {
  const bar = (el: ParentNode) => el.querySelector<HTMLElement>(`[role="region"][aria-label="${t.selectMode.regionAria}"]`);
  const question = () => document.querySelector('[role="alertdialog"]')!;
  const toasts = () => [...document.querySelectorAll('[data-sonner-toast]')].map((x) => x.textContent).join('\n');
  const tick = (el: ParentNode, name: string) => dom.click(rows(el).find((r) => r.textContent!.includes(name))!.querySelector('button')!);
  const names = async (s: Server) => (await s.state()).transactions.map((x) => x.merchant).sort();

  test('Delete asks, Cancel keeps them picked, and one Undo brings all of them back', async () => {
    const { server, el } = await open(async (s) => { await add(s, 'Bakery', -10, '2026-12-01'); await add(s, 'Cinema', -20, '2026-12-02'); await add(s, 'Pay', 900, '2026-12-03'); });
    await menu(el, t.select);
    await tick(el, 'Bakery');
    await tick(el, 'Cinema');
    await dom.click(button(en.common.delete, bar(el)!));
    expect(question().textContent).toContain('Delete 2 transactions?');
    await dom.click(button(en.common.cancel, question()));
    expect(server.writes).toEqual([]);
    expect(bar(el)!.textContent).toContain('2 selected');
    await dom.click(button(en.common.delete, bar(el)!));
    await dom.click(button(en.common.delete, question()));
    await settle();
    expect(server.writes).toEqual(['deleteTransactions']);
    expect(await names(server)).toEqual(['Pay']);
    expect(bar(el) === null).toBe(true);
    expect(document.activeElement!.hasAttribute('data-pending-home')).toBe(true);
    expect(toasts()).toContain('2 transactions deleted');
    await dom.click([...document.querySelectorAll('[data-sonner-toast] button')].find((b) => b.textContent === en.undo.action)!);
    await settle();
    expect(await names(server)).toEqual(['Bakery', 'Cinema', 'Pay']);
    expect(await server.audit()).toEqual([]);
  });

  test('half of a transfer between ledgers: the question names the other ledger, and both halves go', async () => {
    const { server, el } = await open((s) => s.elsewhere('createInterledgerTransfer', { fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 100, toAmount: 131, date: '2026-12-03' }));
    await menu(el, t.select);
    await dom.click(button('Select all 1', bar(el)!));
    await dom.click(button(en.common.delete, bar(el)!));
    const family = (await server.state()).ledgers.find((l) => l.id === 'family')!.name;
    expect(question().textContent).toContain(`its other half, in ${family}, is deleted too`);
    await dom.click(button(en.common.delete, question()));
    await settle();
    expect((await server.state()).transactions).toEqual([]);
  });

  test('a transfer shown in part because of an account filter is deleted whole, and the question says so', async () => {
    const { server, el } = await open((s) => s.elsewhere('createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 50, date: '2026-12-05' }));
    await dom.click(button(t.filter, el));
    await dom.click(field('Account', el.querySelector(`[role="group"][aria-label="${t.filter}"]`)!));
    await pick('Marcus');
    await menu(el, t.select);
    await dom.click(button('Select all 1', bar(el)!));
    await dom.click(button(en.common.delete, bar(el)!));
    expect(question().textContent).toContain('only partly shown because of the filter');
    await dom.click(button(en.common.delete, question()));
    await settle();
    expect((await server.state()).transactions).toEqual([]);
  });

  test('a refused delete keeps the question, the rows and what was picked', async () => {
    console.error = () => {};
    const { server, el } = await open((s) => add(s, 'Bakery', -10, '2026-12-01'));
    await menu(el, t.select);
    await tick(el, 'Bakery');
    await dom.click(button(en.common.delete, bar(el)!));
    server.breaks(() => 'refused');
    await dom.click(button(en.common.delete, question()));
    await settle();
    expect(question().textContent).toContain('Delete 1 transaction?');
    expect(bar(el)!.textContent).toContain('1 selected');
    expect(await names(server)).toEqual(['Bakery']);
  });

  test('Confirm is there for pending rows only, and confirms those', async () => {
    const { server, el } = await open(async (s) => {
      await add(s, 'Bakery', -10, '2026-12-01');
      await add(s, 'Phone', -55, '2026-12-18', { status: 'pending' });
      await add(s, 'Gym', -45, '2026-12-19', { status: 'pending' });
    });
    await menu(el, t.select);
    await tick(el, 'Bakery');
    expect(bar(el)!.textContent).not.toContain('Confirm');
    await dom.click(button('Select all 3', bar(el)!));
    await dom.click(button('Confirm 2', bar(el)!));
    await settle();
    expect((await server.state()).transactions.filter((x) => x.pending)).toEqual([]);
    expect(toasts()).toContain('Confirmed 2 transactions');
    expect(bar(el) === null).toBe(true);
    expect(await server.audit()).toEqual([]);
  });

  test('Recategorize files what has one category, and says why the rest stayed', async () => {
    const { server, el } = await open(async (s) => {
      await add(s, 'Bakery', -10, '2026-12-01');
      await s.elsewhere('createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 50, date: '2026-12-05' });
    });
    await menu(el, t.select);
    await dom.click(button('Select all 2', bar(el)!));
    await dom.click(button(t.selectMode.recategorizePlaceholder, bar(el)!));
    await pick('Health');
    await settle();
    expect((await server.find((x) => x.merchant === 'Bakery')).category).toBe('health');
    expect(toasts()).toContain('Set category to Health on 1 transaction');
    expect(toasts()).toContain('1 was left as before');
  });
});

describe('the calendar', () => {
  const cash = (el: ParentNode) => [...el.querySelectorAll('[data-slot="month-cash"] dd')].map((d) => d.textContent);
  const day = (el: ParentNode, date: string) => el.querySelector<HTMLElement>(`[data-day="${date}"]`)!;
  const said = (el: ParentNode, date: string) => day(el, date).getAttribute('aria-label')!;
  const below = (el: ParentNode) => rows(el.querySelector('[data-slot="calendar-rows"]')!);
  /** What the list says over a month: "Money in +$1.00Money out −$2.00". */
  const header = (el: ParentNode, month: string) => {
    const [, moneyIn, moneyOut] = /Money in (\S+?)Money out (\S+)/.exec([...el.querySelectorAll('h2')].find((h) => h.textContent === month)!.parentElement!.textContent!)!;
    return [moneyIn, moneyOut];
  };
  const seed = async (s: Server) => {
    await add(s, 'Pay', 500, '2026-11-15');
    await add(s, 'Dinner', -40.25, '2026-11-15');
    await add(s, 'Return', 10, '2026-11-16', { kind: 'refund', categoryId: 'shop' });
    await add(s, 'Soon', -7, '2026-11-17', { status: 'pending' });
    await s.elsewhere('createTransfer', { fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 80, date: '2026-11-18' });
  };
  const toNovember = async (el: ParentNode) => {
    await dom.click(button(cal.views.calendar, el));
    await dom.click(button(en.monthCalendar.prevMonth, el));
  };

  test('Transactions: the month’s totals are the list’s own, with and without a search', async () => {
    const { el } = await open(seed);
    const list = header(el, 'November 2026');
    await toNovember(el);
    expect(cash(el)).toEqual(list);
    expect(list).toEqual(['+$510.00', '−$40.25']);
    expect(el.textContent).toContain(cal.about.all);
    await dom.click(button(cal.views.list, el));
    await dom.type(el.querySelector('input')!, 'dinner');
    const searched = header(el, 'November 2026');
    await dom.click(button(cal.views.calendar, el));
    expect(cash(el)).toEqual(searched);
    expect(searched).toEqual(['$0.00', '−$40.25']);
    expect(el.textContent).toContain(cal.about.filtered);
  });

  test('Transactions: a day goes by direction, a pending row counts on its day only, a transfer has no figure', async () => {
    const { el } = await open(seed);
    await toNovember(el);
    expect(said(el, '2026-11-15')).toContain('2 transactions, Money in $500.00, Money out $40.25');
    expect(said(el, '2026-11-16')).toContain('Money in $10.00');
    expect(said(el, '2026-11-17')).toContain('Money out $7.00');
    expect(el.textContent).toContain('The days also count 1 pending one.');
    expect(said(el, '2026-11-18')).not.toContain('Money');
    expect(Boolean(day(el, '2026-11-18').querySelector('[data-slot="day-other"]'))).toBe(true);
  });

  test('a day shows its own rows, pressing it again the whole month, and it stays while a row is opened', async () => {
    const { el } = await open(seed);
    await toNovember(el);
    expect(below(el)).toHaveLength(5);
    await dom.click(day(el, '2026-11-15'));
    expect(shown(el.querySelector('[data-slot="calendar-rows"]')!, ['Pay', 'Dinner']).sort()).toEqual(['Dinner', 'Pay']);
    await dom.click(below(el)[0].querySelector('button')!);
    expect(document.querySelectorAll('[data-slot="form-sheet"]')).toHaveLength(1);
    expect(day(el, '2026-11-15').getAttribute('aria-pressed')).toBe('true');
    await dom.click(day(el, '2026-11-02'));
    expect(el.textContent).toContain(cal.nothingOnDay);
    await dom.click(day(el, '2026-11-02'));
    expect(below(el)).toHaveLength(5);
  });

  test('a pending row is confirmed from its day, and Select all takes that day only', async () => {
    const { server, el } = await open(seed);
    await toNovember(el);
    await dom.click(day(el, '2026-11-17'));
    await dom.click(button('Confirm Soon', el));
    await settle();
    await settle();
    await settle(); // for a moment a second press of a key does nothing, wherever it lands
    expect((await server.find((x) => x.merchant === 'Soon')).pending).toBeFalsy();
    expect(cash(el)).toEqual(['+$510.00', '−$47.25']);
    await dom.click(day(el, '2026-11-15'));
    await menu(el, t.select);
    expect(button('Select all 2', el)).toBeTruthy();
  });

  test('an account: transfers count, in the account’s own currency, as in its list', async () => {
    await stage(async (s) => {
      await s.elsewhere('createAccount', { id: 'sgd', ledgerId: 'personal', name: 'Trip', type: 'cash', currency: 'SGD', openingBalance: 0 });
      await add(s, 'Hawker', -12, '2026-11-15', { accountId: 'sgd', currency: 'SGD' });
      await s.elsewhere('createTransfer', { fromAccountId: 'chk', toAccountId: 'sgd', fromAmount: 80, toAmount: 105, date: '2026-11-18' });
    });
    const { default: Layout } = await import('@/app/(main)/accounts/layout');
    const { default: Page } = await import('@/app/(main)/accounts/[id]/page');
    const whole = await dom.render(<Layout><Page /></Layout>, { pathname: '/accounts/sgd', params: { id: 'sgd' } });
    const el = whole.querySelector('[data-slot="column-detail"]')!;
    const list = header(el, 'November 2026');
    await toNovember(el);
    expect(cash(el)).toEqual(list);
    expect(list.map((x) => x.replace(/[^\d.]/g, ''))).toEqual(['105.00', '12.00']);
    expect(said(el, '2026-11-18')).toContain('105.00');
    expect(el.textContent).toContain(cal.about.account);
  });

  test('privacy mode: no figure in a cell, a name, a total or a row', async () => {
    window.localStorage.setItem('finch.privacy', '1');
    const { el } = await open(seed);
    await toNovember(el);
    expect(el.innerHTML).not.toMatch(/500|40\.25|\$\d/);
    expect(day(el, '2026-11-15').querySelectorAll('[data-slot="day-dot"]')).toHaveLength(2);
  });
});
