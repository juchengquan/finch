// Insights as a reader uses it: which cards it shows, one period for all of them,
// Customize, the charts by keyboard and in privacy mode, and Breakdown.

import { test, expect, describe, beforeEach, afterEach, setSystemTime } from 'bun:test';
import { finchAnswer } from '@/lib/answer.fixtures';
import * as React from 'react';
import { makeTx, setupDom } from '@/lib/dom.fixtures';
import type { Tx } from '@/shared/types/transactions';

const dom = setupDom();
const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;

const LAYOUT = 'finch.insights.layout';
let wide = false;
let n = 0;

const spend = (category: string | null, amount: number, over: Partial<Tx> = {}) =>
  makeTx({ id: `s${n++}`, category, amount: -amount, nativeAmount: -amount, merchant: 'Shop', ...over });
const earn = (amount: number, over: Partial<Tx> = {}) =>
  makeTx({ id: `i${n++}`, category: 'pay', amount, nativeAmount: amount, kind: 'income', merchant: 'Work', ...over });

const LEDGER_ROWS = () => [
  earn(1000, { date: '2026-12-01' }), spend('food', 300, { date: '2026-12-02' }), spend('rent', 500, { date: '2026-12-03' }),
  earn(1000, { date: '2026-08-01' }), spend('food', 90, { date: '2026-08-02' }),
];
const CATEGORIES = [
  { id: 'food', ledgerId: 'personal', parentId: null, name: 'Groceries', type: 'expense', icon: 'cart', color: '#31a773' },
  { id: 'rent', ledgerId: 'personal', parentId: null, name: 'Rent', type: 'expense', icon: null, color: '#aa3377' },
  { id: 'pay', ledgerId: 'personal', parentId: null, name: 'Salary', type: 'income', icon: null, color: null },
];

beforeEach(() => {
  setSystemTime(new Date('2026-12-22T12:00:00'));
  wide = false;
  (window as unknown as { matchMedia: unknown }).matchMedia = (query: string) => ({
    matches: query.includes('1024') && wide, addEventListener() {}, removeEventListener() {},
  });
  dom.setStore({ transactions: LEDGER_ROWS(), categories: CATEGORIES, budgets: [] });
});
afterEach(() => { setSystemTime(); });

const page = async () => {
  const { default: InsightsPage } = await import('@/app/(main)/insights/page');
  return dom.render(<InsightsPage />, { pathname: '/insights' });
};
const cardsIn = (el: ParentNode) => [...el.querySelectorAll('[data-card]')].map((c) => c.getAttribute('data-card'));
const card = (el: ParentNode, id: string) => el.querySelector(`[data-card="${id}"]`)!;
const button = (el: ParentNode, name: string) =>
  [...el.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)!;
const plot = (el: ParentNode, id: string) => card(el, id).querySelector<HTMLElement>('[role="slider"]')!;
const press = (el: Element, key: string) =>
  act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });

const SIX = ['tips', 'monthlySpending', 'savingsRate', 'netWorth', 'categoryBreakdown', 'forecast'];

describe('which cards', () => {
  test('a phone starts with the six, and says how many more there are', async () => {
    const el = await page();
    expect(cardsIn(el)).toEqual(SIX);
    expect(button(el, '9 more cards')).toBeTruthy();
  });

  test('a wide window has two columns, filled left and right in turn, and more cards', async () => {
    wide = true;
    const el = await page();
    expect(cardsIn(el)).toEqual([
      'tips', 'savingsRate', 'categoryBreakdown', 'cashflow', 'categoryDeltas',
      'monthlySpending', 'netWorth', 'forecast', 'incomeSankey', 'weeklyDigest',
    ]);
  });

  test('every card draws, with data and without', async () => {
    const { INSIGHTS_CARDS } = await import('@/lib/insights-layout');
    window.localStorage.setItem(LAYOUT, JSON.stringify({ order: INSIGHTS_CARDS, hidden: [] }));
    expect(cardsIn(await page())).toEqual([...INSIGHTS_CARDS]);
    // Accounts, and nothing recorded: each card says so, none disappears.
    dom.setStore({ transactions: [], categories: CATEGORIES, budgets: [] });
    window.localStorage.setItem(LAYOUT, JSON.stringify({ order: INSIGHTS_CARDS, hidden: [] }));
    const el = await page();
    expect(cardsIn(el)).toEqual([...INSIGHTS_CARDS]);
    expect(card(el, 'savingsRate').textContent).toContain('No income in Dec 2026.');
    expect(card(el, 'monthlySpending').textContent).toContain('No spending in Jul – Dec 2026.');
  });

  test('a ledger with nothing in it says so instead', async () => {
    dom.setStore({ transactions: [spend('food', 5, { ledgerId: 'travel' })], accounts: [] });
    const el = await page();
    expect(cardsIn(el)).toEqual([]);
    expect(el.textContent).toContain('No insights yet');
  });
});

