// Which actions a transaction's detail page offers (#918). Pure, so a test can
// read the page's choice without rendering it.
//
// A locked row (isLockedTx: made only on iPhone or Mac) offers no Split, Edit,
// Delete or "To refund": the server refuses each of them on it
// (lib/db/core/locked-entries.ts). The page shows `txnDetail.lockedNote` in
// their place. Refund stays: it adds a new row and leaves the locked one alone.

import type { Tx } from '@/lib/store';
import { isLockedTx } from '@/lib/locked-tx';

export interface TxnDetailActions {
  split: boolean;
  /** Record a refund against this expense (adds a new row). */
  refund: boolean;
  /** Reclassify this income as a refund of an earlier expense. */
  toRefund: boolean;
  edit: boolean;
  delete: boolean;
  /** Show the line saying the row is changed on iPhone or Mac. */
  lockedNote: boolean;
}

export function txnDetailActions(tx: Tx): TxnDetailActions {
  const locked = isLockedTx(tx);
  // Only confirmed, non-transfer expenses can be refunded.
  const refund = !tx.pending && !tx.transferGroupId && (tx.kind === 'expense' || (tx.kind == null && tx.amount < 0));
  // An income can be reclassified as a refund of a prior expense; transfers and
  // already-typed non-income rows can't.
  const toRefund = !tx.transferGroupId && (tx.kind === 'income' || (tx.kind == null && tx.amount > 0));
  return {
    // A cross-ledger half is one transfer leg, not a purchase: there is
    // nothing to split it into. It can be edited and deleted like any row.
    split: !locked && tx.kind !== 'interledger',
    refund,
    toRefund: toRefund && !locked,
    edit: !locked,
    delete: !locked,
    lockedNote: locked,
  };
}
