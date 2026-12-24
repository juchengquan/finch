'use client';

import { useParams } from 'next/navigation';
import { TransactionPage } from '@/components/transaction-dialog';

/** A link to one transaction. The one page without the shell (PageShell), so it makes room for
 *  a banner along the top itself, and scrolls below it, as the shell does. */
export default function TxPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden pt-[var(--finch-notice-height,0px)]">
      <div className="min-h-0 flex-1 overflow-y-auto [overscroll-behavior:contain]">
        <TransactionPage key={id} id={id} backHref="/activity" />
      </div>
    </div>
  );
}
