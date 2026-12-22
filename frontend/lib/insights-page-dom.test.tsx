// Insights as a reader uses it: which cards it shows, one period for all of them,
// Customize, the charts by keyboard and in privacy mode, and Breakdown.

import { test, expect, describe, beforeEach, afterEach, setSystemTime } from 'bun:test';
import * as React from 'react';
import { makeTx, setupDom } from '@/lib/dom.fixtures';
import type { Tx } from '@/lib/store';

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

describe('Customize', () => {
  const dialog = () => document.querySelector('[role="dialog"]')!;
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
    globalThis.fetch = (async (url: string) => { asked.push(String(url)); return new Response('x', { status: 500 }); }) as never;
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
