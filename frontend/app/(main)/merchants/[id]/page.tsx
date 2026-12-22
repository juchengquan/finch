'use client';

import { useParams } from 'next/navigation';
import { FiledPage } from '@/components/filed-page';
import { useFinanceStore } from '@/lib/store';

/** A merchant belongs to every ledger, so this page follows the active one. */
export default function MerchantPage() {
  const { id } = useParams<{ id: string }>();
  const merchant = useFinanceStore((s) => s.counterparties.find((c) => c.id === id));
  return <FiledPage kind="merchant" id={id} name={merchant?.name} />;
}
