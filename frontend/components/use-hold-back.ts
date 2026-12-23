'use client';

import { useEffect } from 'react';
import { guardBack } from '@/lib/back-guard';

/** While `busy`, the browser's Back button stays on the page: a save that is on its way
 *  (or an import, or a delete) must not be left half done, and what the answer says must
 *  still be seen. Nothing else is held: a dialog with something typed in it is
 *  useLeaveGuard's (components/use-leave-guard.tsx). */
export function useHoldBack(busy: boolean): void {
  useEffect(() => {
    if (!busy) return;
    const release = guardBack(() => true);
    return () => void release();
  }, [busy]);
}
