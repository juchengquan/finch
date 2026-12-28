// The Activity page as it is used: its sections, its filter, the review queue, saved
// searches and picking rows. What a row counts for is in lib/activity.test.ts.

import { test, expect, beforeEach, afterEach, setSystemTime } from 'bun:test';
import * as React from 'react';
import en from '@/shared/messages/en.json';
import { makeTx, pressMenuItem, setupDom } from './dom.fixtures';
import { formTester } from './form.fixtures';
import type { Tx } from '@/shared/types/transactions';

const dom = setupDom();
const { field, pick } = formTester(dom);
beforeEach(() => {
  setSystemTime(new Date('2026-12-22T12:00:00'));
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: query.includes('min-width') === wide, addEventListener() {}, removeEventListener() {} }) });
});
afterEach(() => { setSystemTime(); wide = false; });
/** Whether the window is wide enough for the table. */
let wide = false;

const words = en.activity;

async function draw(transactions: Tx[], over: Record<string, unknown> = {}) {
  dom.setStore({ transactions, ...over });
  const { default: ActivityPage } = await import('@/app/(main)/activity/page');
  return dom.render(<ActivityPage />, { pathname: '/activity' });
}
const button = (el: ParentNode, text: string) => {
  const found = [...el.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === text);
  if (!found) throw new Error(`no "${text}": ${[...el.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent).join(' | ')}`);
  return found as HTMLButtonElement;
};
const merchants = (el: ParentNode) => [...el.querySelectorAll('[data-slot="money-row"] [data-part="name"]')].map((n) => n.textContent!.replace('·', ''));
const headings = (el: ParentNode) => [...el.querySelectorAll('h2')].map((h) => h.parentElement!.textContent);
const tag = (id: string, name = id) => ({ id, ledgerId: 'personal', name, color: null });
const saved = (over: object) => window.localStorage.setItem('finch.savedSearches', JSON.stringify([{
  id: 's', ledgerId: 'personal', name: 'Mine', query: '', direction: 'all', tagId: null, fromDate: '', toDate: '', minAmount: null, maxAmount: null, ...over,
}]));

/** Tick a tag in the filter's picker, which stays open for more until it is closed. */
const chooseTag = async (el: ParentNode, name: string) => {
  await dom.click(field('Tags', el));
  await pick(name);
  await dom.key('Escape', document.querySelector('[role="combobox"]')!);
};

const HISTORY = [
  makeTx({ id: 'pay', merchant: 'Acme', kind: 'income', amount: 4000 }),
  makeTx({ id: 'cc', entryId: 'e-c', merchant: 'Costco', amount: -180, accountLegCount: 2, date: '2026-12-13', tags: ['work'] }),
  makeTx({ id: 'ev', entryId: 'e-c', merchant: 'Costco', amount: -64.3, accountLegCount: 2, date: '2026-12-13', tags: ['work'], account: 'sav' }),
  makeTx({ id: 'old', merchant: 'Shell', amount: -30, date: '2026-11-02', reviewedAt: '2026-11-03' }),
  makeTx({ id: 'due', merchant: 'Phone', amount: -55, date: '2026-12-18', pending: true }),
  makeTx({ id: 'later', merchant: 'Rent', amount: -900, date: '2027-01-01', pending: true }),
];

test('to confirm, upcoming, then months with net, in and out; a purchase paid from two accounts once', async () => {
  const el = await draw(HISTORY);
  expect(headings(el)).toEqual([
    `To confirm (1)${words.openPending}`,
    'Upcoming (1)',
    'December 2026Net +$3,755.70Money in +$4,000.00Money out −$244.30',
    'November 2026Net −$30.00Money in $0.00Money out −$30.00',
  ]);
  // What is upcoming is one line until it is opened.
  expect(merchants(el)).toEqual(['Phone', 'Acme', 'Costco', 'Shell']);
});

const upcoming = (el: ParentNode, count = 1) => [...el.querySelectorAll('button')].find((b) => b.textContent === `Upcoming (${count})`);
const POSTED = HISTORY.filter((tx) => !tx.pending);
const RENT = HISTORY.filter((tx) => tx.id === 'later');

