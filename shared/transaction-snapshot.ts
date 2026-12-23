// What an edit of a transaction starts from: the values a person sees and can
// change, flattened so two copies compare with ===. The editing view takes one
// from the store and sends the parts its edit relies on (`expect`); the server
// takes one from the ledger, in the same way, and saves nothing when they differ
// (backend/db/domain/_app/edit-transaction.ts). Pure: used by both.

import type { Tx } from '@/shared/types/transactions';

export interface TxSnapshot {
  kind: string;
  merchant: string;
  account: string;
  /** Signed, in `currency`: what was typed. */
  amount: number;
  currency: string;
  /** The amount on a transfer's other side, signed, in that side's currency. */
  otherAmount: number | null;
  date: string;
  /** '' when there is none. */
  time: string;
  note: string;
  status: 'pending' | 'confirmed';
  category: string | null;
  /** The split as text, '' when there is none. */
  splits: string;
  refundOf: string | null;
  reviewed: boolean;
}

export type SnapshotKey = keyof TxSnapshot;

/** `other` is the other leg of a transfer, or the other half of a transfer
 *  between ledgers. */
export function txSnapshot(tx: Tx, other?: Tx | null): TxSnapshot {
  return {
    kind: tx.kind ?? (tx.amount > 0 ? 'income' : 'expense'),
    merchant: tx.merchant,
    account: tx.account,
    amount: tx.nativeAmount ?? tx.amount,
    currency: tx.currency ?? '',
    otherAmount: other ? other.nativeAmount ?? other.amount : null,
    date: tx.date,
    time: tx.time ?? '',
    note: tx.note ?? '',
    status: tx.pending ? 'pending' : 'confirmed',
    category: tx.category,
    splits: (tx.splits ?? []).map((s) => `${s.categoryId ?? ''}:${s.amount}`).join('|'),
    refundOf: tx.refundedTransactionId ?? null,
    reviewed: !!tx.reviewedAt,
  };
}

/** The keys whose expected value is not the current one. */
export function changedKeys(expect: Partial<TxSnapshot>, now: TxSnapshot): SnapshotKey[] {
  return (Object.keys(expect) as SnapshotKey[]).filter((k) => expect[k] !== now[k]);
}
