// Which actions a transaction's detail page offers (#918). Pure, so a test can
// read the page's choice without rendering it.
//
// Every row is editable and deletable now (#953): a card of a split purchase is
// an ordinary entry, and a cross-ledger half is changed as a pair (its Edit
// opens the Transfers page; deleting it takes both halves). A cross-ledger half
// is not splittable: it is one transfer leg against an equity category, not a
// purchase. An adjustment is the account leg against the ledger's adjustment
// equity leg — its system side follows the amount, so Split is not offered.

import type { Tx } from '@/lib/store';

export interface TxnDetailActions {
  split: boolean;
  /** Record a refund against this expense (adds a new row). */
  refund: boolean;
  /** Reclassify this income as a refund of an earlier expense. */
  toRefund: boolean;
  edit: boolean;
  delete: boolean;
}

export function txnDetailActions(tx: Tx): TxnDetailActions {
  // Only confirmed, non-transfer expenses can be refunded.
  const refund = !tx.pending && !tx.transferGroupId && (tx.kind === 'expense' || (tx.kind == null && tx.amount < 0));
  // An income can be reclassified as a refund of a prior expense; transfers and
  // already-typed non-income rows can't.
  const toRefund = !tx.transferGroupId && (tx.kind === 'income' || (tx.kind == null && tx.amount > 0));
  return {
    split: tx.kind !== 'interledger' && tx.kind !== 'adjustment',
    refund,
    toRefund,
    edit: true,
    delete: true,
  };
}
