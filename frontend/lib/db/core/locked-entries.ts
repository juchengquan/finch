// Rows the web can show but not yet change (#864, plan of 2026-12-14 R4).
//
// iOS writes one kind of row the web engine has no code for:
//   - a purchase paid with several cards: one entry per card, tied by `group_id`.
// A transfer between two ledgers (`kind = 'interledger'`, one half in each
// ledger, tied by `interledger_link_id`) used to be locked too; the web now
// creates, edits and deletes the pair (domain/transfers/mutations.ts), so only
// the split purchase stays locked.
//
// So a row is LOCKED when its `group_id` is set. Every ledger has the column
// from the baseline upgrade on (contract step B,
// plans/2026-12-15-contract-and-versions-design.md §8.3); the web never writes
// it, so a row the web made is never locked.
//
// Locked rows still take flag-only changes (cleared, reviewed, confirm, tags):
// they touch neither the links nor the money. Unlock a kind only when the web
// supports it, with shared parity tests.

import type { Exec } from './repo';
import { I18nError } from '@/lib/i18n-error';
import { resolveEntryRef } from './entries';

export const LOCKED_CODES = {
  entry: 'error.locked.iosOnly',
  ledgerDelete: 'error.locked.ledgerDelete',
  ledgerBase: 'error.locked.ledgerBase',
} as const;

/** What a mutation reports back besides the new state. A bulk action skips the
 *  locked rows in its batch and says how many; everything else reports 0. */
export interface MutationOutcome {
  skippedLocked: number;
}

/** SQL for "entry `e` is locked". */
function lockedPredicate(alias = 'e'): string {
  return `${alias}.group_id IS NOT NULL`;
}

/** Is this entry locked? Takes an entry id. */
export async function isEntryLocked(exec: Exec, entryId: string): Promise<boolean> {
  const rows = await exec(
    `SELECT 1 FROM entries e WHERE e.id = ? AND ${lockedPredicate()}`,
    [entryId],
  );
  return rows.length > 0;
}

/** Refuse if the row behind `id` (a posting id or an entry id, as the client
 *  sends) is locked. An id that resolves to nothing passes: the handler then
 *  treats it as it always has. */
export async function assertEntryUnlocked(exec: Exec, id: string): Promise<void> {
  const ref = await resolveEntryRef(exec, id);
  if (ref && (await isEntryLocked(exec, ref.entryId))) {
    throw new I18nError(
      LOCKED_CODES.entry,
      {},
      "This was created on iOS and can't be changed on the web yet.",
    );
  }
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

/** Changing a ledger's base currency rewrites every entry's amounts, locked
 *  ones included. Skipping them would leave them in the old currency, so the
 *  whole change is refused. A cross-ledger transfer half counts even though it
 *  is no longer locked: rebasing one ledger revalues one half and not the
 *  other, so the pair would no longer be one transfer. */
export async function assertLedgerRebaseable(exec: Exec, ledgerId: string): Promise<void> {
  const rows = await exec(
    `SELECT 1 FROM entries e WHERE e.ledger_id = ?
       AND (e.kind = 'interledger' OR ${lockedPredicate()}) LIMIT 1`,
    [ledgerId],
  );
  if (rows.length) {
    throw new I18nError(
      LOCKED_CODES.ledgerBase,
      {},
      "This ledger has entries the web can't rebase yet, so its base currency can't be changed on the web.",
    );
  }
}
