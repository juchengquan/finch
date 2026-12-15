// The web swap's completion marker (plans/2026-12-15-contract-and-versions-design.md
// §2.2.1 item 4). A swap writes `finch.swap` before it touches anything live
// and deletes it last, so a crash part-way leaves a marker that says a swap
// was under way. `settleSwap` reads what is on disk and puts it right:
//
//   - `${full}.incoming` still there: the database rename never happened.
//     Roll back: the incoming copies go, and `attachments.old` is put back
//     only when there is no live `attachments`.
//   - `${full}.incoming` gone: the new database is live. Finish: the live
//     receipts move to `attachments.old` (unless they already did), and the
//     incoming receipts move in.
//
// Either way `attachments.old` is deleted, then the marker, each step fsynced.
// Every step can be repeated after a second crash. open() settles a marker
// before it probes the ledger, and a swap settles one before it starts.

import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

export const SWAP_MARKER = 'finch.swap';

export interface SwapPaths {
  marker: string;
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

/** Delete `attachments.old`, then the marker, fsyncing the folder after each. */
export async function finishSwapCleanup(dir: string, p: SwapPaths): Promise<void> {
  await fsyncPath(dir, true);
  await fs.rm(p.attachmentsOld, { recursive: true, force: true });
  await fsyncPath(dir, true);
  await fs.rm(p.marker, { force: true });
  await fsyncPath(dir, true);
}

/** Settle a swap a crash interrupted. `none` when there is no marker. Throws,
 *  leaving everything where it is, on the one state no swap leaves (live
 *  receipts, `attachments.old` and `attachments.incoming` all present after
 *  the database rename), rather than guess which receipts to drop. */
export async function settleSwap(dir: string, full: string): Promise<'none' | 'rolledBack' | 'finished'> {
  const p = swapPaths(dir, full);
  if (!existsSync(p.marker)) return 'none';

  if (existsSync(p.incoming)) {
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
      if (existsSync(p.attachmentsOld)) {
        throw new Error(
          `An interrupted import left ${p.attachments}, ${p.attachmentsOld} and ${p.attachmentsIncoming} ` +
            `all in place; finch can't tell which receipts belong to the ledger, so it has left them as they are.`,
        );
      }
      await fs.rename(p.attachments, p.attachmentsOld);
    }
    await fs.rename(p.attachmentsIncoming, p.attachments);
  }
  await finishSwapCleanup(dir, p);
  return 'finished';
}
