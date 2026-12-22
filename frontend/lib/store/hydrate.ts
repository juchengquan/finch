// frontend/lib/store/hydrate.ts — the server-bridge helper. Moved from
// lib/store.ts:375-400. The store's per-domain action creators call
// syncMutation(action, args) after their optimistic local update; the
// server's POST /api/mutate returns a fresh ProjectedState, applied with
// applyServerState (structurally shared, so unchanged slices keep identity).
//
// This module is the SOLE entry point for the client → server mutation
// round-trip. It depends on `@/lib/api-client` (dynamic import to
// avoid SSR window access) and on the store's `useFinanceStore`.

import { endStaleSessions } from '@/lib/reconcile-session';
import type { AccountRow } from '@/lib/db/domain/accounts/types';
import { useFinanceStore } from './index';
import { sharedSlices } from './structural-share';

/** Put a fresh server state into the store. Every part that didn't change keeps
 *  its old object, so only the components reading what did change re-render
 *  (setState(state) re-rendered the whole app after every mutation and every
 *  focus refresh). */
export function applyServerState(state: object): void {
  useFinanceStore.setState((s) => sharedSlices(s as unknown as Record<string, unknown>, state as Record<string, unknown>));
  const { accounts } = state as { accounts?: AccountRow[] };
  if (accounts) endStaleSessions(accounts);
}

/** Fired on `window` when the server rejects a mutation. The optimistic
 *  local change is then wrong: StoreHydration listens, reloads the server's
 *  state (dropping that change) and tells the user. */
export const SYNC_FAILED_EVENT = 'finch:sync-failed';

export interface SyncFailedDetail {
  action: string;
  error: unknown;
}

/** What a sync resolved to. `count` is present only for actions that report
 *  one (the copies); `entryId` only for an add that created an entry. A
 *  failure is `ok: false` after the store has been told to reload and the user
 *  has been warned. Callers that just fire a mutation can ignore the promise. */
export type SyncResult =
  | { ok: true; count?: number; entryId?: string }
  | { ok: false; error: unknown };

/** Mutations sent and not answered yet. */
const inFlight = new Set<Promise<SyncResult>>();

/** Wait until the server has answered, or refused, every mutation already on its
 *  way from this tab. They are separate requests and can overtake each other, so an
 *  action that depends on the ones before it waits here first. A request that gets
 *  no answer at all is only waited for `limitMs`. */
export async function mutationsSettled(limitMs = 5000): Promise<void> {
  if (inFlight.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => { timer = setTimeout(resolve, limitMs); });
  await Promise.race([Promise.allSettled([...inFlight]), limit]);
  clearTimeout(timer);
}

export function syncMutation(action: string, args?: Record<string, unknown>): Promise<SyncResult> {
  if (typeof window === 'undefined') return Promise.resolve({ ok: true });
  const sent = send(action, args);
  inFlight.add(sent);
  void sent.finally(() => inFlight.delete(sent));
  return sent;
}

function send(action: string, args?: Record<string, unknown>): Promise<SyncResult> {
  return import('@/lib/api-client')
    .then(({ mutateWithOutcome }) => mutateWithOutcome(action, args))
    .then(({ state, count, entryId }) => {
      applyServerState(state);
      return { ok: true as const, count, entryId };
    })
    .catch((err) => {
      console.error(`Sync failed (${action})`, err);
      window.dispatchEvent(
        new CustomEvent<SyncFailedDetail>(SYNC_FAILED_EVENT, { detail: { action, error: err } }),
      );
      return { ok: false as const, error: err };
    });
}
