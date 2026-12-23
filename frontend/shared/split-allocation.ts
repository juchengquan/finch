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

import { halfMinorUnit, minorUnits } from '@/shared/currency';
import { roundToMinorUnits } from '@/shared/round';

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

/** Whether a figure is something once it is stored: half a cent is, 0.004 isn't. Every
 *  part of a split has to be, for the server and for the split editor. */
export const isSplitPart = (amount: number, currency: string): boolean => {
  const stored = roundToMinorUnits(amount, currency);
  return Number.isFinite(stored) && stored !== 0;
};

/** Scale split leg amounts so they sum to `target`, keeping their proportions.
 *  `target` and each leg are rounded to `currency`'s precision (the ledger
 *  base's; #926); the rounding remainder goes to the largest leg, so the sum is
 *  exact. With no proportions to keep (the legs sum to 0), the first leg takes
 *  the whole amount. Mirrored in FinchCore `Transactions.scaleSplitLegs`. */
export function scaleSplitLegs(legs: number[], target: number, currency: string): number[] {
  const round = (n: number) => roundToMinorUnits(n, currency);
  target = round(target);
  const sum = legs.reduce((a, b) => a + b, 0);
  if (!legs.length) return [];
  // Not a tolerance: the legs are stored amounts, and any non-zero sum gives
  // usable proportions. Only a sum of zero has none.
  if (Math.abs(sum) < 0.005) return legs.map((_, i) => (i === 0 ? target : 0));
  const out = legs.map((v) => round((v * target) / sum));
  let largest = 0;
  for (let i = 1; i < out.length; i++) if (Math.abs(out[i]) > Math.abs(out[largest])) largest = i;
  out[largest] = round(out[largest] + target - out.reduce((a, b) => a + b, 0));
  return out;
}

/** Whether the split editor's rows can be saved, by the server's own rule: at
 *  least two rows, each with an amount that isn't nothing once stored and a category, adding up to the total
 *  within half a minor unit per row (#758). `diff` is what is still missing. */
export function splitEditorState(
  rows: { amount: string; categoryId: string }[],
  targetAbs: number,
  currency: string,
): { diff: number; invalidRow: boolean; tooFew: boolean; sumOff: boolean; canSave: boolean } {
  const parsedSum = rows.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0);
  const diff = roundToMinorUnits(targetAbs - parsedSum, currency);
  const invalidRow = rows.some((r) => !(parseFloat(r.amount) > 0 && isSplitPart(parseFloat(r.amount), currency)) || !r.categoryId);
  const tooFew = rows.length < 2;
  const sumOff = splitSumOutOfTolerance(targetAbs, parsedSum, currency, rows.length);
  return { diff, invalidRow, tooFew, sumOff, canSave: !tooFew && !invalidRow && !sumOff };
}
