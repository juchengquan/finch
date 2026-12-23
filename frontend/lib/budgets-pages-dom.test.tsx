// The Budgets list and the open budget, drawn whole in their frame. The frame itself
// is tested in accounts-pages-dom.test.tsx, the figures in budgets/summary.test.ts.

import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import * as React from 'react';
import en from '@/shared/messages/en.json';
import { useFinanceStore } from '@/lib/store';
import { makeTx, pressMenuItem, setupDom } from './dom.fixtures';

const dom = setupDom();
beforeEach(() => setSystemTime(new Date('2026-12-22T12:00:00')));
afterEach(() => setSystemTime());

const act = React.act as (cb: () => void) => Promise<void>;
const t = en.budgets;

const budget = (id: string, name: string, over: object = {}) => ({
  id, ledgerId: 'personal', groupId: null, name, type: 'expense', amount: 100, saved: 0, carryForward: 0, frequency: 'monthly',
  startDate: '2026-10-01', startTime: null, endDate: null, isRecurring: 1, rollover: 0, rolloverLimit: null, pendingAmount: null,
  lastRolledPeriod: null, accountIds: [], categoryIds: ['food'], warningPct: 80, notes: null, icon: null, color: null, ...over,
});
const goal = (id: string, name: string, over: object = {}) => budget(id, name, { type: 'income', isRecurring: 0, categoryIds: [], amount: 2000, saved: 650, ...over });
const group = (id: string, name: string, ledgerId = 'personal') => ({ id, ledgerId, name, color: null, sortOrder: 0 });
const ledger = (id: string, name: string, base = 'USD') => ({ id, name, base, isDefault: id === 'personal' ? 1 : 0, color: null, tagline: null, accounts: 1, txns: 0 });
const LEDGERS = { ledgers: [ledger('personal', 'Personal'), ledger('travel', 'Travel', 'EUR')] };
/** $250 in October, $80 in November, $130 so far in December. */
const SPENT = [
  makeTx({ id: 'dec', amount: -130 }),
  makeTx({ id: 'nov', amount: -80, date: '2026-11-10', merchant: 'Costco' }),
  makeTx({ id: 'oct', amount: -250, date: '2026-10-10', merchant: 'Safeway' }),
];

