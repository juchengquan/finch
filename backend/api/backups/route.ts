import { autoBackup, backupFailedAt, listBackups } from '@/backend/db/core/server';
import { readOutsideCopy } from '@/backend/db/core/outside-copy';
import { errorMessage, ledgerUnavailableResponse } from '@/backend/api-error';
import { answer, bodyOf, type ApiAnswer } from '@/backend/api-route';
import { logFault } from '@/backend/log';

// GET  /api/backups  — list existing on-disk backups (path + name + size +
//                      createdAt), newest first, and when the last try failed,
//                      null if it didn't. And the daily copy to iCloud Drive, if a
//                      job reports one (POST /api/outside-copy).
// POST /api/backups  — trigger autoBackup() (respects throttle); returns the
//                      path it wrote / reused. A ledger finch refused is
//                      never backed up: 409 (its copy is kept as-is when an
//                      import or restore replaces it).

export async function GET(): Promise<ApiAnswer<'GET /api/backups'>> {
  try {
    const backups = await listBackups();
    return answer<'GET /api/backups'>({ backups, failedAt: backupFailedAt(), outsideCopy: readOutsideCopy() });
  } catch (err) {
    logFault('GET /api/backups failed', err);
    return errorMessage('Could not list backups', 500);
  }
}

export async function POST(req: Request): Promise<ApiAnswer<'POST /api/backups'>> {
  try {
    // No body: a throttled call.
    const force = !!(await bodyOf<'POST /api/backups'>(req).catch(() => null))?.force;
    // User-pressed "Backup now" forces a snapshot regardless of throttle or
    // "off" setting; a routine call respects both.
    const result = await autoBackup(force ? { force: true } : undefined);
    return answer<'POST /api/backups'>(result);
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    logFault('POST /api/backups failed', err);
    return errorMessage('Backup failed', 500);
  }
}
