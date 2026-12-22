// That the pages actually use what the shared pieces offer. The pieces have
// their own tests; these fail when a page stops passing something on.

import { test, expect, beforeEach, afterEach, setSystemTime } from 'bun:test';
import * as React from 'react';
import en from '@/messages/en.json';
import { detailsOf, makeTx, pressMenuItem, setupDom } from './dom.fixtures';
import { SIDEBAR_ATTRIBUTE, SIDEBAR_SCRIPT, SIDEBAR_STORAGE_KEY } from '@/lib/sidebar-state';

const dom = setupDom();
beforeEach(() => setSystemTime(new Date('2026-12-22T12:00:00')));
afterEach(() => setSystemTime());

const act = React.act as (cb: () => void) => Promise<void>;

const rows = (el: ParentNode) => [...el.querySelectorAll<HTMLElement>('[data-slot="money-row"]')];
const slot = (row: ParentNode, name: string) => row.querySelector(`[data-slot="${name}"]`);
const button = (el: ParentNode, text: string) => {
  const found = [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
  if (!found) throw new Error(`no button "${text}"`);
  return found;
};

/** A euro account in the dollar ledger, holding €100. */
const euro = {
  id: 'eur', ledgerId: 'personal', name: 'Euro', currency: 'EUR', type: 'savings', color: null, groupId: null, balance: 100,
  openingBalance: 0, openingBalanceBase: 0, isActive: true, includeInNetWorth: 1, sortOrder: 0,
};

test('Account page: each row shows its amount and the balance after it, both in the account’s currency', async () => {
  const { default: AccountPage } = await import('@/app/(main)/accounts/[id]/page');
  const on = (id: string, date: string, over: object) => makeTx({ id, date, account: 'eur', currency: 'EUR', ...over });
  dom.setStore({
    accounts: [euro],
    transactions: [
      on('new', '2026-12-20', { amount: -43.2, nativeAmount: -40, accountAmount: -40 }),
      // Typed in yen: the account still moved in euros.
      on('yen', '2026-12-10', { amount: -8.04, nativeAmount: -1200, currency: 'JPY', accountAmount: -7.4 }),
      on('wait', '2026-12-21', { amount: -10.8, nativeAmount: -10, accountAmount: -10, pending: true }),
    ],
  });
  const el = await dom.render(<AccountPage />, { params: { id: 'eur' } });
  const shown = rows(el).map((r) => [
    slot(r, 'row-amount')!.textContent,
    slot(r, 'row-amount-note')?.textContent?.replace(en.transactionRow.balanceAfter, '').trim(),
  ]);
  expect(shown).toEqual([
    ['−€10,00', undefined], // to confirm: has moved nothing yet
    ['−€40,00', '€100,00'],
    ['−€7,40', '€140,00'],
  ]);
});

test('Account page: reconciling, a row on the statement shows its tick and a press takes it off', async () => {
  const { default: AccountPage } = await import('@/app/(main)/accounts/[id]/page');
  dom.setStore({ transactions: [makeTx({ id: 'done', clearedAt: '2026-12-21' }), makeTx({ id: 'open', date: '2026-12-10' })] });
  const el = await dom.render(<AccountPage />, { params: { id: 'chk' } });
  await pressMenuItem(dom, el, 'Actions for Checking', en.accounts.detail.reconcile);
  const ticks = () => rows(el).map((r) => r.querySelector('button')!.getAttribute('aria-pressed'));
  expect(ticks()).toEqual(['true', 'false']);
  await dom.click(rows(el)[1].querySelector('button')!);
  expect(ticks()).toEqual(['true', 'true']);
  expect(dom.calls.at(-1)).toMatchObject({ action: 'setCleared', args: { cleared: true } });
});

test('Pending: a row names its account before the note, and a foreign currency', async () => {
  const { default: PendingPage } = await import('@/app/(main)/pending/page');
  dom.setStore({ transactions: [makeTx({ pending: true, note: 'team lunch', currency: 'EUR', nativeAmount: -50 })] });
  const el = await dom.render(<PendingPage />);
  const [row] = rows(el);
  expect(detailsOf(row)).toBe('Target · Dec 20 · 12:00 · Checking · team lunch');
  expect(row.querySelector('[data-lines]')!.getAttribute('data-lines')).toBe('2');
  expect(row.querySelector('[data-part="account"]')!.className).not.toContain('hidden');
  expect(row.textContent).toContain('EUR');
});

test('Scheduled: how often and the account come before the category, which gives way first', async () => {
  const { default: ScheduledPage } = await import('@/app/(main)/scheduled/page');
  dom.setStore({
    scheduled: [{
      id: 's1', ledgerId: 'personal', name: 'Rent', type: 'expense', amount: 50, frequency: 'monthly', dayOfMonth: 28,
      accountId: 'chk', account: 'Checking', category: 'food', autoPost: 0, nextRun: '', lastRun: '', startDate: '2026-01-28',
    }],
  });
  const [row] = rows(await dom.render(<ScheduledPage />));
  expect(detailsOf(row)).toBe('Upcoming · monthly · Checking · Groceries');
});

test('Activity: the floating + makes room while rows are being selected', async () => {
  const { default: ActivityPage } = await import('@/app/(main)/activity/page');
  const { default: MainLayout } = await import('@/app/(main)/layout');
  dom.setStore({ transactions: [makeTx()] });
  const el = await dom.render(<MainLayout><ActivityPage /></MainLayout>, { pathname: '/activity' });
  const plus = [...el.querySelectorAll('button.fixed')].find((b) => b.getAttribute('aria-label') === en.shell.addExpense)!;
  // CSS hides it wherever something on the page claims its place.
  const claim = plus.className.match(/\[body:has\((\[[\w-]+\])\)_&\]:hidden/)![1];
  expect(document.querySelector(claim)).toBeNull();
  await dom.click(el.querySelector(`[aria-label="${en.activity.selectMode.enterAria}"]`)!);
  expect(document.querySelector(claim)).not.toBeNull();
});

test('Page header: the small title takes over from the large one, and toasts follow', async () => {
  const seen: { el: Element; tell: (visible: boolean) => void }[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    value: class {
      constructor(private cb: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(el: Element) { seen.push({ el, tell: (visible) => this.cb([{ isIntersecting: visible }]) }); }
      disconnect() {}
    },
  });
  try {
    const { ScreenHeader } = await import('@/components/ui/screen-header');
    dom.setStore();
    const el = await dom.render(<ScreenHeader title="Accounts" />);
    const small = [...el.querySelectorAll('header [aria-hidden]')].find((n) => n.textContent === 'Accounts')!;
    const titleHeight = () => document.documentElement.style.getPropertyValue('--finch-mobile-title-height');
    expect(small.className).toContain('opacity-0');
    expect(titleHeight()).not.toBe('');

    // What is watched sits a full bar, notch included, above the title's foot.
    const [{ el: mark, tell }] = seen;
    expect(el.querySelector('h1')!.contains(mark)).toBe(true);
    expect(mark.getAttribute('style')).toContain('env(safe-area-inset-top)');

    await act(() => tell(false));
    expect(small.className).toContain('opacity-100');
    expect(titleHeight()).toBe('');
    await act(() => tell(true));
    expect(small.className).toContain('opacity-0');
  } finally {
    if (previous) Object.defineProperty(globalThis, 'IntersectionObserver', previous);
    else delete (globalThis as Record<string, unknown>).IntersectionObserver;
  }
});

test('Budgets: a group’s total only when every budget in it runs over the same period', async () => {
  const { default: BudgetsPage } = await import('@/app/(main)/budgets/page');
  const budget = (id: string, groupId: string, frequency: string, amount: number) => ({
    id, ledgerId: 'personal', groupId, name: id, type: 'expense', amount, frequency, startDate: '2026-01-01', categoryIds: [],
    accountIds: [], carryForward: 0, rollover: 0, pendingAmount: null, saved: 0, sortOrder: 0,
  });
  dom.setStore({
    budgetGroups: [{ id: 'same', ledgerId: 'personal', name: 'Same' }, { id: 'mixed', ledgerId: 'personal', name: 'Mixed' }],
    budgets: [budget('a', 'same', 'monthly', 100), budget('b', 'same', 'monthly', 50), budget('c', 'mixed', 'weekly', 20), budget('d', 'mixed', 'yearly', 12000)],
  });
  const el = await dom.render(<BudgetsPage />);
  expect([...el.querySelectorAll('[data-slot="group-card"] h2 > button')].map((h) => h.textContent)).toEqual(['Same$150.00', 'Mixed']);
});

test('Rules: the preview shows the amount as typed, which is what the rule compares', async () => {
  const { RuleBuilderDialog } = await import('@/components/rule-builder-dialog');
  dom.setStore({ transactions: [makeTx({ merchant: 'Ramen', amount: -8.04, nativeAmount: -1200, currency: 'JPY' })] });
  await dom.render(
    <RuleBuilderDialog rule={null} open onClose={() => {}} prefill={{ name: 'Ramen', leaves: [{ field: 'amount', op: 'gt', value: 1000 }], actions: [] }} />,
  );
  expect(rows(document.body).map((r) => slot(r, 'row-amount')!.textContent)).toEqual(['−¥1,200']);
});

test('Rules: so does the list of what applying a rule would change', async () => {
  const { default: RulesPage } = await import('@/app/(main)/rules/page');
  dom.setStore({
    transactions: [makeTx({ merchant: 'Ramen', amount: -8.04, nativeAmount: -1200, currency: 'JPY' })],
    rules: [{
      id: 'r1', ledgerId: 'personal', name: 'Big ramen', condition: { field: 'amount', op: 'gt', value: 1000 },
      actions: [{ type: 'set_category', categoryId: 'veg' }], isActive: true, priority: 0, runOnEdit: false, lastAppliedAt: null,
    }],
  });
  const el = await dom.render(<RulesPage />);
  await dom.click(button(el, 'Big ramen'));
  await dom.click(button(document.body, en.rules.detail.applyExisting));
  expect(rows(document.body).map((r) => slot(r, 'row-amount')!.textContent)).toEqual(['−¥1,200']);
});

test('Sidebar: the page is told it is collapsed before anything is drawn, and the button keeps both in step', async () => {
  const collapsed = () => document.documentElement.getAttribute(SIDEBAR_ATTRIBUTE) === 'collapsed';
  const runScript = () => new Function(SIDEBAR_SCRIPT)();
  runScript();
  expect(collapsed()).toBe(false);
  window.localStorage.setItem(SIDEBAR_STORAGE_KEY, 'collapsed');
  runScript();
  expect(collapsed()).toBe(true);

  dom.setStore();
  const { default: MainLayout } = await import('@/app/(main)/layout');
  const el = await dom.render(<MainLayout>{null}</MainLayout>, { pathname: '/accounts' });
  const toggle = el.querySelector('aside button')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  await dom.click(toggle);
  expect(collapsed()).toBe(false);
  expect(window.localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBe('open');
});
