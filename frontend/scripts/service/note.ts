// What the installer remembers between two runs (note.json beside the versions), and the lock
// that keeps a second run out.
import { linkSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Mark } from './changes';
import { textOf, type Mac } from './mac';
import type { Half, Places } from './places';

/** What was running before it became two programs: all it takes to go back to that. */
export interface Single {
  /** The agent's file, word for word. */
  text: string;
  tree: string;
  data: string;
  port: number;
}

/** Written before the first thing that changes what runs, and taken out after the last. Still
 *  there at the start of a run, the one before was cut off. */
export type Unfinished =
  | { what: 'update'; halves: Half[]; from: Partial<Record<Half, string>>; to: string; copy: string | null; totals: string | null }
  /** `made`: what the ledger counted when it was copied to `data`. Null until then, or when it can't be told. */
  | { what: 'switch'; data: string; made: Mark | null }
  | { what: 'back'; data: string };

export interface Note {
  /** The version each half ran before the current one. */
  previous: Partial<Record<Half, string>>;
  unfinished: Unfinished | null;
  /** The ledger's folder and the FINCH_* settings, to write an agent's file again; also after an
   *  uninstall, for the next install. */
  data: string | null;
  settings: Record<string, string>;
  /** Copies that an update which went back told the owner to look at, as the ledger wasn't seen to
   *  be the same as before. No later update deletes them. */
  needed: string[];
  single: Single | null;
  /** A finch from before the split that was uninstalled. No install goes on with its ledger by
   *  itself: only `--switch` makes two programs of it. */
  before: { data: string; tree: string } | null;
  /** The copy of the ledger that an install made, until one has ended well. */
  kept: string | null;
}

/** The command that brings what was cut off to its end. */
export const goOn = (u: Unfinished): string => ({ update: 'bun run service:update', switch: 'bun run service:install --switch (or --back, to undo it)', back: 'bun run service:install --back' })[u.what];

/** An end that isn't the one asked for, after something was changed, whose message says all there
 *  is to say. Any other error then gets what runs and how to go on (after-error.ts). */
export class Told extends Error {}

const EMPTY: Note = { previous: {}, unfinished: null, data: null, settings: {}, needed: [], single: null, before: null, kept: null };
const noteFile = (p: Places) => join(p.code, 'note.json');

export function readNote(p: Places): Note {
  const text = textOf(noteFile(p));
  if (text === null) return structuredClone(EMPTY);
  try {
    return { ...structuredClone(EMPTY), ...(JSON.parse(text) as Partial<Note>) };
  } catch {
    // It is written whole or not at all, so this isn't finch's doing.
    throw new Error(`${noteFile(p)} can't be read. Look at it before going on: it says what was running before`);
  }
}

export function writeNote(mac: Mac, p: Places, patch: Partial<Note>): Note {
  const note = { ...readNote(p), ...patch };
  mac.write(noteFile(p), `${JSON.stringify(note, null, 2)}\n`);
  return note;
}

interface Holder { pid: number; born: string; since: string }

/** One run at a time. Gives what lets go of it. A lock says who has it and when that process
 *  began, so a dead one isn't taken for another process that got its number since. */
export function lock(mac: Mac, p: Places): () => void {
  mac.folder(p.code);
  const file = join(p.code, 'lock');
  const mine: Holder = { pid: process.pid, born: mac.born(process.pid) ?? '', since: new Date(mac.now()).toTimeString().slice(0, 5) };
  const own = `${file}.${process.pid}`;
  // Written first and then given its name, so that a lock is never seen half written.
  writeFileSync(own, JSON.stringify(mine), { mode: 0o600 });
  try {
    for (let i = 0; i < 3; i++) {
      try {
        linkSync(own, file);
        return () => { if (textOf(file) === JSON.stringify(mine)) rmSync(file, { force: true }); };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
      const text = textOf(file);
      if (text === null) continue; // let go of just now
      let by: Holder | null = null;
      try { by = JSON.parse(text) as Holder; } catch { /* nobody's */ }
      if (by && by.born && mac.born(by.pid) === by.born) throw new Error(`another run is at it since ${by.since} (process ${by.pid}). Nothing was changed`);
      if (textOf(file) === text) rmSync(file, { force: true });
    }
    throw new Error('another run is at it. Nothing was changed');
  } finally {
    rmSync(own, { force: true });
  }
}
