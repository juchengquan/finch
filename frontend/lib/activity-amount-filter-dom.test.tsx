// The amount limits of the Transactions filter, in a ledger shown in another currency.

import { beforeEach, expect, test } from 'bun:test';
import en from '@/shared/messages/en.json';
import { makeTx, pressMenuItem, setupDom } from './dom.fixtures';

const dom = setupDom();
const words = en.activity;
const STORED = 'finch.savedSearches';
// A phone: the list, not the table.
beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
});

/** A dollar ledger shown in yen, 0.0064 dollars each: ¥2,652, ¥8,894 and ¥469. */
async function draw(display = 'JPY') {
  dom.setStore({
    transactions: [makeTx({ id: 'a', merchant: 'Lunch', amount: -16.97 }), makeTx({ id: 'b', merchant: 'Shoes', amount: -56.92 }), makeTx({ id: 'c', merchant: 'Bus', amount: -3 })],
    exchangeRates: [],
    displayCurrencyByLedger: { personal: display },
  });
  const { default: ActivityPage } = await import('@/app/(main)/activity/page');
  const el = await dom.render(<ActivityPage />, { pathname: '/activity' });
  const button = (text: string, root: ParentNode = el) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === text)!;
  const shown = () => [...el.querySelectorAll('[data-slot="money-row"] [data-part="name"]')].map((n) => n.textContent!.replace('·', ''));
  const limit = (key: 'min' | 'max') => el.querySelector<HTMLInputElement>(`#filter-${key}Amount`)!;
  const label = (key: 'min' | 'max') => el.querySelector(`label[for="filter-${key}Amount"]`)!.textContent;
  return { el, button, shown, limit, label };
}

test('a limit is in the currency the list shows, and says so', async () => {
  const { el, button, shown, limit, label } = await draw();
  expect(el.textContent).toContain('−¥2,652');
  await dom.click(button('Filter'));
  expect([label('min'), label('max')]).toEqual(['Min amount (JPY)', 'Max amount (JPY)']);
  await dom.type(limit('min'), '1000');
  expect(shown()).toEqual(['Lunch', 'Shoes']);
  await dom.type(limit('max'), '2652');
  expect(shown()).toEqual(['Lunch']);
});

test('a limit takes a decimal comma', async () => {
  const { button, shown, limit } = await draw('USD');
  await dom.click(button('Filter'));
  for (const key of '16,98') await dom.type(limit('min'), limit('min').value + key);
  expect([limit('min').value, shown()]).toEqual(['16,98', ['Shoes']]);
});

test('a saved search keeps the currency it was typed in', async () => {
  const first = await draw();
  await dom.click(first.button('Filter'));
  await dom.type(first.limit('min'), '1000');
  await pressMenuItem(dom, first.el, en.common.moreActions, words.saveSearch);
  await dom.type(document.querySelector('#saved-search-name')!, 'Big');
  await dom.click(first.button(en.common.save, document.querySelector('[role$="dialog"]')!));
  expect(JSON.parse(window.localStorage.getItem(STORED)!)).toMatchObject([{ minAmount: 1000, amountCurrency: 'JPY' }]);

  const later = await draw('USD');
  await dom.click(later.button('Big'));
  expect(later.shown()).toEqual(['Lunch', 'Shoes']);
});

test('one saved before limits had a currency still means the ledger’s own', async () => {
  window.localStorage.setItem(STORED, JSON.stringify([{ id: 's', ledgerId: 'personal', name: 'Over 20', minAmount: 20, maxAmount: null }]));
  const { button, shown, limit, label } = await draw();
  await dom.click(button('Over 20'));
  expect(shown()).toEqual(['Shoes']);
  await dom.click(button('Filter, 1 on'));
  expect([label('min'), limit('min').value]).toEqual(['Min amount (USD)', '20']);
  // Typed on, it stays in dollars; emptied, a new limit is in what the list shows.
  await dom.type(limit('min'), '2');
  expect([label('min'), shown().length]).toEqual(['Min amount (USD)', 3]);
  await dom.type(limit('min'), '');
  expect(label('min')).toBe('Min amount (JPY)');
});
