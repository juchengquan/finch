// Whether the server can be reached, and opens the ledger, for the quiet bar
// (components/reach-notice.tsx), and what to do meanwhile.
//
// A read that got no answer of finch's says it can't (lost); the first one of any kind
// takes that back (back). While it can't, whoever listens is asked to try again every
// while - a page that stays in front keeps trying, and the bar goes away by itself.

import { create } from 'zustand';

interface Reach {
  away: boolean;
  /** No answer came from the server. */
  lost: () => void;
  /** The server answered. */
  back: () => void;
  /** While no ledger has arrived: how many reads of it in a row were answered with a fault of
   *  finch's own (5xx). StoreHydration counts them, and says when there are none (`sound`). */
  faults: number;
  fault: () => void;
  sound: () => void;
}

/** From so many on the bar says it: one alone is a hiccup (owner decision, 2026-12-24). */
export const FAULTS_TO_SAY = 2;

export const useReach = create<Reach>((set, get) => ({
  away: false,
  lost: () => {
    if (get().away) return;
    set({ away: true, faults: 0 }); // no answer is no fault: what comes after begins anew
    startAsking();
  },
  back: () => {
    if (!get().away) return;
    stopAsking();
    set({ away: false });
  },
  faults: 0,
  fault: () => set({ faults: get().faults + 1 }),
  sound: () => { if (get().faults > 0) set({ faults: 0 }); },
}));

/** How long to wait before each try again: 1 s, then twice as long, at most 30 s. */
export const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 16000, 30000];

/** A read of a page is dropped once nothing has arrived for so long, and counts as no answer
 *  (owner decision, 2026-12-23): a server that hangs would otherwise be waited for forever. A
 *  save is never dropped; after as long, reads stop waiting for it (lib/store/hydrate.ts). */
const READ_LIMIT_MS = 15_000;

/** After this a save without an answer gets a read beside it, to find out whether the server is
 *  there (lib/api-client.ts). */
const SAVE_QUIET_MS = 8000;

/** After this a save without an answer is one to speak of, when its change isn't on screen
 *  (owner decision, 2026-12-24): quick changes leave it for a moment while finch answers
 *  normally (lib/store/hydrate.ts). */
const SAVE_LATE_MS = 2000;

/** Every 30 s while unreachable. */
const ASK_AGAIN_MS = 30_000;

/** The one in use, for the look at a ledger finch refuses too (StoreHydration). */
export let askAgainMs = ASK_AGAIN_MS;
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function startAsking(): void {
  if (listeners.size === 0) return;
  timer ??= setInterval(() => {
    for (const listener of listeners) listener();
  }, askAgainMs);
  // Never keeps the process running (the tests' processes).
  (timer as { unref?: () => void }).unref?.();
}

function stopAsking(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Calls `tryAgain` every 30 s while the server can't be reached. Returns how to stop it. */
export function whenReachableAgain(tryAgain: () => void): () => void {
  listeners.add(tryAgain);
  if (useReach.getState().away) startAsking();
  return () => {
    listeners.delete(tryAgain);
    if (listeners.size === 0) stopAsking();
  };
}

/** The delays in use, for the retry of a read (api-client.ts). */
export let retryDelays = RETRY_DELAYS_MS;
/** The limit in use. */
export let readLimitMs = READ_LIMIT_MS;
/** The time before a read beside a save. */
export let saveQuietMs = SAVE_QUIET_MS;
/** The time before a missing change is spoken of. */
export let saveLateMs = SAVE_LATE_MS;

/** Test-only: the waits, short. Null puts them back. */
export function _setWaitsForTests(opts: { askAgainMs?: number; retryDelaysMs?: number[]; readLimitMs?: number; saveQuietMs?: number; saveLateMs?: number } | null): void {
  askAgainMs = opts?.askAgainMs ?? ASK_AGAIN_MS;
  retryDelays = opts?.retryDelaysMs ?? RETRY_DELAYS_MS;
  readLimitMs = opts?.readLimitMs ?? READ_LIMIT_MS;
  saveQuietMs = opts?.saveQuietMs ?? SAVE_QUIET_MS;
  saveLateMs = opts?.saveLateMs ?? SAVE_LATE_MS;
  useReach.setState({ away: false, faults: 0 });
  stopAsking();
}
