'use client';

import { useEffect } from 'react';
import { useHydrated } from '@/components/use-hydrated';
import { checkRates } from '@/components/use-rate-updates';

/** How often one tab asks. The server decides whether it is time to fetch; this only
 *  spares it a question each time the window comes to the front. */
const ASK_EVERY_MS = 10 * 60 * 1000;

/** Has the server fetch today's exchange rates when finch is opened, or comes back to
 *  the front, as the native app does. After the ledger is on screen, and without a word
 *  when it fails: Currencies & rates says so. */
export function RatesOnOpen() {
  const hydrated = useHydrated();
  useEffect(() => {
    if (!hydrated) return;
    let askedAt = -Infinity;
    const ask = () => {
      if (document.visibilityState !== 'visible' || performance.now() - askedAt < ASK_EVERY_MS) return;
      askedAt = performance.now();
      checkRates().catch(() => {});
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    window.addEventListener('focus', ask);
    return () => {
      document.removeEventListener('visibilitychange', ask);
      window.removeEventListener('focus', ask);
    };
  }, [hydrated]);
  return null;
}