describe('one period', () => {
  test('starts at six months, and every chart over time follows the switch', async () => {
    window.localStorage.setItem(LAYOUT, JSON.stringify({ order: ['monthlySpending', 'monthlyIncome', 'cashflow', 'netWorth', 'netWorthExplained'], hidden: [] }));
    const el = await page();
    const charts = ['monthlySpending', 'monthlyIncome', 'cashflow', 'netWorth', 'netWorthExplained'];
    for (const id of charts) expect(plot(el, id).getAttribute('aria-valuemax')).toBe('6');
    expect(button(el, '6M6 months').getAttribute('aria-pressed')).toBe('true');
    await dom.click(button(el, '3M3 months'));
    for (const id of charts) {
      expect(plot(el, id).getAttribute('aria-valuemax')).toBe('3');
      expect(card(el, id).textContent).toContain('Oct – Dec 2026');
    }
  });

  test('cards about something else name it', async () => {
    const el = await page();
    for (const id of ['savingsRate', 'categoryBreakdown', 'forecast']) expect(card(el, id).textContent).toContain('Dec 2026');
  });
});

describe('the figures', () => {
  test('savings rate, categories and forecast', async () => {
    const el = await page();
    expect(card(el, 'savingsRate').textContent).toContain('20%');
    const rows = [...card(el, 'categoryBreakdown').querySelectorAll('li')].map((li) => li.textContent);
    expect(rows).toEqual(['Rent63%$500.00', 'Groceries38%$300.00']);
    expect(card(el, 'forecast').textContent).toContain('$800.00');
  });

  test('more spent than earned is below zero, with a minus sign', async () => {
    dom.setStore({ transactions: [earn(100), spend('food', 105)], categories: CATEGORIES, budgets: [] });
    expect(card(await page(), 'savingsRate').textContent).toContain('−5%');
  });
});

