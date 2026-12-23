import { Readable } from 'node:stream';
import { deleteBackup, openBackup } from '@/lib/db/core/server';
import { errorMessage, errorResponse } from '@/lib/api-error';
import { answer, fileAnswer, type ApiAnswer, type ApiContext } from '@/lib/api-route';
import { contentDisposition } from '@/lib/attachments/mime';
import { I18nError } from '@/shared/i18n-error';

// One on-disk backup, by the name GET /api/backups gives it.
//
// GET    /api/backups/<name>  — download it.
// DELETE /api/backups/<name>  — delete it, a kept copy too.
//
// The name is only ever looked up in the listing (lib/db/core/server.ts), never made
// into a path, and the listing leaves out the live ledger file. Anything else is a 404.
// Both work while finch won't open the ledger.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, { params }: ApiContext<'GET /api/backups/[name]'>): Promise<ApiAnswer<'GET /api/backups/[name]'>> {
  try {
    const { file, name, size } = await openBackup((await params).name);
    // Streamed: a backup holds every receipt. The stream closes the file.
    // The cast is as in api/attachments/[id].
    const body = Readable.toWeb(file.createReadStream()) as unknown as ReadableStream<Uint8Array>;
    // Without ".bak" a backup is a plain .finch file, which can be imported here and on iOS.
    const filename = name.replace(/\.bak$/, '');
    return fileAnswer<'GET /api/backups/[name]'>(body, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(size),
      'Content-Disposition': contentDisposition(filename, filename, 'attachment'),
      'Cache-Control': 'private, no-store',
    });
  } catch (err) {
    if (err instanceof I18nError) return errorResponse(err, 404);
    console.error('GET /api/backups/[name] failed', err);
    return errorMessage('Could not read the backup', 500);
  }
}

export async function DELETE(_req: Request, { params }: ApiContext<'DELETE /api/backups/[name]'>): Promise<ApiAnswer<'DELETE /api/backups/[name]'>> {
  try {
    await deleteBackup((await params).name);
    return answer<'DELETE /api/backups/[name]'>({ ok: true });
  } catch (err) {
    if (err instanceof I18nError) return errorResponse(err, 404);
    console.error('DELETE /api/backups/[name] failed', err);
    return errorMessage('Could not delete the backup', 500);
  }
}
