// What a job outside finch says of its daily copy to iCloud Drive (POST /api/outside-copy),
// in a small file beside the ledger, `<ledger file>.outside-copy.json`. finch doesn't look
// in that folder itself: macOS can refuse it to a program in the background. Not in the
// ledger: it is about this server, and a copy can't say that it was made.
//
// Read and written in one go (sync), so two reports can't lose each other's change.

import fs from 'node:fs';
import path from 'node:path';
import { dbDir } from './paths';
import type { OutsideCopy } from '@/shared/types/backups';

const notePath = () => path.join(dbDir(), `${process.env.FINCH_DB_FILE || 'finch.sqlite3'}.outside-copy.json`);
const moment = (v: unknown): string | null => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null);

/** Null when nothing was ever reported, or the file can't be read: most installs have no
 *  such job. */
export function readOutsideCopy(): OutsideCopy | null {
  try {
    const v = JSON.parse(fs.readFileSync(notePath(), 'utf8')) as Record<string, unknown>;
    const copy = { lastGoodAt: moment(v.lastGoodAt), failedAt: moment(v.failedAt) };
    return copy.lastGoodAt || copy.failedAt ? copy : null;
  } catch {
    return null;
  }
}

/** Throws when it can't be written: the job is told. */
export function noteOutsideCopy(ok: boolean): OutsideCopy {
  const at = new Date().toISOString();
  const next = ok ? { lastGoodAt: at, failedAt: null } : { lastGoodAt: readOutsideCopy()?.lastGoodAt ?? null, failedAt: at };
  const file = notePath();
  // Under another name first, so a crash can't leave half a file.
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(next)}\n`);
  fs.renameSync(`${file}.tmp`, file);
  return next;
}