test('Upcoming opens and closes, stays as it was left while the page is open, and starts closed again', async () => {
  let el = await draw(HISTORY);
  expect(upcoming(el)!.getAttribute('aria-expanded')).toBe('false');
  await dom.click(upcoming(el)!);
  expect(upcoming(el)!.getAttribute('aria-expanded')).toBe('true');
  expect(merchants(el)).toEqual(['Phone', 'Rent', 'Acme', 'Costco', 'Shell']);
  // To the calendar and back.
  await dom.click(button(el, en.transactionsCalendar.views.calendar));
  await dom.click(button(el, en.transactionsCalendar.views.list));
  expect(merchants(el)).toContain('Rent');
  await dom.click(upcoming(el)!);
  expect(upcoming(el)!.getAttribute('aria-expanded')).toBe('false');
  expect(merchants(el)).not.toContain('Rent');
  // A row confirmed above it.
  await dom.click(upcoming(el)!);
  await dom.click(button(el, 'Confirm Phone'));
  expect(merchants(el)).toContain('Rent');
  el = await draw(HISTORY);
  expect(merchants(el)).not.toContain('Rent');
});

test('Upcoming hides no row that is looked for or that Select all takes', async () => {
  const el = await draw(HISTORY);
  const shows = () => [upcoming(el) === undefined, merchants(el).includes('Rent')];
  const search = el.querySelector('input')!;
  await dom.type(search, 'rent');
  expect(shows()).toEqual([true, true]);
  await dom.type(search, '');
  expect(shows()).toEqual([false, false]);
  // A filter without a search.
  saved({ direction: 'out' });
  const filtered = await draw(HISTORY);
  await dom.click(button(filtered, 'Mine'));
  expect([upcoming(filtered) === undefined, merchants(filtered).includes('Rent')]).toEqual([true, true]);
  // Picking rows.
  window.localStorage.removeItem('finch.savedSearches');
  const picking = await draw(HISTORY);
  await pressMenuItem(dom, picking, en.common.moreActions, words.select);
  expect([upcoming(picking) === undefined, merchants(picking).includes('Rent')]).toEqual([true, true]);
});

test('confirming one of the upcoming rows, when they are all there is, leaves the others where they are', async () => {
  const el = await draw([...RENT, makeTx({ id: 'gym', merchant: 'Gym', amount: -40, date: '2027-01-03', pending: true })]);
  expect(merchants(el)).toEqual(['Gym', 'Rent']);
  dom.answer({ transactions: [...RENT, makeTx({ id: 'gym', merchant: 'Gym', amount: -40, date: '2027-01-03' })] });
  await dom.click(button(el, 'Confirm Gym'));
  expect(upcoming(el)!.getAttribute('aria-expanded')).toBe('true');
  expect(merchants(el)).toEqual(['Rent', 'Gym']);
});

test('with nothing else in the list, Upcoming is open; as the first section it has the link to Pending beside its button', async () => {
  const alone = await draw(RENT);
  expect([upcoming(alone) === undefined, merchants(alone)]).toEqual([true, ['Rent']]);
  expect(headings(alone)).toEqual([`Upcoming (1)${words.openPending}`]);
  const first = await draw([...POSTED, ...RENT]);
  expect(merchants(first)).not.toContain('Rent');
  const link = [...first.querySelectorAll('a')].find((a) => a.textContent === words.openPending)!;
  expect([link.getAttribute('href'), link.closest('button')]).toEqual(['/pending', null]);
});

test('the wide table has the same sections, and names both accounts', async () => {
  wide = true;
  const el = await draw(HISTORY);
  expect(el.querySelector('[data-slot="money-row"]')).toBeNull();
  const lines = [...el.querySelectorAll('tbody tr')].map((tr) => tr.textContent!);
  expect(lines).toHaveLength(4 + 5);
  expect(lines[0]).toContain('To confirm (1)');
  expect(lines[4]).toContain('−$244.30');
  expect(lines.find((l) => l.includes('Costco'))).toContain('Checking, Savings');
  await dom.click(button(el, 'Confirm Phone'));
  expect(dom.calls).toEqual([{ action: 'confirmTransaction', args: { id: 'due' } }] as never);
});

test('one press confirms a row as it is', async () => {
  const el = await draw(HISTORY, { counterparties: [{ id: 'cp', name: 'Phone Co', verified: true }] });
  await dom.click(button(el, 'Confirm Phone'));
  expect(dom.calls).toEqual([{ action: 'confirmTransaction', args: { id: 'due' } }] as never);
  expect(headings(el)[0]).toContain('Upcoming (1)');
});

