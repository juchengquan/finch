// The split editor's Save gate uses the server's per-split tolerance, so a
// non-divisible foreign-currency split that the server accepts is not rejected
// by its own editor.

import { test, expect } from 'bun:test';
import { splitEditorState } from '@/components/transaction-detail';

test('two USD splits may sit up to half a cent each from the total', () => {
  // 0.009 off over two rows is inside the server's half-cent-per-split line.
  expect(splitEditorState([{ amount: '60', categoryId: 'food' }, { amount: '40.009', categoryId: 'shop' }], 100, 'USD'))
    .toMatchObject({ sumOff: false, canSave: true });
  // 0.011 off is past it.
  expect(splitEditorState([{ amount: '60', categoryId: 'food' }, { amount: '40.011', categoryId: 'shop' }], 100, 'USD'))
    .toMatchObject({ sumOff: true, canSave: false });
});

test('three yen splits get half a yen each', () => {
  expect(splitEditorState([
    { amount: '333', categoryId: 'food' },
    { amount: '333', categoryId: 'shop' },
    { amount: '335.4', categoryId: 'trans' },
  ], 1000, 'JPY')).toMatchObject({ sumOff: false, canSave: true });
  expect(splitEditorState([
    { amount: '333', categoryId: 'food' },
    { amount: '333', categoryId: 'shop' },
    { amount: '335.6', categoryId: 'trans' },
  ], 1000, 'JPY')).toMatchObject({ sumOff: true, canSave: false });
});

test('a single row or a blank category cannot save', () => {
  expect(splitEditorState([{ amount: '1000', categoryId: 'food' }], 1000, 'JPY').canSave).toBe(false);
  expect(splitEditorState([
    { amount: '500', categoryId: '' },
    { amount: '500', categoryId: 'shop' },
  ], 1000, 'JPY').canSave).toBe(false);
});
