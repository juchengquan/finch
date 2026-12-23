// What can be done with a transaction besides changing its fields (#918). Pure, so
// a test can read the choice without rendering the view. Every row can be edited and
// deleted (#953); of a transfer between ledgers that means both halves.

import type { Tx } from '@/shared/types/transactions';

export interface TxnDetailActions {
  /** Divide it over several categories. Not a movement of money (a transfer, an
   *  adjustment), which has no category, nor a purchase paid from several accounts,
   *  which takes a single one. The server refuses all three. */
  split: boolean;
  /** Record a refund against it (adds a transaction): confirmed spending only. */
  refund: boolean;
}

export function txnDetailActions(tx: Tx): TxnDetailActions {
  const moves = tx.kind === 'transfer' || tx.kind === 'interledger' || tx.kind === 'adjustment' || tx.transferGroupId != null;
  return {
    split: !moves && (tx.accountLegCount ?? 1) === 1,
    refund: !tx.pending && !moves && (tx.kind === 'expense' || (tx.kind == null && tx.amount < 0)),
  };
}