/** The section as Next draws it: the layout, with the page inside it. */
async function open(id?: string) {
  const { default: Layout } = await import('@/app/(main)/budgets/layout');
  const { default: Page } = id ? await import('@/app/(main)/budgets/[id]/page') : await import('@/app/(main)/budgets/page');
  const el = await dom.render(<Layout><Page /></Layout>, { pathname: id ? `/budgets/${id}` : '/budgets', params: id ? { id } : {} });
  return { el, list: el.querySelector('section')!, detail: el.querySelector('[data-slot="column-detail"]')! };
}
const links = (el: ParentNode) => [...el.querySelectorAll('a[href^="/budgets/"]')].map((a) => a.getAttribute('href')!.slice('/budgets/'.length));
const row = (el: ParentNode, id: string) => el.querySelector<HTMLElement>(`a[href="/budgets/${id}"]`)!;
const button = (el: ParentNode, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!;
const labelled = (el: ParentNode, label: string) => el.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const card = (el: ParentNode) => el.querySelector('[data-slot="budget-summary"]');

test('Budgets: the summary, budgets without a group, then the groups; spending and income in one list', async () => {
  dom.setStore({
    transactions: SPENT,
    budgetGroups: [group('g', 'Essentials'), group('none', 'Nothing here')],
    budgets: [budget('a', 'Groceries', { groupId: 'g' }), goal('car', 'Car'), budget('b', 'Fun', { categoryIds: ['veg'] }), budget('c', 'Orphan', { groupId: 'deleted', categoryIds: ['veg'] })],
  });
  const { list } = await open();
  expect(links(list)).toEqual(['car', 'b', 'c', 'a']);
  expect(list.innerHTML.indexOf('budget-summary')).toBeLessThan(list.innerHTML.indexOf('/budgets/car'));
  expect(card(list)!.textContent).toBe('Monthly budgets1 over$170.00 left to spend$130.00 spent of $300.00Income goals$650.00 saved of $2,000.00');
  expect([...list.querySelectorAll('[data-slot="group-card"] h2 > button')].map((h) => h.textContent)).toEqual(['Essentials$100.00', 'Nothing here']);
  expect(list.textContent).toContain(t.emptyGroup);
  expect(row(list, 'a').textContent).toBe('Groceries$130.00 / $100.00$30.00 overMonthly · 10 days left · 12/01–12/31');
  expect(row(list, 'b').textContent).toBe('Fun$0.00 / $100.00$100.00 leftMonthly · 10 days left · 12/01–12/31');
  expect(row(list, 'car').textContent).toBe('Car$650.00 / $2,000.00$1,350.00 to goIncome goal');
  // Over is a shape and a word, not only red.
  expect(row(list, 'a').querySelector('[data-over]')).not.toBeNull();
  expect(row(list, 'b').querySelector('[data-over]')).toBeNull();
});

test('BudgetBar: over a budget it is not cut off, but shows where the budget ended and what is past it', async () => {
  const { BudgetBar } = await import('@/components/ui/budget-bar');
  const parts = async (used: number, base: number, over: boolean) => {
    const el = await dom.render(<BudgetBar used={used} base={base} over={over} tone="success" />);
    const [track, mark] = el.querySelector('[data-slot="budget-bar"]')!.children as unknown as HTMLElement[];
    const [within, past] = track.children as unknown as HTMLElement[];
    return [within.style.width, Boolean(past), mark ? mark.style.left : null];
  };
  dom.setStore();
  expect(await parts(50, 200, false)).toEqual(['25%', false, null]);
  expect(await parts(200, 200, false)).toEqual(['100%', false, null]);
  expect(await parts(400, 100, true)).toEqual(['25%', true, '25%']);
  // An income goal past its target is full, not over.
  expect(await parts(400, 100, false)).toEqual(['100%', false, null]);
  // Nothing to divide by.
  expect(await parts(0, 0, false)).toEqual(['0%', false, null]);
  expect(await parts(10, 0, true)).toEqual(['0%', true, '0%']);
});

test('Budgets: the card says how many budgets it leaves out, and is not there without budgets', async () => {
  dom.setStore({
    transactions: SPENT,
    budgets: [
      budget('a', 'A'), budget('w', 'Weekly', { frequency: 'weekly', startDate: '2026-12-16', amount: 10 }), budget('y', 'Yearly', { frequency: 'yearly', amount: 5000 }),
      budget('later', 'Later', { startDate: '2027-01-01' }), budget('past', 'Past', { endDate: '2026-11-30' }),
    ],
  });
  const { list } = await open();
  expect(card(list)!.textContent).toBe('Monthly budgets1 over$30.00 over$130.00 spent of $100.00Not counted: 2 not monthly (1 over)Not counted: 2 not running today');
  expect(row(list, 'later').textContent).toEndWith('leftStarts Jan 1, 2027');
  expect(row(list, 'past').textContent).toEndWith('Ended Nov 30, 2026');

  dom.setStore({ transactions: SPENT, budgets: [budget('w', 'Weekly', { frequency: 'weekly', startDate: '2026-12-16', amount: 10 }), budget('a', 'A', { amount: 500 }), budget('b', 'B', { amount: 500 }), goal('car', 'Car')] });
  expect(card((await open()).list)!.textContent).toBe('Monthly budgets$740.00 left to spend$260.00 spent of $1,000.00Income goals$650.00 saved of $2,000.00Not counted: 1 not monthly (1 over)');

  dom.setStore({ budgets: [goal('car', 'Car')] });
  expect(card((await open()).list)!.textContent).toBe('Income goals$650.00 saved of $2,000.00');

  // Repeating income: named by its period, and never put under the spending's.
  const wages = goal('wages', 'Wages', { isRecurring: 1, saved: 0, amount: 4000 });
  dom.setStore({ budgets: [wages, budget('a', 'A')] });
  expect(card((await open()).list)!.textContent).toBe('Monthly budgets$100.00 left to spend$0.00 spent of $100.00Monthly income$0.00 saved of $4,000.00');
  dom.setStore({ budgets: [wages, goal('car', 'Car'), budget('a', 'A')] });
  expect(card((await open()).list)!.textContent).toBe('Monthly budgets$100.00 left to spend$0.00 spent of $100.00Income goals$650.00 saved of $2,000.00Not counted: 1 other income budget');

  dom.setStore({ budgets: [] });
  const empty = (await open()).list;
  expect(card(empty)).toBeNull();
  expect(empty.textContent).toContain('No budgets in Personal yet');
});

test('Budgets: a group’s total only when every budget in it runs over the same period', async () => {
  dom.setStore({
    budgetGroups: [group('same', 'Same'), group('mixed', 'Mixed'), group('kinds', 'Kinds')],
    budgets: [
      budget('a', 'a', { groupId: 'same' }), budget('b', 'b', { groupId: 'same', amount: 50 }),
      budget('c', 'c', { groupId: 'mixed', frequency: 'weekly' }), budget('d', 'd', { groupId: 'mixed', frequency: 'yearly' }),
      budget('e', 'e', { groupId: 'kinds' }), goal('f', 'f', { groupId: 'kinds' }),
    ],
  });
  const { list } = await open();
  expect([...list.querySelectorAll('[data-slot="group-card"] h2 > button')].map((h) => h.textContent)).toEqual(['Same$150.00', 'Mixed', 'Kinds']);

  // Those not running are left out, as on the card, and it says so.
  dom.setStore({
    budgetGroups: [group('g', 'G'), group('done', 'Done')],
    budgets: [
      budget('a', 'a', { groupId: 'g' }), budget('b', 'b', { groupId: 'g', startDate: '2027-01-01', amount: 300 }),
      budget('c', 'c', { groupId: 'done', endDate: '2026-11-30' }),
    ],
  });
  const page = await open();
  expect([...page.list.querySelectorAll('[data-slot="group-card"] h2 > button')].map((h) => h.textContent)).toEqual(['G$100.001 not running', 'Done']);
  expect(card(page.list)!.textContent).toContain('$0.00 spent of $100.00');
});

test('Budgets: a turnover time ends the count when it comes; an own end date does when it is earlier', async () => {
  const store = {
    transactions: SPENT,
    budgets: [budget('t', 'Timed', { startDate: '2026-11-22', startTime: '09:30' }), budget('e', 'Ending', { endDate: '2026-12-24' }), budget('o', 'Old', { endDate: '2026-11-30' })],
  };
  const read = async (time: string) => {
    setSystemTime(new Date(`2026-12-22T${time}:00`));
    dom.setStore(store);
    const { list, detail } = await open('t');
    return { list, detail: detail.textContent! };
  };
  const before = await read('09:29');
  expect(row(before.list, 't').textContent).toContain('Monthly · 1 day left');
  expect(before.detail).toContain('2026/11/22 09:30 – 2026/12/22 09:30');
  expect(before.detail).toContain('1 day left');
  const after = await read('09:30');
  expect(row(after.list, 't').textContent).toEndWith('Monthly · 11/22–12/22');
  expect(after.detail).not.toContain('1 day left');

  // The row doesn't give the period's last day where the budget stops sooner.
  expect(row(after.list, 'e').textContent).toEndWith('Monthly · 3 days left');
  expect(row(after.list, 'o').textContent).toBe('Old$80.00 / $100.00$20.00 leftEnded Nov 30, 2026');
  dom.setStore(store);
  expect((await open('e')).detail.textContent).toContain('3 days leftMonthly · 2026/12/01 – 2026/12/31 · Ends Dec 24, 2026');
  dom.setStore(store);
  const old = (await open('o')).detail;
  expect(old.textContent).toContain('$80.00 of $100.00');
  expect(old.textContent).toContain('Costco');
  expect(old.querySelector('[aria-pressed="true"]')!.getAttribute('aria-label')).toBe('Nov: $80.00 of $100.00');
});

test('Budgets: a closed group stays closed, for its ledger only', async () => {
  const store = {
    ...LEDGERS,
    budgetGroups: [group('g', 'Shared name'), group('t', 'Shared name', 'travel')],
    budgets: [budget('a', 'A', { groupId: 'g' }), budget('b', 'B', { groupId: 't', ledgerId: 'travel' })],
  };
  dom.setStore(store);
  await dom.click(button((await open()).list, 'Shared name'));
  dom.setStore(store);
  const { list } = await open();
  expect(button(list, 'Shared name').getAttribute('aria-expanded')).toBe('false');
  expect(row(list, 'a')).toBeNull();
  expect(window.localStorage.getItem('finch.budgets.closedGroups.personal')).toBe('["g"]');
  expect(dom.calls).toEqual([]);

  window.localStorage.setItem('finch.activeLedger', 'travel');
  dom.setStore(store);
  expect(links((await open()).list)).toEqual(['b']);
});

test('Budgets: reordering moves a budget among the ones beside it, income goals too', async () => {
  dom.setStore({
    budgetGroups: [group('g', 'G')],
    budgets: [budget('a', 'A'), budget('x', 'X', { groupId: 'g' }), goal('car', 'Car')],
  });
  const { list } = await open();
  // One button in the phone's header, one over the list on a wide screen.
  expect([labelled(list, t.reorder), button(list, t.reorder)].every(Boolean)).toBe(true);
  await dom.click(button(list, t.reorder));
  expect(links(list)).toEqual([]);
  // At the end of its group: it says so, does nothing, and keeps the focus.
  const last = labelled(list, 'Move Car down');
  expect([last.getAttribute('aria-disabled'), last.hasAttribute('disabled')]).toEqual(['true', false]);
  await dom.click(last);
  expect(dom.calls).toEqual([]);
  await dom.click(labelled(list, 'Move Car up'));
  expect(dom.calls).toEqual([{ action: 'setBudgetOrder', args: { ledgerId: 'personal', budgetIds: ['car', 'x', 'a'] } }] as never);
  await dom.click(button(list, t.reorderDone));
  expect(links(list)).toEqual(['car', 'a', 'x']);
});

test('Budgets: a new budget, an income goal and a group each have their own menu item', async () => {
  dom.setStore({ budgets: [budget('a', 'A')], budgetGroups: [group('g', 'G')] });
  const { list } = await open();
  const dialog = () => document.querySelector('[data-slot="form-sheet"], [data-slot="dialog-content"]')!;
  const choose = async (item: string) => {
    await dom.click(button(list, t.newButton));
    await dom.click([...document.querySelectorAll('[role="menuitem"]')].find((i) => i.textContent === item)!);
    return dialog().textContent!;
  };
  expect(await choose(t.menu.newGoal)).toContain(en.budgets.form.savedSoFar);
  await dom.click(dialog().querySelector('[aria-label="Close"]')!);
  expect(await choose(t.menu.newBudget)).toContain(en.budgets.form.cycle);
  await dom.click(dialog().querySelector('[aria-label="Close"]')!);
  expect(await choose(t.menu.newGroup)).toContain(t.groupDialog.newTitle);
});

test('Budgets: a group is renamed and deleted from its ⋯ menu', async () => {
  dom.setStore({ budgets: [budget('a', 'A', { groupId: 'g' })], budgetGroups: [group('g', 'G')] });
  const { list } = await open();
  await pressMenuItem(dom, list, 'Group actions: G', t.groupActions.rename);
  const input = document.querySelector<HTMLInputElement>('#bg-name')!;
  await act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'Home');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await dom.click(button(document.querySelector('[data-slot="dialog-content"]')!, en.common.save));
  expect(dom.calls.at(-1)).toEqual({ action: 'updateBudgetGroup', args: { id: 'g', patch: { name: 'Home' } } } as never);
  await pressMenuItem(dom, list, 'Group actions: Home', t.groupActions.delete);
  await dom.click(button([...document.querySelectorAll('[data-slot="dialog-content"]')].at(-1)!, en.common.delete));
  expect(dom.calls.at(-1)).toMatchObject({ action: 'deleteBudgetGroup', args: { id: 'g' } });
  expect(links(list)).toEqual(['a']);
});

