import { NextResponse } from 'next/server';
import { errorMessage, ledgerUnavailableResponse } from '@/lib/api-error';
import { rateStatus, refreshRates } from '@/lib/rates/refresh';
import { writeRateSettings } from '@/lib/rates/settings-file';
import type { RefreshAnswer } from '@/lib/rates/types';

// Automatic exchange rates (lib/rates/). The server asks the services, never the browser.
//
// GET  /api/rates            — the switch, and when rates were last fetched. Asks nobody.
// POST /api/rates            — finch was opened: fetch if the switch is on and it is time.
// POST /api/rates {force}    — "Refresh now": fetch whatever they say.
// PUT  /api/rates {auto}     — turn the switch on or off.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(rateStatus());
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { force?: unknown } | null;
  try {
    const { result, state } = await refreshRates({ auto: body?.force !== true });
    return NextResponse.json({ result, status: rateStatus(), state } satisfies RefreshAnswer);
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    console.error('POST /api/rates failed', err);
    return errorMessage('Could not update the exchange rates', 500);
  }
}

export async function PUT(req: Request) {
  const body = (await req.json().catch(() => null)) as { auto?: unknown } | null;
  if (typeof body?.auto !== 'boolean') return errorMessage('Missing auto', 400);
  try {
    writeRateSettings({ auto: body.auto });
    return NextResponse.json(rateStatus());
  } catch (err) {
    console.error('PUT /api/rates failed', err);
    return errorMessage('Could not save the setting', 500);
  }
}
