'use client';

import { useMemo } from 'react';
import { attachmentsForTx } from '@/shared/select';
import { useHydrated } from '@/components/use-hydrated';
import { useFinanceStore } from '@/lib/store';
import type { Tx } from '@/shared/types/transactions';
import type { Attachment } from '@/shared/types/attachments';
import { txSnapshot, type TxSnapshot } from '@/shared/transaction-snapshot';

export interface LiveTransaction {
  tx: Tx;
  entryId: string;
  /** The incoming leg of a transfer (`tx` is then the outgoing one), or the other
   *  half of a transfer between ledgers. */
  other?: Tx;
  /** Every account leg of the entry: more than one on a purchase paid from several
   *  accounts, and on a transfer. */
  legs: Tx[];
  snapshot: TxSnapshot;
  receipts: Attachment[];
}

type State = Pick<ReturnType<typeof useFinanceStore.getState>, 'transactions' | 'attachments'>;

/** A transaction as the store has it now, by its row's id or its entry's. */
export function findTransaction({ transactions, attachments }: State, id: string): LiveTransaction | null {
  const row = transactions.find((t) => t.id === id) ?? transactions.find((t) => t.entryId === id);
  if (!row) return null;
  const entryId = row.entryId ?? row.id;
  const legs = row.entryId ? transactions.filter((t) => t.entryId === row.entryId) : [row];
  let tx = row;
  let other: Tx | undefined;
  if (row.kind === 'transfer') {
    tx = legs.find((t) => t.amount < 0) ?? row;
    other = legs.find((t) => t.id !== tx.id);
  } else if (row.interledgerLinkId) {
    other = transactions.find((t) => t.interledgerLinkId === row.interledgerLinkId && t.entryId !== row.entryId);
  }
  // A receipt is filed under one of the entry's rows, not always the one that is open.
  const receipts = [...new Map(legs.flatMap((leg) => attachmentsForTx(attachments, leg)).map((a) => [a.id, a])).values()];
  return { tx, entryId, other, legs, snapshot: txSnapshot(tx, other), receipts };
}

/** Null until a ledger has arrived: the sample's transactions are in the store before, some
 *  with ids that a ledger begun from it has too, and what is open can be changed and deleted. */
export function useTransaction(id: string): LiveTransaction | null {
  const hydrated = useHydrated();
  const transactions = useFinanceStore((s) => s.transactions);
  const attachments = useFinanceStore((s) => s.attachments);
  return useMemo(
    () => (hydrated ? findTransaction({ transactions, attachments }, id) : null),
    [hydrated, transactions, attachments, id],
  );
}
