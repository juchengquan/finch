import { withDb } from '@/lib/db/core/server';
import { transactionsCsv } from '@/lib/db/domain/_app/export';
import { ledgerUnavailableResponse } from '@/lib/api-error';

// Human-readable transactions export (CSV), built from the live server DB.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Optional `?ledger=<id>&month=YYYY-MM` scopes the export (used by the Insights
// Breakdown view); omitting both yields the full all-ledgers dump (Settings).
export async function GET(req: Request) {
  const url = new URL(req.url);
  const ledgerId = url.searchParams.get('ledger') ?? undefined;
  const month = url.searchParams.get('month') ?? undefined;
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
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}
