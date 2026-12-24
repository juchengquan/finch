// The one delete that can still be undone, and when that ends.
//
// The offer lives in this process, never in the ledger: a backup or the native app must
// not find anything of it. The browser only gets a token. There is one offer at a time,
// for the whole ledger file, and it says "the ledger before the delete" only while
// nothing else has changed, so any other write ends it. `withWrite` (core/server.ts)
// asks after every write, whichever way it came:
//   - a user's change (it moved `change_count`, core/timeline.ts), except the marks in
//     KEEPS_UNDO;
//   - any write that added or removed entries. That is how a run of the scheduled items
//     on opening finch ends it when it booked something, and only then, as in the native
//     app. Fetched exchange rates and a budget's new period don't.
// A newer delete replaces it, UNDO_HOLD_MS runs out, or the ledger is opened again: an
// import, a restore and a restart all come down to that, since the offer is held for one
// connection.
//
// Receipt files stay on disk while the offer is open. Their names are also in a small
// file beside the ledger, `<ledger file>.undo.json`, so that what a stopped server left
// behind goes when the ledger is next opened. No file goes that a receipt still names.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { I18nError } from '@/shared/i18n-error';
import type { Exec } from '../../core/repo';
import type { DeletedTransactions } from '../_app/undo-delete';
import { unlinkAttachmentFiles } from './attachment-cleanup';
import { logFault } from '@/backend/log';

export interface UndoOffer {
  token: string;
  /** The connection it was made on. */
  exec: Exec;
  deleted: DeletedTransactions;
  /** The receipt files, by `rel_path`. */
  files: string[];
}

// On globalThis, as in core/server.ts: each route may have its own copy of this module.
interface ProcessUndo {
  open: UndoOffer | null;
  /** The delete undone last. Asked for again, because the answer got lost, it is done. */
  undone: string | null;
}
const PROCESS_UNDO = Symbol.for('finch.undo.process');
const proc = ((globalThis as Record<symbol, unknown>)[PROCESS_UNDO] ??= { open: null, undone: null } satisfies ProcessUndo) as ProcessUndo;

const openOn = (exec: Exec): UndoOffer | null => (proc.open?.exec === exec ? proc.open : null);

// --- What an action says about the write it is part of ----------------------

interface Said {
  offer?: UndoOffer;
  keep?: boolean;
  undone?: string;
}
const said = new WeakMap<Exec, Said>();
const say = (exec: Exec, what: Said) => said.set(exec, { ...said.get(exec), ...what });

/** This write deleted transactions that can be put back. Gives the token, which counts
 *  once the write is committed. */
export function offerUndo(exec: Exec, deleted: DeletedTransactions): string {
  const token = randomUUID();
  say(exec, { offer: { token, exec, deleted, files: deleted.attachments.map((a) => String(a.rel_path)) } });
  return token;
}

/** This write leaves the offer open (KEEPS_UNDO). */
export function keepUndoOffer(exec: Exec): void {
  say(exec, { keep: true });
}

/** What to put back for `token`; null when that has been done already. Refuses any but
 *  the open offer. */
export function takeUndo(exec: Exec, token: unknown): DeletedTransactions | null {
  if (typeof token === 'string' && token === proc.undone) return null;
  const open = openOn(exec);
  if (!open || open.token !== token) throw staleUndo();
  say(exec, { undone: open.token });
  return open.deleted;
}

/** The native engine's refusal, under its code. */
export const staleUndo = () => new I18nError(
  'error.undo.stale',
  {},
  "This can't be undone any more: something else changed since, or too much time has passed.",
);

// --- withWrite's side -------------------------------------------------------

interface Mark {
  changes: number;
  entries: number;
}

/** Before a write: what tells afterwards whether it ends the open offer. */
export async function undoMark(exec: Exec): Promise<Mark | null> {
  return openOn(exec) ? mark(exec) : null;
}

async function mark(exec: Exec): Promise<Mark> {
  const [r] = await exec('SELECT (SELECT change_count FROM db_metadata WHERE id = 1) AS changes, (SELECT COUNT(*) FROM entries) AS entries');
  // Unreadable is NaN, which equals nothing: the offer ends.
  return { changes: Number(r?.changes ?? NaN), entries: Number(r?.entries ?? NaN) };
}

