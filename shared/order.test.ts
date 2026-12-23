import { test, expect } from 'bun:test';
import { applyIdOrder, currentSections, ledgerBudgetList, moveAmongVisible } from '@/shared/order';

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

const budget = (id: string, groupId: string | null = null, ledgerId = 'personal', type = 'expense') =>
  ({ id, ledgerId, type, groupId });

test('ledgerBudgetList: the stored order is what the page lists, spending and income together', () => {
  const budgets = [budget('e1'), budget('i1', null, 'personal', 'income'), budget('e2'), budget('other', null, 'family')];
  // Unset → the incoming order.
  expect(ledgerBudgetList(budgets, { ledgerId: 'personal', groups: [] }).ungrouped.map((b) => b.id)).toEqual(['e1', 'i1', 'e2']);
  // Stored order → the list follows it; other ledgers are left out.
  const view = ledgerBudgetList(budgets, { ledgerId: 'personal', groups: [], order: ['e2', 'e1'] });
  expect(view.ungrouped.map((b) => b.id)).toEqual(['e2', 'e1', 'i1']);
  expect(view.flatIds).toEqual(['e2', 'e1', 'i1']);
});

test('ledgerBudgetList: groups and ungrouped split the list in stored order', () => {
  const budgets = [budget('g1a', 'g1'), budget('g1b', 'g1'), budget('g2a', 'g2'), budget('u1'), budget('u2'), budget('orphan', 'deleted-group')];
  const view = ledgerBudgetList(budgets, {
    ledgerId: 'personal',
    groups: [{ id: 'g1' }, { id: 'g2' }, { id: 'empty' }],
    order: ['u2', 'g2a', 'g1b', 'g1a', 'u1'],
  });
  expect(view.groups.map((g) => [g.id, g.items.map((b) => b.id)])).toEqual([
    ['g1', ['g1b', 'g1a']],
    ['g2', ['g2a']],
    ['empty', []],
  ]);
  expect(view.ungrouped.map((b) => b.id)).toEqual(['u2', 'u1', 'orphan']);
});

// ─── an order of accounts that is being made ────────────────────────────────

test('currentSections: over a ledger that changed meanwhile, what is gone is left out and what is new comes last', () => {
  const draft = [{ groupId: null, ids: ['x'] }, { groupId: 'g2', ids: ['c', 'a', 'gone'] }, { groupId: 'g1', ids: ['b'] }, { groupId: 'dropped', ids: ['d'] }];
  const now = [{ groupId: null, ids: ['x', 'd'] }, { groupId: 'g1', ids: ['a', 'b', 'new'] }, { groupId: 'g2', ids: ['c'] }, { groupId: 'g3', ids: ['e'] }];
  expect(currentSections(draft, now)).toEqual([
    // Its group was deleted, so it is where the server put it.
    { groupId: null, ids: ['x', 'd'] },
    { groupId: 'g2', ids: ['c', 'a'] }, { groupId: 'g1', ids: ['b', 'new'] }, { groupId: 'g3', ids: ['e'] },
  ]);
  expect(currentSections(now, now)).toEqual(now);
});