test('An open budget is marked in the list; with none open the column says what to do', async () => {
  dom.setStore({ budgets: [budget('a', 'Groceries'), budget('b', 'B')], transactions: SPENT });
  const { list, detail } = await open('a');
  expect([...list.querySelectorAll('[aria-current="page"]')].map((a) => a.getAttribute('href'))).toEqual(['/budgets/a']);
  expect(detail.querySelector('header')!.textContent).toBe('Groceries$30.00 over');
  expect((await open()).detail.textContent).toBe(t.selectBudget);
});

test('Budget page: the figures, the period, what rolled over and the category labels', async () => {
  dom.setStore({ budgets: [budget('a', 'A', { amount: 150, carryForward: 20, categoryIds: ['food', 'veg'], accountIds: ['chk'] })], transactions: SPENT });
  const { detail } = await open('a');
  const text = detail.textContent!;
  for (const part of ['$130.00 of $170.00', '76% used10 days left', 'Monthly · 2026/12/01 – 2026/12/31 · +$20.00 carried over', 'GroceriesVegetablesChecking']) expect(text).toContain(part);
  expect(detail.querySelector('header')!.textContent).toBe('A$40.00 left');
  // Edit and Delete are in the menu alone.
  expect([button(detail, t.detail.edit), button(detail, t.detail.delete)]).toEqual([undefined, undefined] as never);
});

