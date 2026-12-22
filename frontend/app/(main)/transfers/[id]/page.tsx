'use client';

import { useParams } from 'next/navigation';
import { TransactionPage } from '@/components/transaction-dialog';

/** A link to one transfer. The address has the entry's id, of either half when it is
 *  between two ledgers. */
export default function TransferPage() {
  const { id } = useParams<{ id: string }>();
  return <TransactionPage key={id} id={id} backHref="/transfers" />;
}