test('Filter: says how many are on, narrows rows and totals, and Clear takes them all off', async () => {
  const el = await draw(HISTORY, { tags: [tag('work')] });
  const filter = button(el, 'Filter');
  expect(filter.getAttribute('aria-expanded')).toBe('false');
  expect([...el.querySelectorAll('button')].some((b) => b.textContent === 'work' && !b.closest('[data-slot="money-row"]'))).toBe(false);
  await dom.click(filter);
  const panel = document.getElementById(button(el, 'Filter').getAttribute('aria-controls')!)!;
  expect(field('Tags', panel).textContent).toBe('TagsAny');
  await chooseTag(panel, 'work');
  expect(field('Tags', panel).textContent).toBe('Tagswork');
  await dom.type(panel.querySelector('#filter-minAmount')!, '200');
  expect(merchants(el)).toEqual(['Costco']);
  expect(headings(el)).toEqual(['December 2026Net −$244.30Money in $0.00Money out −$244.30']);
  expect(button(el, 'Filter, 2 on')).toBeTruthy();
  await dom.click(button(el, words.clearFilters));
  expect(button(el, 'Filter')).toBeTruthy();
  expect(merchants(el)).toEqual(['Phone', 'Acme', 'Costco', 'Shell']);
});

test('nothing matches: it says so, and one button brings everything back', async () => {
  const el = await draw(HISTORY);
  await dom.type(el.querySelector('input')!, 'zebra');
  expect(el.textContent).toContain(words.empty.filteredTitle);
  await dom.click(button(el, words.clearAll));
  expect(merchants(el)).toEqual(['Phone', 'Acme', 'Costco', 'Shell']);
  expect((await draw([])).textContent).toContain(words.empty.title);
});

test('a saved search whose tag was deleted filters by the rest, says so, and leaves nothing on', async () => {
  saved({ tagId: 'gone', direction: 'out' });
  const { toast } = await import('sonner');
  const before = toast.getHistory().length;
  const el = await draw(HISTORY, { tags: [tag('work')] });
  await dom.click(button(el, 'Mine'));
  expect(button(el, 'Filter, 1 on')).toBeTruthy();
  expect(merchants(el)).toEqual(['Phone', 'Rent', 'Costco', 'Shell']);
  expect(JSON.stringify(toast.getHistory().slice(before))).toContain('was deleted');
  await dom.click(button(el, words.clearFilters));
  expect(merchants(el)).toEqual(['Phone', 'Acme', 'Costco', 'Shell']);
});

test('saving a search, using it and deleting it', async () => {
  const el = await draw(HISTORY, { tags: [tag('work')] });
  await dom.click(button(el, 'Filter'));
  await chooseTag(el, 'work');
  await pressMenuItem(dom, el, en.common.moreActions, words.saveSearch);
  await dom.type(document.querySelector('#saved-search-name')!, 'Work things');
  await dom.click(button(document.querySelector('[role$="dialog"]')!, en.common.save));
  await dom.click(button(el, words.clearFilters));
  await dom.click(button(el, 'Work things'));
  expect(merchants(el)).toEqual(['Costco']);
  await dom.click(button(el, 'Delete saved search Work things'));
  expect(JSON.parse(window.localStorage.getItem('finch.savedSearches')!)).toEqual([]);
});

test('needs review: a transaction counts once, and “Mark all reviewed” marks only what the filter shows', async () => {
  const el = await draw(HISTORY);
  await dom.click(button(el, 'Needs review · 2'));
  expect(merchants(el)).toEqual(['Acme', 'Costco']);
  await dom.type(el.querySelector('input')!, 'costco');
  expect(el.textContent).toContain('1 transaction to review');
  await dom.click(button(el, words.markAllReviewed));
  expect(dom.calls).toEqual([{ action: 'markAllReviewed', args: { ledgerId: 'personal', entryIds: ['e-c'] } }] as never);
  // The rest is still there, and the page says how to get to it.
  expect(button(el, 'Needs review · 1')).toBeTruthy();
  expect(el.textContent).toContain('see the other 1');
  await dom.click(button(el, words.clearAll));
  expect(merchants(el)).toEqual(['Acme']);
});

