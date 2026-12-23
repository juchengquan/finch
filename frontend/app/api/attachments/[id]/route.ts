import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { withDb } from '@/lib/db/core/server';
import { getAttachmentFile } from '@/lib/db/domain/attachments/queries';
import { resolveAttachmentPath } from '@/lib/db/core/paths';
import { errorText, ledgerUnavailableResponse } from '@/lib/api-error';
import { fileAnswer, type ApiAnswer, type ApiContext } from '@/lib/api-route';
import { contentDisposition, servedContentType } from '@/lib/attachments/mime';

// Serve route for receipt attachments. RECEIPT_PHOTOS_PLAN §5.2.
//
// Looks up the pointer row by id, applies the path-traversal guard, stats
// the on-disk file, then streams the bytes back with a Content-Type derived
// from the validated kind (sniffed for images) — never the stored mime_type —
// plus nosniff and a UTF-8-safe Content-Disposition. The row lookup takes the
// process lock (withDb) like every DB read — there is one shared connection,
// so WAL gives no isolation between requests. Streaming happens outside it.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function fallbackFilename(id: string, kind: 'image' | 'pdf'): string {
  return `attachment-${id}.${kind === 'pdf' ? 'pdf' : 'jpg'}`;
}

const CONTENT_TYPE_SNIFF_BYTES = 8192;

async function readHead(abs: string, length: number): Promise<Buffer> {
  const fh = await open(abs, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

export async function GET(
  _req: Request,
  { params }: ApiContext<'GET /api/attachments/[id]'>,
): Promise<ApiAnswer<'GET /api/attachments/[id]'>> {
  try {
    const { id } = await params;
    if (!id) return errorText('Missing id', 400);

    const row = await withDb(({ exec }) => getAttachmentFile(exec, id));
    if (!row) return errorText('Not found', 404);

    // Defense-in-depth: even though rel_path is composed server-side at
    // upload time, the resolver refuses anything that escapes the
    // attachments root before any fs call (§5.2 + §10 path-traversal risk).
    const abs = resolveAttachmentPath(row.relPath);
    if (!abs) return errorText('Forbidden', 403);

    // Stat first — the row may outlive the file in rare crash windows; treat
    // a missing file the same as a missing row, with a 404.
    let actualSize: number;
    try {
      const s = await stat(abs);
      if (!s.isFile()) return errorText('Not found', 404);
      actualSize = s.size;
    } catch {
      return errorText('Not found', 404);
    }

    const head = await readHead(abs, Math.min(CONTENT_TYPE_SNIFF_BYTES, actualSize));
    const contentType = await servedContentType(row.kind, head);
    const fallback = fallbackFilename(row.id, row.kind);
    const disposition = contentDisposition(row.originalFilename || fallback, fallback);

    // Stream rather than buffer: receipts can be ~50 MB and a single user
    // can have several open viewers/tabs at once.
    const nodeStream = createReadStream(abs);
    // Readable.toWeb returns Node's `stream/web` ReadableStream; TS sees the
    // global Web `ReadableStream` as a distinct type. They're the same
    // runtime object — cast via `unknown` is the standard Node 22+ workaround.
    const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;

    return fileAnswer<'GET /api/attachments/[id]'>(webStream, {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': String(actualSize),
      'Content-Disposition': disposition,
      // Receipts are personal; never let an intermediate cache hold them.
      'Cache-Control': 'private, max-age=0, must-revalidate',
    });
  } catch (err) {
    const unavailable = ledgerUnavailableResponse(err);
    if (unavailable) return unavailable;
    console.error('GET /api/attachments/[id] failed', err);
    return errorText('Server error', 500);
  }
}
