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
import type { AccountRow } from '@/shared/types/accounts';
import type { Sending } from '@/lib/mutate-body';
import type { ActionName } from '@/shared/api/actions';
import { readLimitMs } from '@/lib/reach';
import { localToday } from '@/shared/local-today';
import { useFinanceStore } from './index';
import { needsRunAfter } from './scheduled/run-after-save';
import { sharedSlices } from './structural-share';
import { closeUndoAfter } from './undo-offer';

let applied = 0;

/** How often a state of the server was put into the store. When it has changed since a request
 *  was sent, what that request answers can be older than what is on screen. */
export const statesApplied = (): number => applied;

/** Put a fresh server state into the store. Every part that didn't change keeps
 *  its old object, so only the components reading what did change re-render
 *  (setState(state) re-rendered the whole app after every mutation and every
 *  focus refresh). */
export function applyServerState(state: object): void {
  applied += 1;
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

/** A mutation on its way. */
interface Sent {
  at: number;
  /** Something that can be newer than its answer has been put on screen since. */
  passed: boolean;
}
/** Mutations sent and not answered yet, in the order they were sent. */
const inFlight = new Map<Promise<SyncResult>, Sent>();

/** Fired on `window` for an answer that came too late to be shown: read the ledger instead. */
export const READ_AGAIN_EVENT = 'finch:read-again';

/** What the server answered to `sent`, unless something newer may be on screen. */
function applyAnswer(state: object, sent: Sent): void {
  if (sent.passed) return void window.dispatchEvent(new Event(READ_AGAIN_EVENT));
  for (const other of inFlight.values()) {
    if (other === sent) break;
    other.passed = true;
  }
  applyServerState(state);
}

/** What a read said. The answer to a save still on its way can be from before it. */
export function applyRead(state: object): void {
  for (const sent of inFlight.values()) sent.passed = true;
  applyServerState(state);
}

/** Those a read waits for. One that has had no answer for as long as a read may take is
 *  probably lost, and is never dropped, so it can't hold up the page for good. */
const awaited = () => [...inFlight].filter(([, { at }]) => Date.now() - at < readLimitMs);

/** Whether a mutation of this tab is unanswered: what the server says meanwhile may lack it. */
export const savesOnTheirWay = (): boolean => awaited().length > 0;

/** Wait until none is left. */
export async function savesAnswered(): Promise<void> {
  for (let left = awaited(); left.length > 0; left = awaited()) {
    const end = Math.max(...left.map(([, { at }]) => at)) + readLimitMs;
    await settledWithin(left.map(([sent]) => sent), end - Date.now());
  }
}

async function settledWithin(sent: Promise<unknown>[], ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); });
  await Promise.race([Promise.allSettled(sent), limit]);
  clearTimeout(timer);
}

/** Wait until the server has answered, or refused, every mutation already on its
 *  way from this tab. They are separate requests and can overtake each other, so an
 *  action that depends on the ones before it waits here first. A request that gets
 *  no answer at all is only waited for `limitMs`. */
export async function mutationsSettled(limitMs = 5000): Promise<void> {
  if (inFlight.size === 0) return;
  await settledWithin([...inFlight.keys()], limitMs);
}

function onItsWay(ask: (sent: Sent) => Promise<SyncResult>, action: ActionName, args?: object): Promise<SyncResult> {
  const mark: Sent = { at: Date.now(), passed: false };
  const sent = ask(mark);
  inFlight.set(sent, mark);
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

export function syncMutation<A extends ActionName>(action: A, ...sending: Sending<A>): Promise<SyncResult> {
  if (typeof window === 'undefined') return Promise.resolve({ ok: true });
  return onItsWay((sent) => send(sent, action, ...sending), action, sending[0]);
}

function send<A extends ActionName>(sent: Sent, action: A, ...sending: Sending<A>): Promise<SyncResult> {
  return import('@/lib/api-client')
    .then(({ mutateWithOutcome }) => mutateWithOutcome(action, ...sending))
    .then(({ state, count, entryId, undo }) => {
      applyAnswer(state, sent);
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

/** `syncMutation` for a form that stays open until its save is done: it shows a
 *  failure itself, so there is no toast. After a failure the server's state is read
 *  again before this resolves, because the write may have gone through and only its
 *  answer got lost; the caller can look for it in the store. */
export function trySync<A extends ActionName>(action: A, ...sending: Sending<A>): Promise<SyncResult> {
  if (typeof window === 'undefined') return Promise.resolve({ ok: true });
  return onItsWay((sent) => sendQuietly(sent, action, ...sending), action, sending[0]);
}

async function sendQuietly<A extends ActionName>(sent: Sent, action: A, ...sending: Sending<A>): Promise<SyncResult> {
  const { fetchState, mutateWithOutcome } = await import('@/lib/api-client');
  try {
    const { state, count, entryId, undo } = await mutateWithOutcome(action, ...sending);
    applyAnswer(state, sent);
    return { ok: true, count, entryId, undo };
  } catch (error) {
    // For a ledger that won't open, which has a notice of its own.
    window.dispatchEvent(new CustomEvent<SyncFailedDetail>(SYNC_FAILED_EVENT, { detail: { action, error, handled: true } }));
    // Once: the form waits for this to say that the save failed. StoreHydration goes on trying.
    const read = await fetchState({ once: true }).then((state) => { applyRead(state); return true; }, () => false);
    const { status } = error as { status?: number };
    // A fault can come after the write went through; then only the ledger tells.
    return { ok: false, error, unknown: status === undefined || (status >= 500 && !read) };
  }
}