export interface UndoPlan {
  open: UndoOffer | null;
  next: UndoOffer | null;
  undone?: string;
}

/** Just before COMMIT: the offer that will be open after it. The files of a new one are
 *  written down first, so a crash right after the commit doesn't leave them for good. */
export async function planUndo(exec: Exec, ledgerFile: string, before: Mark | null): Promise<UndoPlan> {
  const { offer, keep, undone } = said.get(exec) ?? {};
  const open = openOn(exec);
  let next = offer ?? null;
  if (!next && open && before) {
    const now = await mark(exec);
    if (now.entries === before.entries && (keep || now.changes === before.changes)) next = open;
  }
  if (next !== open) noteFiles(ledgerFile, [...(open?.files ?? []), ...(next?.files ?? [])]);
  return { open, next, undone };
}

/** After COMMIT. Gives a new offer back, for its time to be set. Never throws: the write
 *  is done. */
export async function commitUndo(exec: Exec, ledgerFile: string, { open, next, undone }: UndoPlan): Promise<UndoOffer | null> {
  said.delete(exec);
  if (undone) proc.undone = undone;
  if (next === open) return null;
  proc.open = next;
  const left = await dropFiles(exec, open?.files ?? []);
  noteFiles(ledgerFile, [...left, ...(next?.files ?? [])]);
  return next;
}

/** After ROLLBACK: nothing was deleted, and what was offered before still is. */
export function discardUndo(exec: Exec): void {
  said.delete(exec);
}

/** Its time is up. `exec` is the open connection, or null. */
export async function expireUndo(offer: UndoOffer, ledgerFile: string, exec: Exec | null): Promise<void> {
  if (proc.open !== offer) return;
  proc.open = null;
  // On another connection, opening it has dealt with the files.
  if (exec === offer.exec) noteFiles(ledgerFile, await dropFiles(exec, offer.files));
}

/** The ledger was opened: no offer made before that counts, and what it held on to goes. */
export async function sweepUndo(exec: Exec, ledgerFile: string): Promise<void> {
  proc.open = null;
  proc.undone = null;
  const files = notedFiles(ledgerFile);
  if (files.length > 0) noteFiles(ledgerFile, await dropFiles(exec, files));
}

// --- Receipt files ----------------------------------------------------------

/** Remove the files no receipt names, and give back those to try again later: all of
 *  them when the ledger couldn't be asked. */
async function dropFiles(exec: Exec, files: string[]): Promise<string[]> {
  if (files.length === 0) return [];
  try {
    const rows = await exec('SELECT rel_path FROM entry_attachments WHERE rel_path IN (SELECT value FROM json_each(?))', [JSON.stringify(files)]);
    const named = new Set(rows.map((r) => String(r.rel_path)));
    await unlinkAttachmentFiles(files.filter((f) => !named.has(f)));
    return [];
  } catch (err) {
    logFault('Could not remove the receipts of deleted transactions', err);
    return files;
  }
}

const notePath = (ledgerFile: string) => `${ledgerFile}.undo.json`;

function noteFiles(ledgerFile: string, files: string[]): void {
  const note = notePath(ledgerFile);
  try {
    if (files.length === 0) return fs.rmSync(note, { force: true });
    // Under another name first, so a crash can't leave half a file.
    fs.writeFileSync(`${note}.tmp`, JSON.stringify({ files }));
    fs.renameSync(`${note}.tmp`, note);
  } catch (err) {
    // At worst a file nobody needs stays on disk.
    logFault('Could not note the receipts of deleted transactions', err);
  }
}

function notedFiles(ledgerFile: string): string[] {
  try {
    const { files } = JSON.parse(fs.readFileSync(notePath(ledgerFile), 'utf8')) as { files?: unknown };
    return Array.isArray(files) ? files.filter((f): f is string => typeof f === 'string') : [];
  } catch {
    return []; // none, or damaged
  }
}
