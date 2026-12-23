import { NextResponse } from 'next/server';
import { autoBackup, backupFailedAt, listBackups } from '@/lib/db/core/server';
import { errorMessage, ledgerUnavailableResponse } from '@/lib/api-error';

// GET  /api/backups  — list existing on-disk backups (path + name + size +
//                      createdAt), newest first, and when the last try failed,
//                      null if it didn't.
// POST /api/backups  — trigger autoBackup() (respects throttle); returns the
//                      path it wrote / reused. A ledger finch refused is
//                      never backed up: 409 (its copy is kept as-is when an
//                      import or restore replaces it).

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const backups = await listBackups();
    return NextResponse.json({ backups, failedAt: backupFailedAt() });
  } catch (err) {
    console.error('GET /api/backups failed', err);
    return errorMessage('Could not list backups', 500);
  }
}

export async function POST(req: Request) {
  try {
    let force = false;
    try {
      const body = (await req.json().catch(() => ({}))) as { force?: boolean };
      force = !!body.force;
    } catch {
      // empty body — treat as throttled call
    }
    // User-pressed "Backup now" forces a snapshot regardless of throttle or
    // "off" setting; a routine call respects both.
    const result = await autoBackup(force ? { force: true } : undefined);
    return NextResponse.json(result);
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    console.error('POST /api/backups failed', err);
    return errorMessage('Backup failed', 500);
  }
}
