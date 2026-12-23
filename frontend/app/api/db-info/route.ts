import { NextResponse } from 'next/server';
import { withDb, getCachedAudit } from '@/lib/db/core/server';
import type { DbInfoResponse } from '@/shared/types/audit';
import { readMetadata } from '@/lib/db/domain/_app/metadata';
import { errorMessage, ledgerUnavailableResponse } from '@/lib/api-error';
import { SCHEMA_VERSION } from '@/lib/db/core/schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { file, meta } = await withDb(async ({ file, exec }) => ({ file, meta: await readMetadata(exec) }));
    const body: DbInfoResponse = {
      path: file,
      schemaVersion: meta?.schemaVersion ?? 'unknown',
      readsUpTo: SCHEMA_VERSION,
      audit: await getCachedAudit(), // takes the lock itself — keep outside withDb
    };
    return NextResponse.json(body);
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    console.error('GET /api/db-info failed', err);
    return errorMessage('Could not read db info', 500);
  }
}