describe('the charts', () => {
  test('arrow keys read it month by month', async () => {
    const el = await page();
    const slider = plot(el, 'monthlySpending');
    expect(slider.getAttribute('aria-label')).toBe('Monthly spending');
    expect(slider.tabIndex).toBe(0);
    expect(slider.getAttribute('aria-valuetext')).toBe('Dec 2026: $800.00');
    for (let i = 0; i < 4; i++) await press(slider, 'ArrowLeft');
    expect(slider.getAttribute('aria-valuetext')).toBe('Aug 2026: $90.00');
    await press(slider, 'Home');
    expect(slider.getAttribute('aria-valuetext')).toBe('Jul 2026: $0.00');
    await press(slider, 'ArrowLeft');
    expect(slider.getAttribute('aria-valuenow')).toBe('1');
    await press(slider, 'End');
    expect(slider.getAttribute('aria-valuetext')).toBe('Dec 2026: $800.00');
  });

  // A plot 600 wide: a hundred for each of the six months.
  const touch = async (slider: HTMLElement, moves: [type: string, x: number, y?: number][]) => {
    slider.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 160 }) as DOMRect;
    for (const [type, clientX, clientY = 50] of moves) {
      await act(async () => {
        slider.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', clientX, clientY }));
      });
    }
  };
  const month = (slider: Element) => slider.getAttribute('aria-valuetext')!.split(':')[0];

  test('a swipe that scrolls the page picks no month, and keeps the one tapped before', async () => {
    const slider = plot(await page(), 'monthlySpending');
    const swipe: [string, number, number?][] = [['pointerdown', 150, 100], ['pointermove', 152, 80], ['pointercancel', 152, 60]];
    for (const step of swipe) {
      await touch(slider, [step]);
      expect(month(slider)).toBe('Dec 2026');
    }
    await touch(slider, [['pointerdown', 350], ['pointerup', 351]]);
    expect(month(slider)).toBe('Oct 2026');
    await touch(slider, swipe);
    expect(month(slider)).toBe('Oct 2026');
  });

  test('a finger moved sideways reads along', async () => {
    const slider = plot(await page(), 'monthlySpending');
    await touch(slider, [['pointerdown', 50], ['pointermove', 150]]);
    expect(month(slider)).toBe('Aug 2026');
    await touch(slider, [['pointermove', 250]]);
    expect(month(slider)).toBe('Sep 2026');
  });

  test('a picked month stays that month when the period changes, or goes', async () => {
    const el = await page();
    const slider = plot(el, 'monthlySpending');
    // As a browser does: the press takes the focus from the chart, then clicks.
    const press = async (name: string) => {
      await act(async () => { button(el, name).focus(); });
      await dom.click(button(el, name));
    };
    await act(async () => { slider.focus(); });
    await touch(slider, [['pointerdown', 150], ['pointerup', 150]]);
    expect(month(slider)).toBe('Aug 2026');
    await press('1Y1 year');
    expect(document.activeElement === slider).toBe(false);
    expect(month(slider)).toBe('Aug 2026');
    await press('3M3 months');
    expect(month(slider)).toBe('Dec 2026');
  });

  test('a mouse only looks: the picked month is back when it leaves', async () => {
    const slider = plot(await page(), 'monthlySpending');
    slider.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 160 }) as DOMRect;
    const mouse = (type: string, clientX: number) => act(async () => {
      slider.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', clientX, clientY: 50 }));
    });
    await press(slider, 'ArrowLeft');
    expect(month(slider)).toBe('Nov 2026');
    await mouse('pointermove', 50);
    expect(month(slider)).toBe('Jul 2026');
    await mouse('pointerout', 700); // React's pointerleave
    expect(month(slider)).toBe('Nov 2026');
  });

  test('a table carries the same figures', async () => {
    const el = await page();
    const last = [...card(el, 'monthlySpending').querySelectorAll('tbody tr')].at(-1)!;
    expect([...last.children].map((c) => c.textContent)).toEqual(['Dec 2026', '$800.00']);
  });

  test('privacy mode hides the axis with the amounts', async () => {
    const { INSIGHTS_CARDS } = await import('@/lib/insights-layout');
    window.localStorage.setItem(LAYOUT, JSON.stringify({ order: INSIGHTS_CARDS, hidden: [] }));
    expect(card(await page(), 'monthlySpending').textContent).toContain('$600');
    window.localStorage.setItem('finch.privacy', '1');
    const el = await page();
    expect(el.textContent).not.toMatch(/\$\s?\d/);
    expect(cardsIn(el)).toEqual([...INSIGHTS_CARDS]);
    expect(plot(el, 'monthlySpending').getAttribute('aria-valuetext')).toBe('Dec 2026: ••••');
  });
});

describe('foreign money', () => {
  const only = (...ids: string[]) => window.localStorage.setItem(LAYOUT, JSON.stringify({ order: ids, hidden: [] }));
  const RATES = [{ date: '2026-12-01', currency: 'EUR', rate: 2, source: 'manual' }];
  const account = (id: string, currency: string, balance: number) => ({
    id, ledgerId: 'personal', name: id, currency, type: 'cash', color: null, groupId: null, balance,
    openingBalance: 0, openingBalanceBase: 0, isActive: true, includeInNetWorth: 1, sortOrder: 0,
  });

  test('a chart is drawn and read in the display currency', async () => {
    dom.setStore({ transactions: LEDGER_ROWS(), categories: CATEGORIES, budgets: [], exchangeRates: RATES, displayCurrencyByLedger: { personal: 'EUR' } });
    const chart = card(await page(), 'monthlySpending');
    // $800 is €400: the axis stops there, and the bar reaches the top.
    expect(chart.querySelector('[role="slider"]')!.getAttribute('aria-valuetext')).toBe('Dec 2026: €400,00');
    expect(chart.textContent).toContain('€400');
    expect(chart.textContent).not.toContain('€800');
    expect([...chart.querySelectorAll<HTMLElement>('[style*="var(--primary)"]')].at(-1)!.style.height).toBe('100%');
  });

  test('net worth adds a euro account at its rate', async () => {
    only('netWorth', 'netWorthByType');
    dom.setStore({ transactions: [], categories: [], budgets: [], exchangeRates: RATES, accounts: [account('usd', 'USD', 100), account('eur', 'EUR', 50)] });
    const el = await page();
    expect(plot(el, 'netWorth').getAttribute('aria-valuetext')).toBe('Dec 2026: $200.00');
    expect(card(el, 'netWorthByType').textContent).toContain('$200.00');
  });

  test('the forecast adds a euro bill at its rate', async () => {
    only('forecast');
    dom.setStore({
      transactions: [], categories: [], budgets: [], exchangeRates: RATES, accounts: [account('eur', 'EUR', 50)],
      scheduled: [{
        id: 'bill', ledgerId: 'personal', name: 'Bill', type: 'expense', amount: 30, accountId: 'eur', frequency: 'monthly',
        dayOfMonth: 28, startDate: '2026-12-28', next: '2026-12-28', isActive: true, autoPost: false,
      }],
    });
    expect(card(await page(), 'forecast').textContent).toContain('Upcoming scheduled$60.00');
  });
});

