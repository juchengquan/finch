'use client';

import { useSyncExternalStore } from 'react';

// Whether a ledger has arrived from the server since the page was opened. Kept outside the
// finance store on purpose: it is a client lifecycle fact, not ledger data
// the server projects, so it must not travel in /api/state or a backup.
//
// Until this flips the store holds the demo seed, not the user's ledger. However long that
// takes, the pages draw a skeleton, nothing says what the ledger holds, and there is no way
// to add to it (owner decision, 2026-12-24). Once true it stays true for the life of the tab
// (client navigations don't reload the store).
let hydrated = false;
const listeners = new Set<() => void>();

/** Called by StoreHydration when the first state of the server is in the store. */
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

const never = () => () => {};

/** True on the client, and false for the server's render and the first one of the client, so
 *  they agree: for a choice kept in the browser, such as the theme, that has nothing to do
 *  with a ledger's arriving. */
export function useOnClient(): boolean {
  return useSyncExternalStore(never, () => true, () => false);
}

/** True once a ledger has arrived. False during SSR and the first client render, so the
 *  server and client agree on the skeleton. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => hydrated,
    () => false,
  );
}
