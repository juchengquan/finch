// Rows the web shows but can't change (#918): the client's copy of the server's
// rule in lib/db/core/locked-entries.ts. A row is locked when it is half of a
// transfer between two ledgers (`kind = 'interledger'`), or one card of a
// purchase paid with several cards (`groupId` set). Both are made only by finch
// on iPhone or Mac, and the server refuses to edit, split or delete them.
// locked-tx.test.ts holds the two rules together on an iOS-shaped file.
//
// The page uses it to stop offering what the server would refuse. Flag-only
// actions (cleared, reviewed, confirm, tags, attachments) stay open.

import type { Tx } from '@/lib/store';

export function isLockedTx(tx: Pick<Tx, 'kind' | 'groupId'>): boolean {
  return tx.kind === 'interledger' || tx.groupId != null;
}
