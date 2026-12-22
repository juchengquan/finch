'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useLedger } from '@/components/ledger-provider';

/**
 * Keeps the open item (an account, a budget, a scheduled item) and the active
 * ledger together: the list beside it and every converted figure come from the
 * active ledger. Opening an item of another ledger, by a link or Back, shows that
 * ledger in this tab only; what the user last picked stays, and other tabs don't
 * notice. When the user picks another ledger, the item closes to `listHref`.
 *
 * True once the two agree. Draw a skeleton until then: the figures would be in the
 * wrong ledger's currency.
 */
export function useFollowLedger(item: { id: string; ledgerId: string } | undefined, listHref: string): boolean {
  const { activeId, followLedger } = useLedger();
  const router = useRouter();
  const { id, ledgerId } = item ?? {};
  const agreed = useRef<string | null>(null);
  useEffect(() => {
    if (!id || !ledgerId) return;
    if (ledgerId === activeId) agreed.current = id;
    else if (agreed.current === id) router.replace(listHref);
    else followLedger(ledgerId);
  }, [id, ledgerId, activeId, followLedger, router, listHref]);
  return ledgerId === activeId;
}
