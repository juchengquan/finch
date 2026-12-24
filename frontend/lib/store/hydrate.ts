// frontend/lib/store/hydrate.ts — the server-bridge helper. Moved from
// lib/store.ts:375-400. The store's per-domain action creators call
// syncMutation(action, args) after their optimistic local update; the
// server's POST /api/mutate returns a fresh ProjectedState, applied with
// applyServerState (structurally shared, so unchanged slices keep identity).
//
// This module is the SOLE entry point for the client → server mutation
// round-trip. It depends on `@/lib/api-client` (dynamic import to
// avoid SSR window access) and on the store's `useFinanceStore`.
//
// Which state is the later one is the server's to say: every state it sends carries a stamp
// (shared/state-stamp.ts), taken one at a time with the ledger's own changes. A state older
// than the one on screen is dropped, whatever order answers arrive in.

import { create } from 'zustand';
import { endStaleSessions } from '@/lib/reconcile-session';
import type { ExchangeRate } from '@/shared/types/exchangeRates';
import type { AccountRow } from '@/shared/types/accounts';
import type { Sending } from '@/lib/mutate-body';
import type { ActionName } from '@/shared/api/actions';
import { readLimitMs, saveLateMs } from '@/lib/reach';
import { localToday } from '@/shared/local-today';
import { includesSave } from '@/shared/saves';
import { parseStateStamp, type StateStamp } from '@/shared/state-stamp';
import { useFinanceStore } from './index';
import { needsRunAfter } from './scheduled/run-after-save';
import { sharedSlices } from './structural-share';
import { closeUndoAfter } from './undo-offer';

/** The stamp of the state on screen, and of the rates on screen (a slice can arrive apart
 *  from its state). */
let shown: StateStamp | null = null;
let shownRates: StateStamp | null = null;
let applied = 0;

/** How many states have been put on screen: whether one came while something was waiting. */
export const statesApplied = (): number => applied;

/** Test-only: as a page that has just loaded. */
export function _resetStampsForTests(): void {
  shown = null;
  shownRates = null;
}

/** Test-only: the stamps the screen is based on. */
export function _shownForTests(): { state: StateStamp | null; rates: StateStamp | null } {
  return { state: shown, rates: shownRates };
}

/** Whether `a` is later than `b`: the same server's higher number, or another server process
 *  (it restarted: its numbers start again). Another process is always taken, so a page never
 *  shuts out the server that is answering it; a late answer from one before can then be
 *  shown until the live one answers again. Wall clocks play no part in this. */
function ahead(a: StateStamp, b: StateStamp | null): boolean {
  if (!b) return true;
  if (a.instance === b.instance) return a.seq > b.seq;
  return true;
}

function put(slices: object): void {
  applied += 1;
  useFinanceStore.setState((s) => sharedSlices(s as unknown as Record<string, unknown>, slices as Record<string, unknown>));
  const { accounts } = slices as { accounts?: AccountRow[] };
  if (accounts) endStaleSessions(accounts);
}

/** Put a fresh server state into the store, unless one at least as new is there already
 *  (`stamp`: shared/state-stamp.ts; absent from an older server, or in a test, and then it
 *  is always put). Every part that didn't change keeps its old object, so only the components
 *  reading what did change re-render. True when it was put. `saves` lists the saves the state
 *  includes (shared/saves.ts): a change of one that is waiting and isn't there leaves the
 *  screen now. A server that doesn't list them says nothing about that. */
export function applyServerState(state: object, stamp?: string | null, saves?: string): boolean {
  const s = parseStateStamp(stamp);
  if (s && !ahead(s, shown)) return false;
  let slices = state as Record<string, unknown>;
  if (s) {
    if ('exchangeRates' in slices && !ahead(s, shownRates)) {
      // The rates on screen came from a later step (on their own): this state's are older.
      slices = { ...slices };
      delete slices.exchangeRates;
    } else if ('exchangeRates' in slices) {
      shownRates = s;
    }
    shown = s;
  }
  put(slices);
  for (const sent of inFlight.values()) sent.missing = !!sent.id && !!saves && !includesSave(saves, sent.id);
  look();
  return true;
}

