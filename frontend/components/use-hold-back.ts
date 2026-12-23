'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { guardBack } from '@/lib/back-guard';

/** One for each hold, done once its history entry is off again. */
const holds = new Set<Promise<void>>();

/** While `busy`, the browser's Back button stays on the page: a save that is on its way
 *  (or an import, or a delete) must not be left half done, and what the answer says must
 *  still be seen. Nothing else is held: a dialog with something typed in it is
 *  useLeaveGuard's (components/use-leave-guard.tsx). */
export function useHoldBack(busy: boolean): void {
  useEffect(() => {
    if (!busy) return;
    const release = guardBack(() => true);
    let done!: () => void;
    const hold = new Promise<void>((resolve) => { done = resolve; });
    holds.add(hold);
    // Also when letting go failed: pages wait for this.
    return () => void release().finally(() => { holds.delete(hold); done(); });
  }, [busy]);
}

/** Wait here before going to another page once a save is done. Letting go of Back takes a
 *  history entry off, and Next.js drops a navigation that is under way when that happens. */
export async function backIsFree(): Promise<void> {
  while (holds.size > 0) await Promise.all(holds);
}

/** Leave the page for `href` once `when` is true, such as when its item is gone. */
export function useGoOn(when: boolean, href: string): void {
  const router = useRouter();
  useEffect(() => {
    if (!when) return;
    let here = true;
    void backIsFree().then(() => { if (here) router.replace(href); });
    return () => { here = false; };
  }, [when, router, href]);
}
