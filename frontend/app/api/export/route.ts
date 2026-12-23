import { exportDbBytes, exportPackBytes } from '@/lib/db/core/server';
import { errorMessage, ledgerUnavailableResponse } from '@/lib/api-error';
import { fileAnswer, queryOf, type ApiAnswer } from '@/lib/api-route';

// Streams a stamped copy of the authoritative server DB. Two formats:
//   - default                        -> bare .sqlite3 file (back-compat)
//   - ?withAttachments=true|1|yes    -> .finch zip pack (PACK_FORMAT_PLAN §4)
//                                       carrying the DB + every receipt
//                                       attachment + an integrity manifest
//
// Metadata (exported_at, exported_from, row_counts, checksum) is applied to a
// clone so the live DB never carries stale "exported at X" stamps.
//
// A ledger this build refused is exported as it is, from a read-only
// connection: unstamped, and as a pack in format "2" with no version claims
// (plans/2026-12-15-contract-and-versions-design.md §1.5, §2.3).

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function truthy(v: string | null): boolean {
  if (!v) return false;
  const s = v.toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

export async function GET(req: Request): Promise<ApiAnswer<'GET /api/export'>> {
  try {
    return await exportResponse(req);
  } catch (err) {
    // Busy: 503. (A refused ledger isn't an error here: it is exported as it is.)
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    console.error('GET /api/export failed', err);
    return errorMessage('Export failed', 500);
  }
}

async function exportResponse(req: Request): Promise<ApiAnswer<'GET /api/export'>> {
  const withAttachments = truthy(queryOf<'GET /api/export'>(req).get('withAttachments'));

  if (withAttachments) {
    const { bytes, filename } = await exportPackBytes();
    return fileAnswer<'GET /api/export'>(bytes as BodyInit, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'private, max-age=0, must-revalidate',
    });
  }

  const { bytes, filename } = await exportDbBytes();
  return fileAnswer<'GET /api/export'>(bytes as BodyInit, {
    'Content-Type': 'application/x-sqlite3',
    'Content-Disposition': `attachment; filename="${filename}"`,
  });
}