/** The exchange rates a fetch stored (POST /api/rates), alone: put only if not older than the
 *  rates on screen, or the state on screen; and they don't move the state's stamp. */
export function applyExchangeRates(rates: ExchangeRate[], stamp?: string | null): boolean {
  const s = parseStateStamp(stamp);
  if (s && (!ahead(s, shown) || !ahead(s, shownRates))) return false;
  if (s) shownRates = s;
  put({ exchangeRates: rates });
  return true;
}

/** Fired on `window` when the server rejects a mutation. The optimistic
 *  local change is then wrong: StoreHydration listens, reloads the server's
 *  state (dropping that change) and tells the user. */
export const SYNC_FAILED_EVENT = 'finch:sync-failed';

/** The codes of the server's answers for a ledger that can't be had: it won't open it, or it
 *  is busy. Given before anything is written, so a save they answer wasn't done. */
export function isLedgerUnavailable(code: string | undefined): code is string {
  return !!code && (code.startsWith('error.ledgerRefused.') || code === 'error.ledgerBusy');
}

export interface SyncFailedDetail {
  action: string;
  error: unknown;
  /** The caller tells the user, and has read the state again (`trySync`): `error` is how
   *  that read failed, and absent when the ledger answered. */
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
  /** Its id (shared/saves.ts), when it is a change the person made on a page. A form's or a
   *  dialog's own save has none, nor has one finch makes by itself. */
  id?: string;
  /** The state on screen doesn't have its change. */
  missing?: boolean;
  /** It has had no answer for `saveLateMs`. */
  late?: boolean;
}
/** What a save answered with: its result, and the state of the ledger in that answer. */
interface Answered {
  result: SyncResult;
  state?: { scheduled?: unknown[] };
}
/** Mutations sent and not answered yet. */
const inFlight = new Map<Promise<Answered>, Sent>();

/** Whether a change the person made is gone from the screen, and its save unanswered for so
 *  long that it has to be said (StoreHydration says it). */
export const useChangeMissing = create<{ missing: boolean }>(() => ({ missing: false }));
export const changeMissing = (): boolean => [...inFlight.values()].some(({ missing, late }) => missing && late);
function look(): void {
  const missing = changeMissing();
  if (missing !== useChangeMissing.getState().missing) useChangeMissing.setState({ missing });
}

/** This page's name in the ids of its saves. */
const page = Math.random().toString(36).slice(2, 10).padEnd(8, '0');
let numbered = 0;

let own = false;
/** Send a save from a dialog that stays open until its answer is there: `ownSave(() =>
 *  updateTag(…))`. The dialog tells the person itself, so a refresh meanwhile says nothing.
 *  Every other save by `syncMutation` is spoken of when its change is gone from the screen. */
export function ownSave<T>(send: () => T): T {
  own = true;
  try {
    return send();
  } finally {
    own = false;
  }
}

/** Those a read waits for, with how to wait for them. One that has had no answer for as long
 *  as a read may take is probably lost, and is never dropped, so it can't hold up the page
 *  for good. */
const awaited = () =>
  [...inFlight].filter(([, { at }]) => Date.now() - at < readLimitMs).map(([done, { at }]) => ({ done, at }));

/** Whether a mutation of this tab is unanswered: what the server says meanwhile may lack it. */
export const savesOnTheirWay = (): boolean => awaited().length > 0;

