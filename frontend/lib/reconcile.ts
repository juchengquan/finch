// Reconcile-to-statement math. Pure function over the projected store —
// mirrors recomputeAccount's currency handling so the cleared-balance figure
// matches what the account-detail balance card shows.
//
// See plans/RECONCILE_PLAN.md §3.

import type { Tx } from '@/shared/types/transactions';
import type { AccountRow } from '@/shared/types/accounts';
import { roundSum, roundToMinorUnits } from '@/shared/round';
import { halfMinorUnit } from '@/shared/currency';

export interface ReconcileState {
  /** Cleared (opening + ticked-confirmed) balance in account currency. */
  clearedBalance: number;
  /** Target the user typed (statement ending balance), account currency. */
  statementBalance: number;
  /** statementBalance - clearedBalance. Zero = reconciled. */
  difference: number;
  /** Cleared confirmed rows touching this account. */
  clearedCount: number;
  /** Uncleared confirmed rows touching this account (the ticking work). */
  unclearedCount: number;
  /** True when |difference| is under half the account currency's smallest unit
   *  (0.005 for dollars, 0.5 for yen) — the same line reconcileAccount draws
   *  before it posts an adjustment (#758). */
  balanced: boolean;
}


/**
 * Compute the live reconcile state for an account against a statement target.
 *
 * `clearedBalance` walks the account from its `opening_balance` and adds every
 * **confirmed, cleared** transaction touching this account — in the account's
 * native currency when the row was already denominated in it, else the
 * ledger-base figure (mirrors `recomputeAccount` in queries/accounts.ts so the
 * arithmetic matches `current_balance` for an account where every row is
 * cleared). Pending rows never count — they're not on a statement yet.
 *
 * `txns` is expected to be the projected transaction list (Tx[] from the
 * store). The function filters by account internally; callers can pass the
 * full ledger list.
 */
export function reconcileState(
  account: AccountRow,
  txns: Tx[],
  statementBalance: number,
): ReconcileState {
  let running = Number(account.openingBalance);
  let clearedCount = 0;
  let unclearedCount = 0;

  for (const t of txns) {
    if (t.account !== account.id) continue;
    if (t.pending) continue;
    if (t.clearedAt) {
      // What the row moved the account by, in the account's currency — what
      // recomputeAccount sums. Rows from before `accountAmount` fall back to the
      // typed figure when it is in the account's currency, else the base one.
      const delta = t.accountAmount ?? ((t.currency ?? account.currency) === account.currency
        ? (t.nativeAmount ?? t.amount)
        : t.amount);
      running = roundSum(running + delta);
      clearedCount++;
    } else {
      unclearedCount++;
    }
  }

  // The cleared balance is a sum of stored amounts; the statement balance is
  // typed, so it and the gap are rounded to the account currency's own
  // precision, as reconcileAccount stores the gap (#926).
  const clearedBalance = roundSum(running);
  const difference = roundToMinorUnits(statementBalance - clearedBalance, account.currency);
  return {
    clearedBalance,
    statementBalance: roundToMinorUnits(statementBalance, account.currency),
    difference,
    clearedCount,
    unclearedCount,
    balanced: Math.abs(difference) < halfMinorUnit(account.currency),
  };
}

/** Days after which a reconciled account is due again: the native app's default
 *  (`ReconcileReminder.defaultDays`). */
export const RECONCILE_STALE_AFTER_DAYS = 30;

/** How long ago an account was reconciled, and whether that is too long; null when
 *  it never was. `today` is the user's local YYYY-MM-DD. */
export function reconcileAge(lastReconciledAt: string | null, today: string): { days: number; stale: boolean } | null {
  if (!lastReconciledAt) return null;
  // Both as UTC midnights, so a daylight-saving change can't move the difference.
  const at = (ymd: string) => Date.parse(`${ymd.slice(0, 10)}T00:00:00Z`);
  const days = Math.max(0, Math.round((at(today) - at(lastReconciledAt)) / 86_400_000));
  return { days, stale: days > RECONCILE_STALE_AFTER_DAYS };
}
