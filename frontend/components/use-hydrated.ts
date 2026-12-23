'use client';

import { useSyncExternalStore } from 'react';

// Whether the store has finished its first server load. Kept outside the
// finance store on purpose: it is a client lifecycle fact, not ledger data
// the server projects, so it must not travel in /api/state or a backup.
//
// The seeded pages render a skeleton until this flips, instead of painting the
// demo seed as if it were the user's ledger. Once true it stays true for the
// life of the tab (client navigations don't reload the store).
let hydrated = false;
const listeners = new Set<() => void>();

/** Called by StoreHydration when the first load settles (success or failure:
 *  a failed load keeps the seed, and the notice explains why). */
export function markHydrated(): void {
  if (hydrated) return;
  hydrated = true;
  for (const listener of listeners) listener();
}

/** Test-only: a page that has just been opened. */
export function _resetHydratedForTests(): void {
  hydrated = false;
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** True once the first server load has settled. False during SSR and the
 *  first client render, so the server and client agree on the skeleton. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => hydrated,
    () => false,
  );
}
