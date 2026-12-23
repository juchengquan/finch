// Largest-remainder split allocation and the shared split-sum tolerance: the
// shares always add up to the target exactly, and the editor and server judge
// a sum with the same per-split line.

import { test, expect } from 'bun:test';
import { allocateByLargestRemainder, splitSumOutOfTolerance } from '@/shared/split-allocation';

test('allocates base magnitudes by largest remainder', () => {
  // ¥333 / ¥667 into $6.50: raw $2.1645 / $4.3355 → $2.16 / $4.34.
  expect(allocateByLargestRemainder([333, 667], 6.50, 'USD')).toEqual([2.16, 4.34]);
  // Three equal shares of $10: the leftover cent goes to the first share.
  expect(allocateByLargestRemainder([1, 1, 1], 10, 'USD')).toEqual([3.34, 3.33, 3.33]);
  expect(allocateByLargestRemainder([1, 1, 1], 10, 'USD').reduce((a, b) => a + b, 0)).toBeCloseTo(10, 10);
});

test('allocates whole-yen splits with the remainder going to the largest fractions', () => {
  // $2.17 / $2.16 / $2.17 back to ¥1000: raw ¥333.846 / ¥332.307 / ¥333.846;
  // floors 333/332/333 = 998, the two leftover yen go to the tied largest remainders.
  expect(allocateByLargestRemainder([2.17, 2.16, 2.17], 1000, 'JPY')).toEqual([334, 332, 334]);
  expect(allocateByLargestRemainder([2.17, 2.16, 2.17], 1000, 'JPY').reduce((a, b) => a + b, 0)).toBe(1000);
});

test('the split-sum tolerance is half a minor unit per split row', () => {
  // USD: two splits may differ from the total by up to a cent in total.
  expect(splitSumOutOfTolerance(100, 99.991, 'USD', 2)).toBe(false);
  expect(splitSumOutOfTolerance(100, 99.989, 'USD', 2)).toBe(true);
  // JPY: three splits get ¥0.5 each, so an off-by-one yen is accepted.
  expect(splitSumOutOfTolerance(1000, 1001.4, 'JPY', 3)).toBe(false);
  expect(splitSumOutOfTolerance(1000, 1001.6, 'JPY', 3)).toBe(true);
});