describe('Net worth explained', () => {
  test('what was earned stands above zero and what was spent below it', async () => {
    window.localStorage.setItem(LAYOUT, JSON.stringify({ order: ['netWorthExplained'], hidden: [] }));
    dom.setStore({ transactions: [earn(1000), spend('food', 1000)], categories: CATEGORIES, budgets: [] });
    const el = await page();
    expect(plot(el, 'netWorthExplained').getAttribute('aria-valuetext')).toBe('Dec 2026: Income $1,000.00, Spent −$1,000.00, Net $0.00');
    const bar = (token: string) => plot(el, 'netWorthExplained').querySelector<HTMLElement>(`[style*="var(--${token})"]`)!;
    expect([bar('success').style.top, bar('success').style.height]).toEqual(['0%', '50%']);
    expect([bar('negative').style.top, bar('negative').style.height]).toEqual(['50%', '50%']);
  });

  test('a sliver has no gap drawn over it', async () => {
    window.localStorage.setItem(LAYOUT, JSON.stringify({ order: ['netWorthExplained'], hidden: [] }));
    const adjust = (amount: number) => makeTx({ id: `a${n++}`, category: null, amount, nativeAmount: amount, kind: 'adjustment' });
    const gaps = async (amount: number) => {
      dom.setStore({ transactions: [earn(10000), adjust(amount)], categories: CATEGORIES, budgets: [] });
      return plot(await page(), 'netWorthExplained').querySelectorAll('[data-slot="gap"]').length;
    };
    expect(await gaps(5000)).toBe(1);
    expect(await gaps(100)).toBe(0);
  });
});

describe('Money flow', () => {
  test('a refunded category is listed, so the rows add up to the income', async () => {
    window.localStorage.setItem(LAYOUT, JSON.stringify({ order: ['incomeSankey'], hidden: [] }));
    dom.setStore({
      transactions: [earn(3000), spend('food', 1000), makeTx({ id: 'back', category: 'rent', amount: 75, nativeAmount: 75, kind: 'refund' })],
      categories: CATEGORIES, budgets: [],
    });
    const rows = [...card(await page(), 'incomeSankey').querySelectorAll('li')].map((li) => li.textContent);
    expect(rows).toEqual(['Groceries$1,000.00', 'Saved$2,075.00', 'Rentrefunded−$75.00']);
  });
});

