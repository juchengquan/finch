// Allocate a total across weights in a given currency by largest remainder:
// every share is rounded DOWN to the currency's smallest unit, then the
// leftover units go to the shares with the largest fractional remainders
// (ties to the earlier share). The shares always add up to the total exactly,
// and no single share absorbs the whole rounding dust the way a last-leg
// remainder rule does.
//
// Used by the split engine (server base allocation and the projection back to
// the transaction's own currency) so non-divisible splits round-trip without
// drifting or losing a yen.

import { halfMinorUnit, minorUnits } from '@/lib/currency';

export function allocateByLargestRemainder(
  weights: readonly number[],
  target: number,
  currency: string,
): number[] {
  if (weights.length === 0) return [];
  const scale = 10 ** minorUnits(currency);
  const targetUnits = Math.round(Math.abs(target) * scale);
  const totalWeight = weights.reduce((s, w) => s + Math.abs(w), 0);
  if (totalWeight <= 0) {
    return weights.map((_, i) => (i === 0 ? targetUnits / scale : 0));
  }
  const raw = weights.map((w) => (targetUnits * Math.abs(w)) / totalWeight);
  const units = raw.map((u) => Math.floor(u));
  let remaining = targetUnits - units.reduce((a, b) => a + b, 0);
  const order = raw
    .map((u, i) => ({ frac: u - Math.floor(u), i }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; remaining > 0; k++, remaining--) {
    units[order[k % order.length].i] += 1;
  }
  return units.map((u) => u / scale);
}

/** The split-sum tolerance: half the currency's smallest unit PER split row
 *  (#758). Shared by the server's `setTransactionSplits` validation and the
 *  split editor's Save gate so the editor never rejects a split the server
 *  accepts (or vice versa). */
export function splitSumOutOfTolerance(
  total: number,
  allocated: number,
  currency: string,
  rowCount: number,
): boolean {
  return Math.abs(total - allocated) > halfMinorUnit(currency) * rowCount;
}
