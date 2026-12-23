import { restoreBackup } from '@/lib/db/core/server';
import { errorMessage, errorResponse } from '@/lib/api-error';
import { answer, bodyOf, type ApiAnswer } from '@/lib/api-route';
import { isKnownRefusal, InputRefusal } from '@/lib/db/core/refusal';

// Swap the live DB with the contents of one of the on-disk backups listed by
// GET /api/backups. Runs through the same validation + autoBackup + swap as
// /api/import, so the prior live state is preserved as a fresh backup before
// the restore takes effect, and the same overwrite warning: a 409 unless the
// body carries confirmOverwrite: true (design §7.5).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<ApiAnswer<'POST /api/restore-backup'>> {
  try {
    let body: { name?: unknown; confirmOverwrite?: unknown };
    try {
      const parsed = await bodyOf<'POST /api/restore-backup'>(req);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('not an object');
      }
      body = parsed;
    } catch {
      // A malformed JSON body is bad input, not a server fault.
      throw new InputRefusal('Invalid JSON body');
    }
    if (!body.name) {
      return errorMessage('Missing "name"', 400);
    }
    const result = await restoreBackup(body.name as string, { confirmOverwrite: body.confirmOverwrite === true });
    return answer<'POST /api/restore-backup'>(result);
  } catch (err) {
    if (isKnownRefusal(err)) return errorResponse(err, 400);
    console.error('POST /api/restore-backup failed', err);
    return errorMessage('Restore failed', 500);
  }
}
