import { errorMessage } from '@/backend/api-error';
import { answer, bodyOf, type ApiAnswer } from '@/backend/api-route';
import { noteOutsideCopy } from '@/backend/db/core/outside-copy';
import { logFault } from '@/backend/log';

// POST /api/outside-copy {ok} — the job that copies the ledger to iCloud Drive says whether
//                               it worked. GET /api/backups tells it to the page.

export async function POST(req: Request): Promise<ApiAnswer<'POST /api/outside-copy'>> {
  const body = await bodyOf<'POST /api/outside-copy'>(req).catch(() => null);
  if (typeof body?.ok !== 'boolean') return errorMessage('Missing ok', 400);
  try {
    return answer<'POST /api/outside-copy'>(noteOutsideCopy(body.ok));
  } catch (err) {
    logFault('POST /api/outside-copy failed', err);
    return errorMessage('Could not note the copy', 500);
  }
}
