// Whether the server can be reached, for the quiet bar (components/reach-notice.tsx),
// and what to do meanwhile.
//
// A read that got no answer at all says it can't (lost); the first answer of any kind
// takes that back (back). While it can't, whoever listens is asked to try again every
// while - a page that stays in front keeps trying, and the bar goes away by itself.

import { create } from 'zustand';

interface Reach {
  away: boolean;
  /** No answer came from the server. */
  lost: () => void;
  /** The server answered. */
  back: () => void;
}

export const useReach = create<Reach>((set, get) => ({
  away: false,
  lost: () => {
    if (get().away) return;
    set({ away: true });
    startAsking();
  },
  back: () => {
    if (!get().away) return;
    stopAsking();
    set({ away: false });
  },
}));

/** Whether a failure means no answer came: the server isn't there (fetch's own failure),
 *  or something in front of it couldn't reach it (502, 504). A 503 is the server's own
 *  answer - a busy ledger, a stop - and is shown as it is. */
export function noAnswer(err?: unknown, status?: number): boolean {
  if (status !== undefined) return status === 502 || status === 504;
  return err instanceof TypeError;
}

/** How long to wait before each try again: 1 s, then twice as long, at most 30 s. */
export const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 16000, 30000];

/** Every 30 s while unreachable. */
const ASK_AGAIN_MS = 30_000;

// Under `bun test` neither the pauses nor the asking happen unless a test sets them:
// a form test that simulates a lost answer would otherwise wait a minute for the next try.
const TESTING = process.env.NODE_ENV === 'test';
let askAgainMs = TESTING ? 0 : ASK_AGAIN_MS;
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function startAsking(): void {
  if (askAgainMs <= 0) return;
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
  return () => {
    listeners.delete(tryAgain);
  };
}

/** The delays in use, for the retry of a read (api-client.ts). */
export let retryDelays = TESTING ? [] : RETRY_DELAYS_MS;

/** Test-only: the waits, short. Null puts them back. */
export function _setWaitsForTests(opts: { askAgainMs?: number; retryDelaysMs?: number[] } | null): void {
  askAgainMs = opts ? (opts.askAgainMs ?? ASK_AGAIN_MS) : TESTING ? 0 : ASK_AGAIN_MS;
  retryDelays = opts?.retryDelaysMs ?? (TESTING ? [] : RETRY_DELAYS_MS);
  useReach.setState({ away: false });
  stopAsking();
}
