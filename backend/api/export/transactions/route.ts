import { withDb } from '@/lib/db/core/server';
import { transactionsCsv } from '@/lib/db/domain/_app/export';
import { errorMessage, ledgerUnavailableResponse } from '@/lib/api-error';
import { fileAnswer, queryOf, type ApiAnswer } from '@/lib/api-route';
import { contentDisposition } from '@/lib/attachments/mime';

// Human-readable transactions export (CSV), built from the live server DB.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Optional `?ledger=<id>&month=YYYY-MM` scopes the export (used by the Insights
// Breakdown view); omitting both yields the full all-ledgers dump (Settings).
const MONTH = /^\d{4}-\d{2}$/;

export async function GET(req: Request): Promise<ApiAnswer<'GET /api/export/transactions'>> {
  const query = queryOf<'GET /api/export/transactions'>(req);
  const ledgerId = query.get('ledger') ?? undefined;
  const month = query.get('month') ?? undefined;
  if (month !== undefined && !MONTH.test(month)) {
    return errorMessage('Invalid month (expected YYYY-MM)', 400);
  }
  let csv: string;
  try {
    csv = await withDb(({ exec }) => transactionsCsv(exec, { ledgerId, month }));
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    throw err;
  }
  const suffix = [ledgerId, month].filter(Boolean).join('-');
  const filename = suffix ? `finch-transactions-${suffix}.csv` : 'finch-transactions.csv';
  return fileAnswer<'GET /api/export/transactions'>(csv, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': contentDisposition(filename, 'finch-transactions.csv', 'attachment'),
  });
}
