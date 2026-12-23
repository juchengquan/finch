import { upgradeAnyway } from '@/lib/db/core/server';
import { errorMessage, errorResponse } from '@/lib/api-error';
import { answer, type ApiAnswer } from '@/lib/api-route';
import { isKnownRefusal } from '@/lib/db/core/refusal';

// "Upgrade anyway" on a ledger finch is holding because an older version of
// finch changed it and the check found new problems with an upgrade waiting
// (plans/2026-12-15-contract-and-versions-design.md §2.6.2 step 5). finch keeps
// a copy of the ledger as it is first (`finch-<stamp>.kept.finch.bak`), then
// upgrades it. Refused (400) when the ledger isn't held for that reason.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(): Promise<ApiAnswer<'POST /api/upgrade-anyway'>> {
  try {
    return answer<'POST /api/upgrade-anyway'>(await upgradeAnyway());
  } catch (err) {
    if (isKnownRefusal(err)) return errorResponse(err, 400);
    console.error('POST /api/upgrade-anyway failed', err);
    return errorMessage('Upgrade failed', 500);
  }
}
