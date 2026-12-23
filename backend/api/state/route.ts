import { readState } from '@/lib/db/core/server';
import { errorMessage, ledgerUnavailableResponse } from '@/lib/api-error';
import { answer, type ApiAnswer } from '@/lib/api-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Full app state, projected from the server database. A ledger this build
// can't read correctly is refused (409) and stays unopened; StoreHydration
// shows the refusal's message.
export async function GET(): Promise<ApiAnswer<'GET /api/state'>> {
  try {
    const state = await readState();
    return answer<'GET /api/state'>(state);
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    console.error('GET /api/state failed', err);
    return errorMessage('Could not read state', 500);
  }
}
