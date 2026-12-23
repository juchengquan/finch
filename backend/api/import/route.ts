import { importDbBytes, importPackBytes } from '@/lib/db/core/server';
import { detectFileKind } from '@/lib/db/core/pack';
import { errorMessage, errorResponse } from '@/lib/api-error';
import { answer, formOf, type ApiAnswer, type SentForm } from '@/lib/api-route';
import { isKnownRefusal, InputRefusal } from '@/lib/db/core/refusal';

// Accepts a multipart upload with field name "file" — either:
//   - a bare .sqlite3 backup file, or
//   - a .finch zip pack (DB + receipts; PACK_FORMAT_PLAN §5).
//
// Routes by sniffing the first bytes ('PK\x03\x04' = zip,
// 'SQLite format 3\0' = bare DB). For the bare path, validation + autoBackup
// + atomic swap go through importDbBytes (back-compat). For the pack path,
// importPackBytes additionally extracts the pack to a staging dir, validates
// per-file sha256s, and atomically swaps both the DB AND the attachments
// folder. Either way the overwrite warning (design §7.4) runs first: an import
// that would lose changes the file doesn't have is answered 409
// { code: 'error.importOverwrite.*', params: { count? } } unless the form
// carries confirmOverwrite=true.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<ApiAnswer<'POST /api/import'>> {
  try {
    let form: SentForm<'POST /api/import'>;
    try {
      form = await formOf<'POST /api/import'>(req);
    } catch {
      // A malformed multipart body is bad input, not a server fault.
      throw new InputRefusal('Invalid multipart form data');
    }
    const file = form.get('file');
    if (!(file instanceof File)) {
      return errorMessage('Missing "file" field', 400);
    }
    if (file.size === 0) {
      return errorMessage('Uploaded file is empty', 400);
    }

    // Sent again as 'true' once the user has confirmed the overwrite warning:
    // without it, an import that would lose changes is a 409 and changes nothing.
    const opts = { confirmOverwrite: form.get('confirmOverwrite') === 'true' };
    const bytes = new Uint8Array(await file.arrayBuffer());
    const kind = detectFileKind(bytes.subarray(0, 16));
    let result;
    if (kind === 'zip') {
      result = await importPackBytes(bytes, opts);
    } else if (kind === 'sqlite') {
      result = await importDbBytes(bytes, opts);
    } else {
      return errorMessage('Unrecognised file — expected a Finch .sqlite3 backup or a .finch pack', 400);
    }
    return answer<'POST /api/import'>(result);
  } catch (err) {
    // A known refusal (an I18nError, or a plain InputRefusal like a malformed
    // pack) is returned verbatim: an I18nError keeps its own status (409 for
    // the overwrite warning, design §7.5), an InputRefusal is a 400. Anything
    // else is a server fault: its raw text (paths, SQL) never leaves the
    // server, and it is a 500 rather than a refused upload.
    if (isKnownRefusal(err)) return errorResponse(err, 400);
    console.error('POST /api/import failed', err);
    return errorMessage('Import failed', 500);
  }
}