/** Wait until none of those is left. */
export async function savesAnswered(): Promise<void> {
  for (let left = awaited(); left.length > 0; left = awaited()) {
    const end = Math.max(...left.map(({ at }) => at)) + readLimitMs;
    await settledWithin(left.map(({ done }) => done), end - Date.now());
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

function onItsWay(
  ask: (sent: Sent) => Promise<Answered>,
  action: ActionName,
  args?: object,
  id?: string,
): Promise<SyncResult> {
  const sent: Sent = { at: Date.now(), id };
  const running = ask(sent);
  inFlight.set(running, sent);
  const late = id && setTimeout(() => { sent.late = true; look(); }, saveLateMs);
  void running.finally(() => {
    clearTimeout(late);
    inFlight.delete(running);
    look();
  });
  void running.then(({ result, state }) => {
    if (result.ok) closeUndoAfter(action);
    const today = localToday();
    // Here, so that it follows a save whichever way a form sends it. Ambient, as on load.
    // From the state in the save's own answer: the one on screen may be a later one already.
    const items = (state?.scheduled ?? []) as Parameters<typeof needsRunAfter>[2];
    if (result.ok && needsRunAfter(action, args, items, today)) {
      void trySync('generateDueScheduled', { today }, { origin: 'ambient' });
    }
  });
  return running.then(({ result }) => result);
}

export function syncMutation<A extends ActionName>(action: A, ...sending: Sending<A>): Promise<SyncResult> {
  if (typeof window === 'undefined') return Promise.resolve({ ok: true });
  return onItsWay((sent) => send(sent, action, ...sending), action, sending[0], own ? undefined : `${page}:${++numbered}`);
}

function send<A extends ActionName>(sent: Sent, action: A, ...[args, opts]: Sending<A>): Promise<Answered> {
  return import('@/lib/api-client')
    .then(({ mutateWithOutcome }) => mutateWithOutcome(action, ...([args, { ...opts, save: sent.id }] as Sending<A>)))
    .then(({ state, stamp, saves, count, entryId, undo }) => {
      applyServerState(state, stamp, saves);
      return { result: { ok: true as const, count, entryId, undo }, state };
    })
    .catch((err) => {
      console.error(`Sync failed (${action})`, err);
      sent.missing = false; // what is said now is about its failure
      window.dispatchEvent(
        new CustomEvent<SyncFailedDetail>(SYNC_FAILED_EVENT, { detail: { action, error: err } }),
      );
      return { result: { ok: false as const, error: err } };
    });
}

/** `syncMutation` for a form that stays open until its save is done: it shows a
 *  failure itself, so there is no toast. After a failure the server's state is read
 *  again before this resolves, because the write may have gone through and only its
 *  answer got lost; the caller can look for it in the store. */
export function trySync<A extends ActionName>(action: A, ...sending: Sending<A>): Promise<SyncResult> {
  if (typeof window === 'undefined') return Promise.resolve({ ok: true });
  return onItsWay(() => sendQuietly(action, ...sending), action, sending[0]);
}

async function sendQuietly<A extends ActionName>(action: A, ...sending: Sending<A>): Promise<Answered> {
  const { fetchStateStamped, mutateWithOutcome } = await import('@/lib/api-client');
  try {
    const { state, stamp, saves, count, entryId, undo } = await mutateWithOutcome(action, ...sending);
    applyServerState(state, stamp, saves);
    return { result: { ok: true, count, entryId, undo }, state };
  } catch (error) {
    const before = statesApplied();
    let unread: unknown;
    // Once: the form waits for this to say that the save failed. StoreHydration goes on trying.
    // Ordered by its stamp like any state: an older one than the screen's changes nothing.
    const read = await fetchStateStamped({ once: true }).then(({ state, stamp, saves }) => { applyServerState(state, stamp, saves); return true; }, (err) => { unread = err; return false; });
    // For the notice of a ledger that can't be had. One that answered meanwhile can.
    window.dispatchEvent(new CustomEvent<SyncFailedDetail>(SYNC_FAILED_EVENT, { detail: { action, error: statesApplied() === before ? unread : undefined, handled: true } }));
    const { status } = error as { status?: number };
    // A fault can come after the write went through; then only the ledger tells. A busy ledger
    // (503) refused this try, but an earlier one, unanswered, may have gone through.
    return { result: { ok: false, error, unknown: status === undefined || (status >= 500 && !read) } };
  }
}
