'use client';

import { useParams } from 'next/navigation';
import { TransactionPage } from '@/components/transaction-dialog';

/** A link to one transaction. */
export default function TxPage() {
  const { id } = useParams<{ id: string }>();
  return <TransactionPage key={id} id={id} backHref="/activity" />;
}
