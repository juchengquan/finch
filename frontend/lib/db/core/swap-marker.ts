// The web swap's completion marker (plans/2026-12-15-contract-and-versions-design.md
// §2.2.1 item 4). A swap writes `finch.swap` before it touches anything live
// and deletes it last, so a crash part-way leaves a marker that says a swap
// was under way. `settleSwap` reads what is on disk and puts it right:
//
//   - `${full}.incoming` still there: the database rename never happened.
//     Roll back: the live ledger's `-wal` and `-journal`, set aside as
//     `-wal.swap` / `-journal.swap`, are put back first (a refused ledger was
//     never checkpointed, so its newest rows may be only in its `-wal`); then
//     the incoming copies go, and `attachments.old` is put back only when
//     there is no live `attachments`.
//   - `${full}.incoming` gone: the new database is live. Finish: the live
//     receipts move to `attachments.old` (unless they already did), and the
//     incoming receipts move in. The set-aside sidecars belong to the old
//     database and are deleted.
//
// Either way the set-aside sidecars, then `attachments.old`, then the marker
// are deleted, each step fsynced.
// Every step can be repeated after a second crash. open() settles a marker
// before it probes the ledger, and a swap settles one before it starts.

import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

export const SWAP_MARKER = 'finch.swap';

/** The live sidecars a swap sets aside rather than deletes. (`-shm` is only
 *  an index of the `-wal`, rebuilt on open, so it is deleted.) */
export const SET_ASIDE_SIDECARS = ['-wal', '-journal'] as const;
const ASIDE = '.swap';

export interface SwapPaths {
  marker: string;
  /** Where each live sidecar is set aside during a swap. */
  asideSidecars: string[];
  /** The staged database, copied beside the live one. */
  incoming: string;
  /** The live receipts folder. */
  attachments: string;
  attachmentsIncoming: string;
  attachmentsOld: string;
}

export function swapPaths(dir: string, full: string): SwapPaths {
  const attachments = path.join(dir, 'attachments');
  return {
    marker: path.join(dir, SWAP_MARKER),
    asideSidecars: SET_ASIDE_SIDECARS.map((sfx) => `${full}${sfx}${ASIDE}`),
    incoming: `${full}.incoming`,
    attachments,
    attachmentsIncoming: `${attachments}.incoming`,
    attachmentsOld: `${attachments}.old`,
  };
}

/** fsync a file, or a folder (best-effort: not every platform syncs one). */
export async function fsyncPath(p: string, isDir = false): Promise<void> {
  try {
    const fh = await fs.open(p, 'r');
    try {
      await fh.sync();
    } finally {
      await fh.close();
    }
  } catch (err) {
    if (!isDir) throw err;
  }
}

/** Write the marker and make it durable, file and folder. */
export async function writeSwapMarker(dir: string, p: SwapPaths): Promise<void> {
  await fs.writeFile(p.marker, JSON.stringify({ started: new Date().toISOString() }));
  await fsyncPath(p.marker);
  await fsyncPath(dir, true);
}

/** Set the live ledger's `-wal` and `-journal` aside (renamed, never deleted)
 *  and delete its `-shm`, so the database rename can't pair the new file
 *  with the old sidecars (design §2.2.2) and a rollback can put them back. */
export async function setAsideSidecars(dir: string, full: string): Promise<void> {
  for (const sfx of SET_ASIDE_SIDECARS) {
    if (existsSync(full + sfx)) await fs.rename(full + sfx, `${full}${sfx}${ASIDE}`);
  }
  await fs.rm(`${full}-shm`, { force: true });
  await fsyncPath(dir, true);
}

/** Put set-aside sidecars back beside the live ledger. */
async function restoreSidecars(dir: string, full: string): Promise<void> {
  for (const sfx of SET_ASIDE_SIDECARS) {
    const aside = `${full}${sfx}${ASIDE}`;
    if (existsSync(aside)) await fs.rename(aside, full + sfx);
  }
  await fsyncPath(dir, true);
}

/** Delete the set-aside sidecars, then `attachments.old`, then the marker,
 *  fsyncing the folder after each. */
export async function finishSwapCleanup(dir: string, p: SwapPaths): Promise<void> {
  for (const aside of p.asideSidecars) await fs.rm(aside, { force: true });
  await fsyncPath(dir, true);
  await fs.rm(p.attachmentsOld, { recursive: true, force: true });
  await fsyncPath(dir, true);
  await fs.rm(p.marker, { force: true });
  await fsyncPath(dir, true);
}

/** The one state no swap leaves: after the database rename, live receipts,
 *  `attachments.old` and `attachments.incoming` all present. Settling it would
 *  mean guessing which receipts to drop, so nothing is touched. */
export class AmbiguousSwapError extends Error {
  constructor(p: SwapPaths) {
    super(
      `An interrupted import left ${p.attachments}, ${p.attachmentsOld} and ${p.attachmentsIncoming} ` +
        `all in place; finch can't tell which receipts belong to the ledger, so it has left them as they are.`,
    );
    this.name = 'AmbiguousSwapError';
  }
}

/** Settle a swap a crash interrupted. `none` when there is no marker. Throws
 *  AmbiguousSwapError, leaving everything where it is, on the state no swap
 *  leaves. */
export async function settleSwap(dir: string, full: string): Promise<'none' | 'rolledBack' | 'finished'> {
  const p = swapPaths(dir, full);
  if (!existsSync(p.marker)) return 'none';

  if (existsSync(p.incoming)) {
    // The sidecars first: once `.incoming` is gone, a second crash would
    // settle as a finish, which deletes them.
    await restoreSidecars(dir, full);
    await fs.rm(p.incoming, { force: true });
    await fs.rm(p.attachmentsIncoming, { recursive: true, force: true });
    // Both present: the live folder is the pre-swap one, and `.old` goes below.
    if (existsSync(p.attachmentsOld) && !existsSync(p.attachments)) {
      await fs.rename(p.attachmentsOld, p.attachments);
    }
    await finishSwapCleanup(dir, p);
    return 'rolledBack';
  }

  if (existsSync(p.attachmentsIncoming)) {
    if (existsSync(p.attachments)) {
      if (existsSync(p.attachmentsOld)) throw new AmbiguousSwapError(p);
      await fs.rename(p.attachments, p.attachmentsOld);
    }
    await fs.rename(p.attachmentsIncoming, p.attachments);
  }
  await finishSwapCleanup(dir, p);
  return 'finished';
}

/** Clear the ambiguous state, once the as-is `.kept.` copy holds every
 *  receipt of all three folders: the import replacing the ledger then swaps
 *  as usual. The live database is the renamed one, so the set-aside
 *  sidecars, which belong to the one before it, go too. */
export async function discardAmbiguousSwap(dir: string, full: string): Promise<void> {
  const p = swapPaths(dir, full);
  await fs.rm(p.attachmentsIncoming, { recursive: true, force: true });
  await finishSwapCleanup(dir, p);
}