test('Budget page: an income goal says what was saved, and has no cycles', async () => {
  dom.setStore({ budgets: [goal('car', 'Car', { endDate: '2026-12-31' }), goal('done', 'Done', { saved: 2100 })] });
  const { detail } = await open('car');
  expect(detail.querySelector('header')!.textContent).toBe('Car$1,350.00 to go');
  expect(detail.textContent).toContain('$650.00 of $2,000.0033% saved10 days leftIncome goal · 2026/10/01 – 2026/12/31');
  expect(detail.textContent).not.toContain(t.detail.history.title);
  expect((await open('done')).detail.querySelector('header')!.textContent).toBe('DoneTarget reached');
});

test('Budget page: the history shows how far over each period went, and a tapped one its transactions', async () => {
  dom.setStore({ budgets: [budget('a', 'A', { carryForward: 100 })], transactions: SPENT });
  const { detail } = await open('a');
  const bars = () => [...detail.querySelectorAll<HTMLElement>(`[role="group"][aria-label="${t.detail.history.title}"] > button`)];
  expect(bars().map((b) => b.getAttribute('aria-label'))).toEqual(['Oct: $250.00 of $100.00, $150.00 over', 'Nov: $80.00 of $100.00', 'Dec: $130.00 of $200.00']);
  expect(bars().map((b) => b.textContent)).toEqual(['+$150Oct', 'Nov', 'Dec']);
  // One scale for all: the tallest bar is $250, and each period has its own limit on it.
  expect(bars().map((b) => b.querySelector<HTMLElement>('[data-slot="budget-line"]')!.style.bottom)).toEqual(['40%', '40%', '80%']);
  const pressed = () => bars().map((b) => b.getAttribute('aria-pressed'));
  expect(pressed()).toEqual(['false', 'false', 'true']);

  await dom.click(bars()[0]);
  expect(pressed()).toEqual(['true', 'false', 'false']);
  expect(detail.textContent).toContain('October 2026');
  expect(detail.textContent).toContain('2026/10/01 – 2026/10/31$250.00 of $100.00$150.00 over');
  expect(detail.textContent).toContain('Safeway');
  expect(detail.textContent).not.toContain('Target');
  // Back by the bar itself, the current one, or the link.
  for (const back of [() => bars()[0], () => bars()[2], () => button(detail, t.detail.history.backToCurrent)]) {
    if (pressed()[0] === 'false') await dom.click(bars()[0]);
    await dom.click(back());
    expect(pressed()).toEqual(['false', 'false', 'true']);
    expect(detail.textContent).toContain('Target');
  }
  // The link is gone, so the current bar has the focus.
  expect(document.activeElement!.getAttribute('aria-label')).toBe('Dec: $130.00 of $200.00');
});

