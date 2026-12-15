import { NextResponse } from 'next/server';
import { readState } from '@/lib/db/core/server';
import { errorMessage, ledgerUnavailableResponse } from '@/lib/api-error';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Full app state, projected from the server database. A ledger this build
// can't read correctly is refused (409) and stays unopened; StoreHydration
// shows the refusal's message.
export async function GET() {
  try {
    const state = await readState();
    return NextResponse.json(state);
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    console.error('GET /api/state failed', err);
    return errorMessage('Could not read state', 500);
  }
}
