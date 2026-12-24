// Gives each ledger state the server sends its stamp (shared/state-stamp.ts). Taken inside
// the step that read the ledger, one at a time (readState, withWrite and the one
// projectState in the attachments route, all inside serialize), the numbers follow the
// ledger's own order: a state numbered later holds every change an earlier one does.
//
// Kept on globalThis: Next.js can load this module more than once (a copy per route), and
// all copies must share the one order.

import { randomUUID } from 'node:crypto';
import { STATE_STAMP_HEADER, formatStateStamp, type StateStamp } from '@/shared/state-stamp';

interface Stamps {
  instance: string;
  seq: number;
  /** The stamp of each state object it made. */
  of: WeakMap<object, StateStamp>;
}

const KEY = Symbol.for('finch.stateStamps');
const stamps: Stamps = ((globalThis as Record<symbol, unknown>)[KEY] ??= {
  instance: randomUUID().slice(0, 8),
  seq: 0,
  of: new WeakMap(),
} as Stamps) as Stamps;

/** Stamp a state just read from the ledger. */
export function stampState<T extends object>(state: T): T {
  stamps.seq += 1;
  stamps.of.set(state, { instance: stamps.instance, seq: stamps.seq });
  return state;
}

/** The stamp a state carries, if it is one this server made. */
export function stateStampOf(state: unknown): StateStamp | undefined {
  return state !== null && typeof state === 'object' ? stamps.of.get(state) : undefined;
}

/** The header a state's stamp travels in. */
export function stateStampHeaders(state: unknown): Record<string, string> {
  const stamp = stateStampOf(state);
  return stamp ? { [STATE_STAMP_HEADER]: formatStateStamp(stamp) } : {};
}