test('ten or more: “Mark all reviewed” asks first', async () => {
  const el = await draw(Array.from({ length: 10 }, (_, i) => makeTx({ id: `t${i}` })));
  await dom.click(button(el, 'Needs review · 10'));
  await dom.click(button(el, words.markAllReviewed));
  expect(dom.calls).toEqual([]);
  const dialog = document.querySelector('[role$="dialog"]')!;
  expect(dialog.textContent).toContain('Mark 10 transactions reviewed?');
  await dom.click(button(dialog, words.markAllReviewed));
  expect(dom.calls).toHaveLength(1);
  expect(el.textContent).toContain(words.reviewDone.title);
});

test('picking rows: a purchase counts once, and one hidden by a filter is left out', async () => {
  const el = await draw(HISTORY);
  await pressMenuItem(dom, el, en.common.moreActions, words.select);
  expect(el.querySelectorAll('[data-pending-action="confirm"]').length).toBe(0);
  const bar = () => el.querySelector(`[role="region"][aria-label="${words.selectMode.regionAria}"]`)!;
  await dom.click(button(bar(), 'Select all 5'));
  expect(bar().textContent).toContain('5 selected');
  await dom.type(el.querySelector('input')!, 'costco');
  expect(bar().textContent).toContain('1 selected');
  await dom.click(button(bar(), words.selectMode.exitAria));
  expect(bar()).toBeNull();
});

test('recategorizing changes every entry behind a picked row', async () => {
  const card = { groupId: 'g', merchant: 'IKEA' };
  const el = await draw([makeTx({ ...card, id: 'a' }), makeTx({ ...card, id: 'b', account: 'sav' })]);
  await pressMenuItem(dom, el, en.common.moreActions, words.select);
  await dom.click(button(el, 'Select all 1'));
  await dom.click(button(el, words.selectMode.recategorizePlaceholder));
  await pick('Vegetables');
  expect(dom.calls).toEqual([{ action: 'bulkRecategorize', args: { ids: ['a', 'b'], categoryId: 'veg' } }] as never);
});

test('picking ends when another ledger is shown', async () => {
  const ledgers = ['personal', 'family'].map((id) => ({ id, name: id, base: 'USD', isDefault: id === 'personal' ? 1 : 0, color: null, tagline: null, accounts: 1, txns: 1 }));
  const el = await draw([...HISTORY, makeTx({ id: 'theirs', merchant: 'Tesco', ledgerId: 'family' })], { ledgers });
  await pressMenuItem(dom, el, en.common.moreActions, words.select);
  await dom.click(button(el, 'Select all 5'));
  const { writeStored } = await import('@/lib/stored');
  writeStored('sessionStorage', 'finch.tabLedger', 'family');
  await dom.flush();
  expect(merchants(el)).toEqual(['Tesco']);
  // Counted: printing a node of the page when this fails takes for ever.
  expect(el.querySelectorAll('[role="region"]').length).toBe(0);
});

test('another filter starts from the first page again', async () => {
  const el = await draw(Array.from({ length: 450 }, (_, i) => makeTx({ id: `t${i}` })));
  await dom.click(button(el, 'Show more (250 left)'));
  expect(button(el, 'Show more (50 left)')).toBeTruthy();
  await dom.type(el.querySelector('input')!, 'target');
  expect(button(el, 'Show more (250 left)')).toBeTruthy();
});

test('from tablet width the list names the account, but not beside a title that does', async () => {
  const leg = { kind: 'transfer', category: null, entryId: 'e-tr', merchant: 'Transfer' } as const;
  const el = await draw([
    makeTx({ id: 'due', pending: true }), makeTx({ id: 'shop' }),
    makeTx({ ...leg, id: 'out', amount: -50 }), makeTx({ ...leg, id: 'in', account: 'sav', amount: 50 }),
  ]);
  const accounts = [...el.querySelectorAll('[data-slot="money-row"]')].map((r) => r.querySelector('[data-part="account"]'));
  expect(accounts.map((a) => a?.textContent.replace('·', ''))).toEqual(['Checking', 'Checking', undefined]);
  expect(accounts[0]!.className).toContain('max-md:hidden');
});

test('privacy mode prints no amount anywhere on the page', async () => {
  const { MONEY_MASK } = await import('@/lib/money-mask');
  window.localStorage.setItem('finch.privacy', '1');
  for (const isWide of [false, true]) {
    wide = isWide;
    const el = await draw(HISTORY);
    expect(el.textContent).toContain(MONEY_MASK);
    expect(el.textContent).not.toMatch(/\$\d/);
  }
});
