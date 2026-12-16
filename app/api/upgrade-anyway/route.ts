import { NextResponse } from 'next/server';
import { upgradeAnyway } from '@/lib/db/core/server';
import { errorResponse } from '@/lib/api-error';

// "Upgrade anyway" on a ledger finch is holding because an older version of
// finch changed it and the check found new problems with an upgrade waiting
// (plans/2026-12-15-contract-and-versions-design.md §2.6.2 step 5). finch keeps
// a copy of the ledger as it is first (`finch-<stamp>.kept.finch.bak`), then
// upgrades it. Refused (400) when the ledger isn't held for that reason.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST() {
  try {
    return NextResponse.json(await upgradeAnyway());
  } catch (err) {
    console.error('POST /api/upgrade-anyway failed', err);
    return errorResponse(err instanceof Error ? err : new Error('Upgrade failed'), 400);
  }
}
