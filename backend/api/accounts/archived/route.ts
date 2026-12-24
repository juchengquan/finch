import { withDb } from '@/backend/db/core/server';
import { listArchivedAccounts } from '@/backend/db/domain/accounts/queries';
import { errorMessage, ledgerUnavailableResponse } from '@/backend/api-error';
import { answer, queryOf, type ApiAnswer } from '@/backend/api-route';
import { logFault } from '@/backend/log';

export async function GET(req: Request): Promise<ApiAnswer<'GET /api/accounts/archived'>> {
  try {
    const ledgerId = queryOf<'GET /api/accounts/archived'>(req).get('ledgerId') ?? undefined;
    const rows = await withDb(({ exec }) => listArchivedAccounts(exec, ledgerId));
    return answer<'GET /api/accounts/archived'>(rows);
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    logFault('GET /api/accounts/archived failed', err);
    return errorMessage('Could not list archived accounts', 500);
  }
}
