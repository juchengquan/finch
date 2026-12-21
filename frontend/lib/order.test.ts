import { test, expect } from 'bun:test';
import { applyIdOrder, moveAmongVisible } from './order';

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
