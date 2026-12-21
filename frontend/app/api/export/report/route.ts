import { withDb } from '@/lib/db/core/server';
import { transactionsReport } from '@/lib/db/domain/_app/report';
import { renderTransactionsReportPdf } from '@/lib/report/transactions-report';
import { errorMessage, ledgerUnavailableResponse } from '@/lib/api-error';

// Human-readable PDF report: one ledger's transactions over a date range,
// with the account and category summaries. Built from the live server DB.
//
// Query parameters (all optional):
//   ledger=<id>     one ledger; omitted = the default ledger
//   from=YYYY-MM-DD inclusive start of the range
//   to=YYYY-MM-DD   inclusive end of the range
//
// A hand-rolled PDF writer (lib/report/pdf.ts) keeps this dependency-free;
// the alternative was pulling in a PDF library only to draw text and rules.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: Request) {
  const url = new URL(req.url);
  const ledgerId = url.searchParams.get('ledger') ?? undefined;
  const from = url.searchParams.get('from') ?? undefined;
  const to = url.searchParams.get('to') ?? undefined;

  for (const [name, value] of [['from', from], ['to', to]] as const) {
    if (value !== undefined && !ISO_DATE.test(value)) {
      return errorMessage(`Invalid ${name} date (expected YYYY-MM-DD)`, 400);
    }
  }
  if (from && to && from > to) return errorMessage('The start date is after the end date', 400);

  try {
    const report = await withDb(({ exec }) => transactionsReport(exec, { ledgerId, from, to }));
    if (!report) return errorMessage('Ledger not found', 404);

    const pdf = renderTransactionsReportPdf(report);
    const suffix = [report.ledger.id, from ?? 'all', to ?? 'all'].join('-');
    return new Response(pdf as BodyInit, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="finch-report-${suffix}.pdf"`,
        'Cache-Control': 'private, max-age=0, must-revalidate',
      },
    });
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    console.error('GET /api/export/report failed', err);
    return errorMessage('Report export failed', 500);
  }
}
