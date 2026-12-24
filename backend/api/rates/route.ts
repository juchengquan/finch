import { errorMessage, ledgerUnavailableResponse } from '@/backend/api-error';
import { answer, bodyOf, type ApiAnswer } from '@/backend/api-route';
import { rateStatus, refreshRates } from '@/backend/rates/refresh';
import { writeRateSettings } from '@/backend/rates/settings-file';
import { STATE_STAMP_HEADER } from '@/shared/state-stamp';
import { logFault } from '@/backend/log';

// Automatic exchange rates (backend/rates/). The server asks the services, never the browser.
//
// GET  /api/rates            — the switch, when rates were last fetched, and what is held back. Asks nobody.
// POST /api/rates            — finch was opened: fetch if the switch is on and it is time.
// POST /api/rates {force}    — "Refresh now": fetch whatever they say.
// PUT  /api/rates {auto}     — turn the switch on or off.

export async function GET(): Promise<ApiAnswer<'GET /api/rates'>> {
  return answer<'GET /api/rates'>(await rateStatus());
}

export async function POST(req: Request): Promise<ApiAnswer<'POST /api/rates'>> {
  const body = await bodyOf<'POST /api/rates'>(req).catch(() => null);
  try {
    const { result, rates, stamp } = await refreshRates({ auto: body?.force !== true });
    return answer<'POST /api/rates'>({ result, status: await rateStatus(), rates }, stamp ? { [STATE_STAMP_HEADER]: stamp } : {});
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    logFault('POST /api/rates failed', err);
    return errorMessage('Could not update the exchange rates', 500);
  }
}

export async function PUT(req: Request): Promise<ApiAnswer<'PUT /api/rates'>> {
  const body = await bodyOf<'PUT /api/rates'>(req).catch(() => null);
  if (typeof body?.auto !== 'boolean') return errorMessage('Missing auto', 400);
  try {
    writeRateSettings({ auto: body.auto });
    return answer<'PUT /api/rates'>(await rateStatus());
  } catch (err) {
    logFault('PUT /api/rates failed', err);
    return errorMessage('Could not save the setting', 500);
  }
}