describe('What if…', () => {
  const only = () => window.localStorage.setItem(LAYOUT, JSON.stringify({ order: ['whatIf'], hidden: [] }));

  test('says so while there is no full month to go by', async () => {
    only();
    dom.setStore({ transactions: [spend('food', 50)], categories: CATEGORIES, budgets: [] });
    expect(card(await page(), 'whatIf').textContent).toContain('Based on this month so far');
    only();
    dom.setStore({ transactions: [spend('food', 50, { date: '2026-11-05' })], categories: CATEGORIES, budgets: [] });
    expect(card(await page(), 'whatIf').textContent).toContain('Based on the last full month');
  });

  test('a cut stays while Breakdown is open', async () => {
    only();
    dom.setStore({ transactions: [spend('food', 50)], categories: CATEGORIES, budgets: [] });
    const el = await page();
    const slider = () => card(el, 'whatIf').querySelector<HTMLInputElement>('input[type="range"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(slider()), 'value')!.set!.call(slider(), '20');
      slider().dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(slider().value).toBe('20');
    const tab = (name: string) => [...el.querySelectorAll('[role="tab"]')].find((x) => x.textContent === name)!;
    await dom.click(tab('Breakdown'));
    await dom.click(tab('Trends'));
    expect(slider().value).toBe('20');
  });
});

describe('Customize', () => {
  const dialog = () => document.querySelector('[role$="dialog"]')!;
  const names = () => [...dialog().querySelectorAll('li')].map((li) => li.getAttribute('data-id'));
  const open = async () => {
    const el = await page();
    await dom.click(button(el, 'Customize'));
    return el;
  };
  const saved = () => JSON.parse(window.localStorage.getItem(LAYOUT)!);

  test('a switch hides a card at once, and the choice is kept', async () => {
    const el = await open();
    await dom.click(dialog().querySelector('[aria-label="Show Net worth"]')!);
    expect(cardsIn(el)).toEqual(SIX.filter((id) => id !== 'netWorth'));
    expect(cardsIn(await page())).toEqual(SIX.filter((id) => id !== 'netWorth'));
  });

  test('the arrow buttons move a card, keep the focus and say where it went', async () => {
    const el = await open();
    const down = button(dialog(), 'Move Highlights down');
    down.focus();
    await dom.click(down);
    expect(names().slice(0, 2)).toEqual(['monthlySpending', 'tips']);
    expect(cardsIn(el)).toEqual(['monthlySpending', 'tips', ...SIX.slice(2)]);
    expect((document.activeElement as HTMLElement)?.getAttribute('aria-label') === 'Move Highlights down').toBe(true);
    expect(dialog().querySelector('[role="status"]')!.textContent).toBe('Highlights moved to 2 of 15');
  });

  test('the list follows a card moved with the buttons', async () => {
    await open();
    const seen: (string | null)[] = [];
    const proto = HTMLElement.prototype as { scrollIntoView?: unknown };
    const before = Object.getOwnPropertyDescriptor(proto, 'scrollIntoView');
    proto.scrollIntoView = function (this: HTMLElement, how: { block?: string }) { if (how?.block === 'nearest') seen.push(this.getAttribute('data-id')); };
    try {
      await dom.click(button(dialog(), 'Move Highlights down'));
    } finally {
      if (before) Object.defineProperty(proto, 'scrollIntoView', before);
      else delete proto.scrollIntoView;
    }
    expect(seen).toEqual(['tips']);
  });

  test('Escape during a drag puts the card back and leaves the dialog open', async () => {
    await open();
    const at = (type: string, clientY: number) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientY });
    const escape = () => act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => { dialog().querySelector('[data-id="tips"] [data-slot="grip"]')!.dispatchEvent(at('pointerdown', 100)); });
    await act(async () => { window.dispatchEvent(at('pointermove', 300)); });
    await escape();
    await act(async () => { window.dispatchEvent(at('pointerup', 300)); });
    expect(names()[0]).toBe('tips');
    expect(window.localStorage.getItem(LAYOUT)).toBeNull();
    // With nothing dragged it closes, so the key did reach the dialog's own handling.
    await escape();
    expect(document.querySelector('[role$="dialog"]') === null).toBe(true);
  });

  test('at the top, up does nothing and stays reachable', async () => {
    await open();
    const up = button(dialog(), 'Move Highlights up');
    expect(up.getAttribute('aria-disabled')).toBe('true');
    expect(up.disabled).toBe(false);
    await dom.click(up);
    expect(names()[0]).toBe('tips');
    expect(window.localStorage.getItem(LAYOUT)).toBeNull();
  });

  const drag = async (id: string, by: number, end = 'pointerup') => {
    const at = (type: string, clientY: number) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientY });
    await act(async () => { dialog().querySelector(`[data-id="${id}"] [data-slot="grip"]`)!.dispatchEvent(at('pointerdown', 100)); });
    await act(async () => { window.dispatchEvent(at('pointermove', 100 + by)); });
    await act(async () => { window.dispatchEvent(at(end, 100 + by)); });
  };

  test('dragging by the grip drops it where it was let go', async () => {
    await open();
    await drag('tips', 2 * 52 + 10);
    expect(names().slice(0, 3)).toEqual(['monthlySpending', 'savingsRate', 'tips']);
    expect(saved().order[2]).toBe('tips');
  });

  test('a row dragged past the end stays inside the list', async () => {
    await open();
    const at = (type: string, clientY: number) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientY });
    const row = dialog().querySelector<HTMLElement>('[data-id="forecast"]')!;
    await act(async () => { row.querySelector('[data-slot="grip"]')!.dispatchEvent(at('pointerdown', 100)); });
    await act(async () => { window.dispatchEvent(at('pointermove', 5000)); });
    expect(row.style.transform).toBe(`translateY(${9 * 52}px)`);
    await act(async () => { window.dispatchEvent(at('pointerup', 5000)); });
    expect(names().at(-1)).toBe('forecast');
  });

  test('a drag the browser takes away changes nothing', async () => {
    await open();
    await drag('tips', 150, 'pointercancel');
    expect(names()[0]).toBe('tips');
    expect(window.localStorage.getItem(LAYOUT)).toBeNull();
  });

  test('reset brings the starting cards back, and has nothing to do before a change', async () => {
    const el = await open();
    expect(button(dialog(), 'Reset').getAttribute('aria-disabled')).toBe('true');
    await dom.click(dialog().querySelector('[aria-label="Show What if…"]')!);
    expect(cardsIn(el)).toContain('whatIf');
    await dom.click(button(dialog(), 'Reset'));
    expect(cardsIn(el)).toEqual(SIX);
    expect(window.localStorage.getItem(LAYOUT)).toBeNull();
  });

  test('with every card off, the page says where to turn some on', async () => {
    const { INSIGHTS_CARDS } = await import('@/lib/insights-layout');
    window.localStorage.setItem(LAYOUT, JSON.stringify({ order: INSIGHTS_CARDS, hidden: INSIGHTS_CARDS }));
    expect((await page()).textContent).toContain('No cards shown');
  });
});

