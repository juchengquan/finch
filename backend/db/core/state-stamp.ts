// Gives each ledger state the server sends its stamp (shared/state-stamp.ts). Taken inside
// the step that read the ledger, one at a time (readState, withWrite and the one
// projectState in the attachments route, all inside serialize), the numbers follow the
// ledger's own order: a state numbered later holds every change an earlier one does.
//
// The saves a state includes (shared/saves.ts) go with it. They belong to the open ledger
// (`ServerDb.saves`): one opened again, as after an import or a restore, starts with none.
//
// Kept on globalThis: Next.js can load this module more than once (a copy per route), and
// all copies must share the one order.

import { randomUUID } from 'node:crypto';
import { SAVES_HEADER, formatSaves, parseSave, type Run } from '@/shared/saves';
import { STATE_STAMP_HEADER, formatStateStamp, type StateStamp } from '@/shared/state-stamp';

interface Stamps {
  instance: string;
  seq: number;
  /** The stamp of each state object it made. */
  of: WeakMap<object, StateStamp>;
  /** The saves it includes, as they are sent. */
  saves: WeakMap<object, string>;
}

const KEY = Symbol.for('finch.stateStamps');
const stamps: Stamps = ((globalThis as Record<symbol, unknown>)[KEY] ??= {
  instance: randomUUID().slice(0, 8),
  seq: 0,
  of: new WeakMap(),
  saves: new WeakMap(),
} as Stamps) as Stamps;

/** The saves done in the open ledger, by page, the page that saved last at the end. */
export type SavesDone = Map<string, Run[]>;

/** The bound. Numbers that follow each other are one run, so a page's own saves, however
 *  many, push nothing off; only a refused or lost one leaves a gap. A waiting page is
 *  forgotten once 50 others have saved after it. Full, the list is 6 KB with small numbers
 *  and 12 KB with ones around 10,000: under the 16 KB of headers Node takes. */
const PAGES = 50;
const RUNS = 20;

/** A save was committed. An id that is none is a save by a page that doesn't ask. */
export function saveDone(done: SavesDone, id: string | null | undefined): void {
  const save = parseSave(id);
  if (!save) return;
  const { page, n } = save;
  const runs = done.get(page) ?? [];
  const beside = runs.filter(([first, last]) => first - 1 <= n && n <= last + 1);
  const run: Run = [Math.min(n, ...beside.map(([first]) => first)), Math.max(n, ...beside.map(([, last]) => last))];
  done.delete(page);
  done.set(page, [...runs.filter((r) => !beside.includes(r)), run].sort(([a], [b]) => a - b).slice(-RUNS));
  if (done.size > PAGES) done.delete(done.keys().next().value!);
}

/** Stamp a state just read from the ledger, with the saves it includes. */
export function stampState<T extends object>(state: T, saves?: SavesDone): T {
  stamps.seq += 1;
  if (saves) stamps.saves.set(state, formatSaves(saves));
  stamps.of.set(state, { instance: stamps.instance, seq: stamps.seq });
  return state;
}

/** The stamp a state carries, if it is one this server made. */
export function stateStampOf(state: unknown): StateStamp | undefined {
  return state !== null && typeof state === 'object' ? stamps.of.get(state) : undefined;
}

/** The headers a state's stamp and its saves travel in. */
export function stateStampHeaders(state: unknown): Record<string, string> {
  const stamp = stateStampOf(state);
  if (!stamp) return {};
  const saves = stamps.saves.get(state as object);
  return { [STATE_STAMP_HEADER]: formatStateStamp(stamp), ...(saves && { [SAVES_HEADER]: saves }) };
}
