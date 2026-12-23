import { autoBackup, backupFailedAt, listBackups } from '@/lib/db/core/server';
import { errorMessage, ledgerUnavailableResponse } from '@/lib/api-error';
import { answer, bodyOf, type ApiAnswer } from '@/lib/api-route';

// GET  /api/backups  — list existing on-disk backups (path + name + size +
//                      createdAt), newest first, and when the last try failed,
//                      null if it didn't.
// POST /api/backups  — trigger autoBackup() (respects throttle); returns the
//                      path it wrote / reused. A ledger finch refused is
//                      never backed up: 409 (its copy is kept as-is when an
//                      import or restore replaces it).

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<ApiAnswer<'GET /api/backups'>> {
  try {
    const backups = await listBackups();
    return answer<'GET /api/backups'>({ backups, failedAt: backupFailedAt() });
  } catch (err) {
    console.error('GET /api/backups failed', err);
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
    console.error('POST /api/backups failed', err);
    return errorMessage('Backup failed', 500);
  }
}
