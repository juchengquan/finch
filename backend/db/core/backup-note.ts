// What the newest backup holds, and whether the last try failed, in a small file beside
// the ledger, `<ledger file>.backup.json`. Not in the ledger: it is about this server's
// folder, and a backup of the ledger can't say that it was made.

import fs from 'node:fs';
import type { Exec } from './repo';
import { readTimeline } from './timeline';
import { logFault } from '@/backend/log';

export interface BackupNote {
  /** `ledgerMark` of what was backed up last; null before the first. */
  mark: string | null;
  /** When the last try failed, ISO; null once one has worked again. */
  failedAt: string | null;
}

const notePath = (ledgerFile: string) => `${ledgerFile}.backup.json`;
const NONE: BackupNote = { mark: null, failedAt: null };

export function readBackupNote(ledgerFile: string): BackupNote {
  try {
    const v = JSON.parse(fs.readFileSync(notePath(ledgerFile), 'utf8')) as Record<string, unknown>;
    return {
      mark: typeof v.mark === 'string' ? v.mark : null,
      failedAt: typeof v.failedAt === 'string' && !Number.isNaN(Date.parse(v.failedAt)) ? v.failedAt : null,
    };
  } catch {
    return NONE; // none yet, or damaged: at worst one backup more
  }
}

/** Never throws: the disk may be what failed. */
export function writeBackupNote(ledgerFile: string, patch: Partial<BackupNote>): void {
  const note = notePath(ledgerFile);
  try {
    // Under another name first, so a crash can't leave half a file.
    fs.writeFileSync(`${note}.tmp`, JSON.stringify({ ...readBackupNote(ledgerFile), ...patch }));
    fs.renameSync(`${note}.tmp`, note);
  } catch (err) {
    logFault('Could not note the last backup', err);
  }
}

/** Changes whenever the user changes something or a scheduled item is booked, and stays
 *  the same when finch is only opened. */
export async function ledgerMark(exec: Exec): Promise<string> {
  const t = await readTimeline(exec);
  const [r] = await exec('SELECT COUNT(*) AS n FROM entries');
  return t === null || t === 'unreadable' ? `unknown-${Date.now()}` : `${t.instanceId}/${t.changeCount}/${Number(r?.n ?? 0)}`;
}
