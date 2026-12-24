'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useLedger } from '@/components/ledger-provider';
import { backIsFree } from '@/components/use-hold-back';
import { useHydrated } from '@/components/use-hydrated';

/**
 * Keeps the open item (an account, a budget, a scheduled item) and the active
 * ledger together: the list beside it and every converted figure come from the
 * active ledger. Opening an item of another ledger, by a link or Back, shows that
 * ledger in this tab only; what the user last picked stays, and other tabs don't
 * notice. When the user picks another ledger, the item closes to `listHref`.
 *
 * True once the two agree, never before a ledger has arrived: a row of the sample is
 * not followed. Draw a skeleton until then: the figures would be in the wrong ledger's
 * currency.
 */
export function useFollowLedger(item: { id: string; ledgerId: string } | undefined, listHref: string): boolean {
  const { activeId, followLedger } = useLedger();
  const router = useRouter();
  const hydrated = useHydrated();
  const { id, ledgerId } = (hydrated && item) || {};
  const agreed = useRef<string | null>(null);
  useEffect(() => {
    if (!id || !ledgerId) return;
    let here = true;
    if (ledgerId === activeId) agreed.current = id;
    // Another ledger may be on because it was just made, in a dialog that held Back.
    else if (agreed.current === id) void backIsFree().then(() => { if (here) router.replace(listHref); });
    else followLedger(ledgerId);
    return () => { here = false; };
  }, [id, ledgerId, activeId, followLedger, router, listHref]);
  return hydrated && ledgerId === activeId;
}
