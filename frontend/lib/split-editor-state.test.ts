// The split editor's Save gate uses the server's per-split tolerance, so a
// non-divisible foreign-currency split that the server accepts is not rejected
// by its own editor.

import { test, expect } from 'bun:test';
import { splitEditorState } from '@/shared/split-allocation';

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

test('a part that comes to nothing once stored cannot save, whatever the rest adds up to', () => {
  const state = (amounts: string[], total: number, currency: string) =>
    splitEditorState(amounts.map((amount) => ({ amount, categoryId: 'food' })), total, currency);
  expect(state(['30', '0.004'], 30, 'USD')).toMatchObject({ sumOff: false, invalidRow: true, canSave: false });
  expect(state(['1000', '0.4'], 1000, 'JPY')).toMatchObject({ sumOff: false, invalidRow: true, canSave: false });
  expect(state(['29.99', '0.01'], 30, 'USD').canSave).toBe(true);
  // Three decimals of a dinar.
  expect(state(['0.999', '0.001'], 1, 'KWD').canSave).toBe(true);
});