describe('highlights', () => {
  test('folded, the first one shows; opening is remembered', async () => {
    const el = await page();
    const tips = () => card(el, 'tips').querySelectorAll('li').length;
    expect(tips()).toBe(1);
    const toggle = card(el, 'tips').querySelector('button')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await dom.click(toggle);
    expect(tips()).toBeGreaterThan(1);
    expect(card(await page(), 'tips').querySelectorAll('li').length).toBeGreaterThan(1);
  });
});

describe('Breakdown', () => {
  const breakdown = async (el: ParentNode) => {
    await dom.click([...el.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent === 'Breakdown')!);
  };
  const rows = (el: ParentNode) => [...el.querySelectorAll('[role="listitem"]')].map((r) => r.textContent);

  test('the same month and figures as the category card', async () => {
    const el = await page();
    await dom.click(button(el, 'See all categories'));
    expect(rows(el)).toEqual(['Rent63%$500.00', 'Groceries38%$300.00']);
    expect(el.textContent).toContain('$800.00');
    expect((document.activeElement as HTMLElement).textContent).toBe('Breakdown');
  });

  test('money without a category and money back are listed, so the rows add up', async () => {
    dom.setStore({
      transactions: [spend('food', 60), spend(null, 15), makeTx({ id: 'back', category: 'rent', amount: 20, nativeAmount: 20, kind: 'refund' })],
      categories: CATEGORIES, budgets: [],
    });
    const el = await page();
    await breakdown(el);
    expect(rows(el)).toEqual(['Groceries80%$60.00', 'Uncategorized20%$15.00', 'Rentrefunded−$20.00']);
    expect(el.textContent).toContain('$55.00');
  });

  test('a bill already entered for next month does not open it there', async () => {
    dom.setStore({ transactions: [...LEDGER_ROWS(), spend('food', 5, { date: '2027-01-05', pending: true })], categories: CATEGORIES, budgets: [] });
    const el = await page();
    await breakdown(el);
    expect(el.querySelector('[aria-label="Month"]')!.textContent).toContain('Dec 2026');
  });

  test('exports the month as CSV and as PDF', async () => {
    const asked: string[] = [];
    const before = globalThis.fetch;
    globalThis.fetch = (async (url: string) => { asked.push(String(url)); return finchAnswer('x', { status: 500 }); }) as never;
    try {
      const el = await page();
      await breakdown(el);
      await dom.click(button(el, 'Export CSV'));
      await dom.click(button(el, 'Export PDF'));
    } finally {
      globalThis.fetch = before;
    }
    expect(asked.some((u) => u.includes('export/transactions?ledger=personal&month=2026-12'))).toBe(true);
    expect(asked.some((u) => u.includes('export/report?ledger=personal&from=2026-12-01&to=2026-12-31&locale=en'))).toBe(true);
  });
});
