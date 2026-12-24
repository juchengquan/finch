import { withDb } from '@/backend/db/core/server';
import { readMetadata, rowCounts } from '@/backend/db/domain/_app/metadata';
import { errorMessage, ledgerUnavailableResponse } from '@/backend/api-error';
import { answer, type ApiAnswer } from '@/backend/api-route';
import { logFault } from '@/backend/log';

// Returns the db_metadata row (provenance + version + row counts) so the UI can
// show "schema vX · Y transactions · last exported on Z" without downloading
// the whole file.
export async function GET(): Promise<ApiAnswer<'GET /api/export/metadata'>> {
  try {
    const [meta, counts] = await withDb(({ exec }) => Promise.all([readMetadata(exec), rowCounts(exec)]));
    if (!meta) {
      return errorMessage('No metadata row', 500);
    }
    return answer<'GET /api/export/metadata'>({ ...meta, rowCounts: counts });
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    logFault('GET /api/export/metadata failed', err);
    return errorMessage('Could not read metadata', 500);
  }
}
