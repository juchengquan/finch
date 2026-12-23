import { answer, type ApiAnswer } from '@/lib/api-route';
import { takeLedgerNotice } from '@/lib/db/core/server';

// The notice to show once after finch recovered a ledger an older version of
// finch had opened (plans/2026-12-15-contract-and-versions-design.md §2.6.2
// step 7, open question 12 a and b): `{ notice: { problems } }`, or
// `{ notice: null }`. Taking it clears it, so it is a POST, not a GET.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(): Promise<ApiAnswer<'POST /api/ledger-notice'>> {
  return answer<'POST /api/ledger-notice'>({ notice: await takeLedgerNotice() });
}
