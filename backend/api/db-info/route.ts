import { withDb, getCachedAudit } from '@/backend/db/core/server';
import { readMetadata } from '@/backend/db/domain/_app/metadata';
import { errorMessage, ledgerUnavailableResponse } from '@/backend/api-error';
import { answer, type ApiAnswer } from '@/backend/api-route';
import { SCHEMA_VERSION } from '@/backend/db/core/schema';
import { logFault } from '@/backend/log';

export async function GET(): Promise<ApiAnswer<'GET /api/db-info'>> {
  try {
    const { file, meta } = await withDb(async ({ file, exec }) => ({ file, meta: await readMetadata(exec) }));
    return answer<'GET /api/db-info'>({
      path: file,
      schemaVersion: meta?.schemaVersion ?? 'unknown',
      readsUpTo: SCHEMA_VERSION,
      audit: await getCachedAudit(), // takes the lock itself — keep outside withDb
    });
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    logFault('GET /api/db-info failed', err);
    return errorMessage('Could not read db info', 500);
  }
}
