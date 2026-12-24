// Whether anything was saved in a ledger since a copy of it was made. The ledger counts it: every
// change of the owner's adds one to `change_count`, and an import, a restore or an old finch's
// visit gives it another `instance_id` (backend/db/core/timeline.ts). Scheduled items that
// finch books and exchange rates it fetches by itself aren't counted: an older version makes
// them again. lib/both-sides/service-changes.test.ts goes through every way to write.
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFor, openDb } from '@/backend/db/core/driver';
import { readTimeline } from '@/backend/db/core/timeline';
import type { Mac } from './mac';

export interface Mark { instance: string; count: number }

/** Of the ledger in `file`, which nobody has open. Null when it can't be told. Read from a copy
 *  in `scratch`: opening it, even only to read, can write beside it. */
export async function markOf(mac: Mac, file: string, scratch: string): Promise<Mark | null> {
  const dir = join(scratch, 'mark');
  mac.remove(dir);
  mac.folder(dir);
  try {
    for (const end of ['', '-wal']) if (existsSync(file + end)) mac.copy(file + end, join(dir, `ledger${end}`));
    const db = await openDb(join(dir, 'ledger'), { readonly: false, busyTimeoutMs: 0 });
    try {
      const t = await readTimeline(execFor(db));
      return t === null || t === 'unreadable' || !t.instanceId ? null : { instance: t.instanceId, count: t.changeCount };
    } finally {
      db.close();
    }
  } catch {
    return null;
  } finally {
    mac.remove(dir);
  }
}

/** Takes what is still in the `-wal` beside a ledger into its file, which nobody has open: from then
 *  on the file is all of it. */
export async function intoOneFile(file: string): Promise<void> {
  const db = await openDb(file, { readonly: false, busyTimeoutMs: 0 });
  try { db.exec('PRAGMA journal_mode = DELETE'); } finally { db.close(); }
  if (existsSync(`${file}-wal`)) throw new Error('the ledger is still open somewhere');
  rmSync(`${file}-shm`, { force: true }); // only an index of the -wal
}

/** How many changes `now` has that `then` hasn't; null when it can't be told. Only for one ledger
 *  at two moments, or a copy and the ledger it was made of. For two that were both saved to since
 *  they parted, a higher count doesn't mean that it has the other's changes. */
export function savedSince(then: Mark | null, now: Mark | null): number | null {
  if (!then || !now || then.instance !== now.instance || now.count < then.count) return null;
  return now.count - then.count;
}
