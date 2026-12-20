import { test, expect } from 'bun:test';
import {
  categoryDropMoves,
  categoryReparent,
  categoryReorder,
  type ReorderRow,
} from './category-reorder';

const row = (id: string, parentId: string | null = null, sortOrder = 0): ReorderRow => ({
  id,
  parentId,
  sortOrder,
});

test('categoryReparent appends after the destination children', () => {
  const rows = [row('food'), row('a', 'food', 0), row('b', 'food', 1), row('home')];
  expect(categoryReparent('home', 'food', rows)).toEqual({ id: 'home', parentId: 'food', sortOrder: 2 });
  // Onto itself is a no-op.
  expect(categoryReparent('food', 'food', rows)).toBeNull();
  // A sparse group still lands last.
  expect(categoryReparent('home', null, [row('x', null, 40), row('home')])).toEqual({
    id: 'home',
    parentId: null,
    sortOrder: 41,
  });
});

test('categoryReorder renumbers the sibling group around the drop', () => {
  const rows = [row('a', null, 0), row('b', null, 1), row('c', null, 2)];
  expect(categoryReorder('a', 'after', 'c', rows)).toEqual([
    { id: 'b', parentId: null, sortOrder: 0 },
    { id: 'c', parentId: null, sortOrder: 1 },
    { id: 'a', parentId: null, sortOrder: 2 },
  ]);
  expect(categoryReorder('c', 'before', 'a', rows)).toEqual([
    { id: 'c', parentId: null, sortOrder: 0 },
    { id: 'a', parentId: null, sortOrder: 1 },
    { id: 'b', parentId: null, sortOrder: 2 },
  ]);
});

test('categoryReorder uses the target parent and ignores the source old group', () => {
  const rows = [row('food'), row('x', 'food', 0), row('other'), row('y', 'other', 0)];
  expect(categoryReorder('x', 'before', 'y', rows)).toEqual([
    { id: 'x', parentId: 'other', sortOrder: 0 },
    { id: 'y', parentId: 'other', sortOrder: 1 },
  ]);
});

test('categoryReorder is a no-op when the order would not change', () => {
  const rows = [row('a', null, 0), row('b', null, 1)];
  expect(categoryReorder('a', 'before', 'b', rows)).toEqual([]);
  expect(categoryReorder('a', 'before', 'a', rows)).toEqual([]);
  expect(categoryReorder('missing', 'before', 'a', rows)).toEqual([]);
});

test('categoryDropMoves: into nests, before/after reorders', () => {
  const rows = [row('food'), row('home')];
  expect(categoryDropMoves('home', 'into', 'food', rows)).toEqual([
    { id: 'home', parentId: 'food', sortOrder: 0 },
  ]);
  const siblings = [row('a', null, 0), row('b', null, 1)];
  expect(categoryDropMoves('a', 'after', 'b', siblings)).toEqual([
    { id: 'b', parentId: null, sortOrder: 0 },
    { id: 'a', parentId: null, sortOrder: 1 },
  ]);
});
