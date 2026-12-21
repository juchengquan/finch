import { NextResponse } from 'next/server';
import { restoreBackup } from '@/lib/db/core/server';
import { errorMessage, errorResponse } from '@/lib/api-error';
import { isKnownRefusal } from '@/lib/db/core/refusal';

// Swap the live DB with the contents of one of the on-disk backups listed by
// GET /api/backups. Runs through the same validation + autoBackup + swap as
// /api/import, so the prior live state is preserved as a fresh backup before
// the restore takes effect, and the same overwrite warning: a 409 unless the
// body carries confirmOverwrite: true (design §7.5).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as { name?: string; confirmOverwrite?: unknown };
    if (!body.name) {
      return errorMessage('Missing "name"', 400);
    }
    const result = await restoreBackup(body.name, { confirmOverwrite: body.confirmOverwrite === true });
    return NextResponse.json(result);
  } catch (err) {
    if (isKnownRefusal(err)) return errorResponse(err, 400);
    console.error('POST /api/restore-backup failed', err);
    return errorMessage('Restore failed', 500);
  }
}
