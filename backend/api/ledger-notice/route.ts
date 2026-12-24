import { errorMessage, ledgerUnavailableResponse } from '@/backend/api-error';
import { answer, type ApiAnswer } from '@/backend/api-route';
import { takeLedgerNotice } from '@/backend/db/core/server';
import { logFault } from '@/backend/log';

// The notice to show once after finch recovered a ledger an older version of
// finch had opened (plans/2026-12-15-contract-and-versions-design.md §2.6.2
// step 7, open question 12 a and b): `{ notice: { problems } }`, or
// `{ notice: null }`. Taking it clears it, so it is a POST, not a GET.
export async function POST(): Promise<ApiAnswer<'POST /api/ledger-notice'>> {
  try {
    return answer<'POST /api/ledger-notice'>({ notice: await takeLedgerNotice() });
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    logFault('POST /api/ledger-notice failed', err);
    return errorMessage('Could not read the notice', 500);
  }
}
