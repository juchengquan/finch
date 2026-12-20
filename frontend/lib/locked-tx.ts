// Rows the web shows but can't change (#918): the client's copy of the server's
// rule in lib/db/core/locked-entries.ts. A row is locked when it is one card of
// a purchase paid with several cards (`groupId` set). A half of a transfer
// between two ledgers is no longer locked: the web edits and deletes the pair
// through its own actions (domain/transfers/mutations.ts).
// locked-tx.test.ts holds the two rules together on an iOS-shaped file.
//
// The page uses it to stop offering what the server would refuse. Flag-only
// actions (cleared, reviewed, confirm, tags, attachments) stay open.

import type { Tx } from '@/lib/store';

export function isLockedTx(tx: Pick<Tx, 'kind' | 'groupId'>): boolean {
  return tx.groupId != null;
}
