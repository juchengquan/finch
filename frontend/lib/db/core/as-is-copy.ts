// Helpers for the as-is copies of a ledger this build refused
// (plans/2026-12-15-contract-and-versions-design.md §1.5, §2.3): the export
// of it, and the `.kept.` copy taken before an import replaces it.

import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { constants } from 'node:fs';
import { openDb, runOnce, allOnce } from './driver';
import { isReadOnlyFolder } from './version-probe';

/** True when `err`, from reading the ledger at `full` in place, is because
 *  its folder can't be written, so a WAL ledger can't make its -shm. Measured
 *  on better-sqlite3: SQLITE_READONLY_DIRECTORY (1544) when there is no
 *  -wal, SQLITE_CANTOPEN (14) when there is a -wal but no -shm; bun gives 14
 *  for both. 14 alone can mean anything, so it counts only when the folder
 *  really isn't writable. */
export async function cantReadInPlace(err: unknown, full: string): Promise<boolean> {
  if (isReadOnlyFolder(err)) return true;
  const e = (err ?? {}) as { code?: unknown; errno?: unknown };
  const cantOpen = (typeof e.code === 'string' && /^SQLITE_CANTOPEN(_|$)/.test(e.code)) || e.errno === 14;
  if (!cantOpen) return false;
  return fs.access(path.dirname(full), constants.W_OK).then(
    () => false,
    () => true,
  );
}

/**
 * VACUUM INTO `out` from a private copy of `full` and its -wal or -journal,
 * made in `tmpDir`; SQLite recovers the copy there, never the original. For a
 * ledger that can't be read in place: a WAL ledger in a folder nothing can
 * write to (cantReadInPlace).
 *
 * The files are copied with no lock, so the copy can be torn; one that fails
 * `PRAGMA quick_check` throws and writes nothing.
 */
export async function vacuumPrivateCopy(full: string, tmpDir: string, out: string): Promise<void> {
  const src = path.join(tmpDir, 'source.sqlite3');
  await fs.copyFile(full, src);
  for (const sfx of ['-wal', '-journal']) {
    if (existsSync(full + sfx)) await fs.copyFile(full + sfx, src + sfx);
  }
  const db = await openDb(src);
  try {
    let result: string;
    try {
      const rows = allOnce(db, 'PRAGMA quick_check');
      result = rows.map((r) => String(Object.values(r)[0])).join('; ');
    } catch (err) {
      result = (err as Error).message;
    }
    if (result !== 'ok') throw new Error(`The private copy of the ledger failed quick_check: ${result}`);
    runOnce(db, 'VACUUM INTO ?', out);
  } finally {
    db.close();
  }
}

/** Clear `db_metadata.checksum` in a private copy, when it has one, and
 *  leave everything in its main file. It vouched for one export, and any
 *  later edit makes it stale; the checksum doesn't cover `db_metadata`.
 *  Best-effort: a copy whose metadata can't be changed is kept as it is. */
export async function clearChecksum(file: string): Promise<void> {
  const db = await openDb(file);
  try {
    const cols = allOnce(db, 'PRAGMA table_info(db_metadata)');
    if (cols.some((c) => String(c.name) === 'checksum')) runOnce(db, 'UPDATE db_metadata SET checksum = NULL');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    /* kept as it is */
  } finally {
    db.close();
  }
  for (const sfx of ['-wal', '-shm', '-journal']) await fs.rm(file + sfx, { force: true });
}
