// Ledger-level guards for rows the web can't safely change (#864, #953).
//
// There is no row-level lock any more. Two iOS-written shapes used to be
// locked: a purchase paid with several cards (one entry per card, tied by
// `entries.group_id`), and one half of a transfer between two ledgers. Both
// are ordinary entries the web now edits and deletes:
//   - a grouped purchase member goes through the ordinary editors; deleting
//     one member leaves its siblings alone, and `clearGroupIfAlone` drops the
//     link when only one is left (#953, native Decisions 19/20);
//   - a cross-ledger half is changed through the pair actions in
//     domain/transfers/mutations.ts (#951); the generic edit and split paths
//     still refuse it, in their handlers, because one half alone is not a
//     transfer.
//
// What remains is ledger-level: deleting or rebasing a ledger that holds one
// half of a cross-ledger transfer would strand or revalue the other half.

import type { Exec } from './repo';
import { I18nError } from '@/shared/i18n-error';

export const LOCKED_CODES = {
  ledgerDelete: 'error.locked.ledgerDelete',
  ledgerBase: 'error.locked.ledgerBase',
} as const;

/** What a mutation reports back besides the new state. Kept in the wire shape
 *  for older clients; nothing is skipped now, so it is always 0. */
export interface MutationOutcome {
  skippedLocked: number;
  /** How many the action actually did something to: what a copy inserted (a
   *  deduped copy inserts fewer than it matches), or how many of the transactions
   *  named were deleted, confirmed or recategorized. Absent for actions that don't
   *  count anything. */
  count?: number;
  /** The entry an add action created, so a follow-up (a receipt upload) can
   *  name it. The client mints its own optimistic id, which the server never
   *  sees, so this is the only way back to the row that was written. Absent
   *  for actions that create nothing. */
  entryId?: string;
  /** What `undoDelete` takes to put back what this action deleted. Absent when it
   *  deleted no transaction, or one that can't be put back. */
  undo?: string;
}

/** Deleting a ledger deletes its half of every cross-ledger transfer and orphans
 *  the partner in the other ledger. Split purchases live in one ledger, so they
 *  go together and don't block it. iOS refuses the same ledgers, for the same
 *  reason (#874, `Ledgers.deleteRefusal` in finch-ios). */
export async function assertLedgerDeletable(exec: Exec, ledgerId: string): Promise<void> {
  const rows = await exec(
    "SELECT 1 FROM entries WHERE ledger_id = ? AND kind = 'interledger' LIMIT 1",
    [ledgerId],
  );
  if (rows.length) {
    throw new I18nError(
      LOCKED_CODES.ledgerDelete,
      {},
      "This ledger has transfers to or from another ledger, so it can't be deleted on the web yet.",
    );
  }
}

/** Changing a ledger's base currency rewrites every entry's amounts. A
 *  cross-ledger transfer half counts even though it is editable: rebasing one
 *  ledger revalues one half and not the other, so the pair would no longer be
 *  one transfer. A grouped purchase is entirely inside one ledger, so it is
 *  rebased like any other entry (#953). */
export async function assertLedgerRebaseable(exec: Exec, ledgerId: string): Promise<void> {
  const rows = await exec(
    "SELECT 1 FROM entries WHERE ledger_id = ? AND kind = 'interledger' LIMIT 1",
    [ledgerId],
  );
  if (rows.length) {
    throw new I18nError(
      LOCKED_CODES.ledgerBase,
      {},
      "This ledger has transfers to or from another ledger, so its base currency can't be changed on the web.",
    );
  }
}
