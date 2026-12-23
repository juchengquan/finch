import { withDb } from '@/lib/db/core/server';
import { transactionsReport } from '@/lib/db/domain/_app/report';
import { renderTransactionsReportPdf } from '@/lib/report/transactions-report';
import { normalizeReportLocale } from '@/lib/report/labels';
import { errorMessage, ledgerUnavailableResponse } from '@/lib/api-error';
import { fileAnswer, queryOf, type ApiAnswer } from '@/lib/api-route';

// Human-readable PDF report: one ledger's transactions over a date range,
// with the account and category summaries. Built from the live server DB.
//
// Query parameters (all optional):
//   ledger=<id>     one ledger; omitted (or empty) = the default ledger
//   from=YYYY-MM-DD inclusive start of the range
//   to=YYYY-MM-DD   inclusive end of the range
//   locale=<tag>    the UI locale for the report's labels (zh-CN, or en)
//
// An empty parameter is treated as absent (`?ledger=` is not an id), while an
// unknown ledger id is a 404. An unknown locale falls back to English.
//
// A hand-rolled PDF writer (lib/report/pdf.ts) keeps this dependency-free;
// the alternative was pulling in a PDF library only to draw text and rules.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Shape AND a real calendar day: 2025-13-01 and 2025-02-30 are refused. */
function isCalendarDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export async function GET(req: Request): Promise<ApiAnswer<'GET /api/export/report'>> {
  const query = queryOf<'GET /api/export/report'>(req);
  const ledgerId = query.get('ledger') || undefined;
  const from = query.get('from') || undefined;
  const to = query.get('to') || undefined;
  const locale = normalizeReportLocale(query.get('locale'));

  for (const [name, value] of [['from', from], ['to', to]] as const) {
    if (value !== undefined && !isCalendarDate(value)) {
      return errorMessage(`Invalid ${name} date (expected YYYY-MM-DD)`, 400);
    }
  }
  if (from && to && from > to) return errorMessage('The start date is after the end date', 400);

  try {
    const report = await withDb(({ exec }) => transactionsReport(exec, { ledgerId, from, to }));
    if (!report) return errorMessage('Ledger not found', 404);

    const pdf = renderTransactionsReportPdf(report, locale);
    const suffix = [report.ledger.id, from ?? 'all', to ?? 'all'].join('-');
    return fileAnswer<'GET /api/export/report'>(pdf as BodyInit, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="finch-report-${suffix}.pdf"`,
      'Cache-Control': 'private, max-age=0, must-revalidate',
    });
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    console.error('GET /api/export/report failed', err);
    return errorMessage('Report export failed', 500);
  }
}
