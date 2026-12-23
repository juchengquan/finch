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
import type { MutateOptions } from '@/lib/mutate-body';
import { localToday } from '@/lib/local-today';
import { useFinanceStore } from './index';
import { needsRunAfter } from './scheduled/run-after-save';
import { sharedSlices } from './structural-share';
import { closeUndoAfter } from './undo-offer';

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
  /** The caller tells the user and has read the state again (`trySync`). */
  handled?: boolean;
}

/** What a sync resolved to. `count` is present only for actions that report
 *  one (the copies, the bulk actions); `entryId` only for an add that created an entry;
 *  `undo` only for a delete that can be undone (`useUndoToast`). A
 *  failure is `ok: false` after the store has been told to reload and the user
 *  has been warned. Callers that just fire a mutation can ignore the promise. */
export type SyncResult =
  | { ok: true; count?: number; entryId?: string; undo?: string }
  | {
      ok: false;
      error: unknown;
      /** Whether it was saved isn't known: no answer came (`trySync` only). */
      unknown?: boolean;
    };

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

function onItsWay(sent: Promise<SyncResult>, action: string, args?: Record<string, unknown>): Promise<SyncResult> {
  inFlight.add(sent);
  void sent.finally(() => inFlight.delete(sent));
  void sent.then(({ ok }) => {
    if (ok) closeUndoAfter(action);
    const today = localToday();
    // Here, so that it follows a save whichever way a form sends it. Ambient, as on load.
    if (ok && needsRunAfter(action, args, useFinanceStore.getState().scheduled, today)) {
      void trySync('generateDueScheduled', { today }, { origin: 'ambient' });
    }
  });
  return sent;
}

export function syncMutation(action: string, args?: Record<string, unknown>): Promise<SyncResult> {
  if (typeof window === 'undefined') return Promise.resolve({ ok: true });
  return onItsWay(send(action, args), action, args);
}

function send(action: string, args?: Record<string, unknown>): Promise<SyncResult> {
  return import('@/lib/api-client')
    .then(({ mutateWithOutcome }) => mutateWithOutcome(action, args))
    .then(({ state, count, entryId, undo }) => {
      applyServerState(state);
      return { ok: true as const, count, entryId, undo };
    })
    .catch((err) => {
      console.error(`Sync failed (${action})`, err);
      window.dispatchEvent(
        new CustomEvent<SyncFailedDetail>(SYNC_FAILED_EVENT, { detail: { action, error: err } }),
      );
      return { ok: false as const, error: err };
    });
}

/** Several writes that are one change to the user, one after the other. Only the last
 *  answer goes into the store, so a list on screen doesn't pass through the states in
 *  between. The first refusal stops the rest and is told as in `syncMutation`. */
export function syncInOrder(writes: readonly { action: string; args: Record<string, unknown> }[]): Promise<SyncResult> {
  if (typeof window === 'undefined' || writes.length === 0) return Promise.resolve({ ok: true });
  const run = async (): Promise<SyncResult> => {
    const { mutateWithOutcome } = await import('@/lib/api-client');
    for (const [i, { action, args }] of writes.entries()) {
      try {
        const { state } = await mutateWithOutcome(action, args);
        if (i === writes.length - 1) applyServerState(state);
      } catch (error) {
        console.error(`Sync failed (${action})`, error);
        window.dispatchEvent(new CustomEvent<SyncFailedDetail>(SYNC_FAILED_EVENT, { detail: { action, error } }));
        return { ok: false, error };
      }
    }
    return { ok: true };
  };
  return onItsWay(run(), writes[0].action, writes[0].args);
}

/** `syncMutation` for a form that stays open until its save is done: it shows a
 *  failure itself, so there is no toast. After a failure the server's state is read
 *  again before this resolves, because the write may have gone through and only its
 *  answer got lost; the caller can look for it in the store. */
export function trySync(action: string, args?: Record<string, unknown>, opts?: MutateOptions): Promise<SyncResult> {
  if (typeof window === 'undefined') return Promise.resolve({ ok: true });
  return onItsWay(sendQuietly(action, args, opts), action, args);
}

async function sendQuietly(action: string, args?: Record<string, unknown>, opts?: MutateOptions): Promise<SyncResult> {
  const { fetchState, mutateWithOutcome } = await import('@/lib/api-client');
  try {
    const { state, count, entryId, undo } = await mutateWithOutcome(action, args, opts);
    applyServerState(state);
    return { ok: true, count, entryId, undo };
  } catch (error) {
    // For a ledger that won't open, which has a notice of its own.
    window.dispatchEvent(new CustomEvent<SyncFailedDetail>(SYNC_FAILED_EVENT, { detail: { action, error, handled: true } }));
    const read = await fetchState().then((state) => { applyServerState(state); return true; }, () => false);
    const { status } = error as { status?: number };
    // A fault can come after the write went through; then only the ledger tells.
    return { ok: false, error, unknown: status === undefined || (status >= 500 && !read) };
  }
}
