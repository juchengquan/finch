import { test, expect } from 'bun:test';
import { applyIdOrder, ledgerBudgetList, moveAmongVisible } from './order';

const rows = (...ids: string[]) => ids.map((id) => ({ id }));

test('applyIdOrder: no stored order keeps the incoming order', () => {
  const list = rows('a', 'b', 'c');
  expect(applyIdOrder(list).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  expect(applyIdOrder(list, []).map((r) => r.id)).toEqual(['a', 'b', 'c']);
});

test('applyIdOrder: a stored order wins', () => {
  expect(applyIdOrder(rows('a', 'b', 'c'), ['c', 'a', 'b']).map((r) => r.id)).toEqual(['c', 'a', 'b']);
});

test('applyIdOrder: newcomers keep their order and sort after the ordered ones', () => {
  const list = rows('a', 'b', 'new1', 'c', 'new2');
  expect(applyIdOrder(list, ['b', 'a']).map((r) => r.id)).toEqual(['b', 'a', 'new1', 'c', 'new2']);
});

test('applyIdOrder: stale ids are ignored and a repeated id counts once', () => {
  const list = rows('a', 'b');
  expect(applyIdOrder(list, ['gone', 'b', 'b', 'also-gone', 'a']).map((r) => r.id)).toEqual(['b', 'a']);
});

test('applyIdOrder: a repeated id keeps its FIRST position, not its last', () => {
  expect(applyIdOrder(rows('a', 'b'), ['a', 'b', 'a']).map((r) => r.id)).toEqual(['a', 'b']);
  // …and the first position is the one that orders against the other ids
  // (last-position-wins would put "c" before "b" here).
  expect(applyIdOrder(rows('a', 'b', 'c'), ['b', 'c', 'b', 'a']).map((r) => r.id)).toEqual(['b', 'c', 'a']);
});

test('applyIdOrder: never mutates or drops the input', () => {
  const list = rows('a', 'b', 'c');
  const out = applyIdOrder(list, ['c']);
  expect(list.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  expect(out.map((r) => r.id).sort()).toEqual(['a', 'b', 'c']);
});

test('moveAmongVisible: swaps neighbours in the full order', () => {
  expect(moveAmongVisible(['a', 'b', 'c', 'd'], ['b', 'd'], 'd', -1)).toEqual(['a', 'd', 'c', 'b']);
  expect(moveAmongVisible(['a', 'b', 'c', 'd'], ['b', 'd'], 'b', 1)).toEqual(['a', 'd', 'c', 'b']);
});

test('moveAmongVisible: other groups keep their positions', () => {
  const order = ['g1a', 'g2a', 'g1b', 'g2b'];
  expect(moveAmongVisible(order, ['g1a', 'g1b'], 'g1b', -1)).toEqual(['g1b', 'g2a', 'g1a', 'g2b']);
});

test('moveAmongVisible: boundaries and unknown ids are a no-op', () => {
  expect(moveAmongVisible(['a', 'b'], ['a', 'b'], 'a', -1)).toBeNull();
  expect(moveAmongVisible(['a', 'b'], ['a', 'b'], 'b', 1)).toBeNull();
  expect(moveAmongVisible(['a', 'b'], ['a', 'b'], 'nope', 1)).toBeNull();
});

// ─── the budgets page's visible list ────────────────────────────────────────

const budget = (id: string, type: 'expense' | 'income', groupId: string | null = null, ledgerId = 'personal') =>
  ({ id, ledgerId, type, groupId });

test('ledgerBudgetList: the stored order is what the tab renders', () => {
  const budgets = [
    budget('e1', 'expense'),
    budget('e2', 'expense'),
    budget('e3', 'expense'),
    budget('i1', 'income'),
    budget('other', 'expense', null, 'family'),
  ];
  const groups: { id: string }[] = [];
  // Unset → the incoming order, today's default.
  expect(ledgerBudgetList(budgets, { ledgerId: 'personal', tab: 'expense', groups }).typed.map((b) => b.id))
    .toEqual(['e1', 'e2', 'e3']);
  // Stored order → the visible list follows it; other ledgers are untouched.
  const view = ledgerBudgetList(budgets, { ledgerId: 'personal', tab: 'expense', groups, order: ['e3', 'e1'] });
  expect(view.typed.map((b) => b.id)).toEqual(['e3', 'e1', 'e2']);
  expect(view.ungrouped.map((b) => b.id)).toEqual(['e3', 'e1', 'e2']);
  // The income tab is filtered by type but ordered by the same flat order.
  expect(ledgerBudgetList(budgets, { ledgerId: 'personal', tab: 'income', groups, order: ['i1', 'e3'] })
    .typed.map((b) => b.id)).toEqual(['i1']);
  // flatIds covers every budget of the ledger (both tabs).
  expect(view.flatIds).toEqual(['e3', 'e1', 'e2', 'i1']);
});

test('ledgerBudgetList: groups and ungrouped split the tab in stored order', () => {
  const budgets = [
    budget('g1a', 'expense', 'g1'),
    budget('g1b', 'expense', 'g1'),
    budget('g2a', 'expense', 'g2'),
    budget('u1', 'expense'),
    budget('u2', 'expense'),
  ];
  const view = ledgerBudgetList(budgets, {
    ledgerId: 'personal',
    tab: 'expense',
    groups: [{ id: 'g1' }, { id: 'g2' }],
    order: ['u2', 'g2a', 'g1b', 'g1a', 'u1'],
  });
  expect(view.groups.map((g) => [g.id, g.items.map((b) => b.id)])).toEqual([
    ['g1', ['g1b', 'g1a']],
    ['g2', ['g2a']],
  ]);
  expect(view.ungrouped.map((b) => b.id)).toEqual(['u2', 'u1']);
});
