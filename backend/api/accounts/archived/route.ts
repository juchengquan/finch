import { withDb } from '@/lib/db/core/server';
import { listArchivedAccounts } from '@/lib/db/domain/accounts/queries';
import { errorMessage, ledgerUnavailableResponse } from '@/lib/api-error';
import { answer, queryOf, type ApiAnswer } from '@/lib/api-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<ApiAnswer<'GET /api/accounts/archived'>> {
  try {
    const ledgerId = queryOf<'GET /api/accounts/archived'>(req).get('ledgerId') ?? undefined;
    const rows = await withDb(({ exec }) => listArchivedAccounts(exec, ledgerId));
    return answer<'GET /api/accounts/archived'>(rows);
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    console.error('GET /api/accounts/archived failed', err);
    return errorMessage('Could not list archived accounts', 500);
  }
}