test('Budget page: a quarter’s bar has its year on a line of its own, in both languages', async () => {
  const store = { budgets: [budget('a', 'A', { frequency: 'quarterly', startDate: '2026-04-01' })] };
  const labels = async () => {
    dom.setStore(store);
    return [...(await open('a')).detail.querySelectorAll('[data-slot="bar-label"]')].map((l) => l.textContent);
  };
  expect(await labels()).toEqual(['Apr', '2026', 'Jul', '2026', 'Oct', '2026']);
  window.localStorage.setItem('finch.locale', 'zh-CN');
  expect(await labels()).toEqual(['4月', '2026', '7月', '2026', '10月', '2026']);
});

test('Budget page: a staged amount says when it starts, and can be cleared there', async () => {
  dom.setStore({ budgets: [budget('a', 'A', { pendingAmount: 650 })] });
  const { list, detail } = await open('a');
  expect(row(list, 'a').textContent).toContain(t.card.pendingAria);
  expect(detail.textContent).toContain('$650.00 from January 2027');
  await dom.click(labelled(detail, t.detail.clearPendingAria));
  expect(dom.calls).toEqual([{ action: 'clearPendingAmount', args: { id: 'a' } }] as never);
  expect(detail.textContent).not.toContain('$650.00');
  expect(document.activeElement!.getAttribute('data-slot')).toBe('detail-title');
  expect(row(list, 'a').textContent).not.toContain(t.card.pendingAria);
});

test('Budget page: deleting closes it, and so does a delete made elsewhere; a stale link says so', async () => {
  dom.setStore({ budgets: [budget('a', 'A'), budget('b', 'B')] });
  let page = await open('a');
  await pressMenuItem(dom, page.detail, 'Actions for A', t.detail.delete);
  await dom.click(button(document.querySelector('[data-slot="dialog-content"]')!, en.common.delete));
  expect(dom.calls).toEqual([{ action: 'removeBudget', args: { id: 'a' } }] as never);
  expect(dom.visits).toEqual(['/budgets']);
  expect(page.detail.textContent).toBe('');

  page = await open('b');
  await act(() => { useFinanceStore.setState({ budgets: [] }); });
  expect(dom.visits).toEqual(['/budgets', '/budgets']);

  page = await open('gone');
  expect(page.detail.textContent).toContain(t.detail.notFound);
  expect(dom.visits).toHaveLength(2);
});

test('A link to another ledger’s budget shows that ledger in this tab only; a picked ledger closes it', async () => {
  window.localStorage.setItem('finch.activeLedger', 'personal');
  dom.setStore({ ...LEDGERS, budgets: [budget('home', 'Home'), budget('trip', 'Trip', { ledgerId: 'travel' })] });
  const { list, detail } = await open('trip');
  expect(detail.querySelector('h1')!.textContent).toBe('Trip');
  expect(detail.textContent).toContain('€100,00');
  expect(links(list)).toEqual(['trip']);
  expect(window.localStorage.getItem('finch.activeLedger')).toBe('personal');
  await act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'finch.activeLedger' })); });
  expect(dom.visits).toEqual(['/budgets']);
  expect(links(list)).toEqual(['home']);
});
