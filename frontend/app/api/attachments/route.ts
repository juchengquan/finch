import { NextResponse } from 'next/server';
import { randomUUID, createHash } from 'node:crypto';
import { writeFile, mkdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { withDb, withWrite } from '@/lib/db/core/server';
import { countingUserChange } from '@/lib/db/core/timeline';
import {
  insertAttachment,
  countAttachmentsForTransaction,
  resolveAttachmentTarget,
} from '@/lib/db/domain/attachments/queries';
import { resolveAttachmentPath } from '@/lib/db/core/paths';
import { detectFile, processBytes } from '@/lib/attachments/process';
import { errorMessage, errorResponse } from '@/lib/api-error';
import { isKnownRefusal, InputRefusal } from '@/lib/db/core/refusal';

// Multipart upload route for receipt photos / PDFs. RECEIPT_PHOTOS_PLAN §5.1.
// Body: multipart/form-data with parts:
//   - `transactionId` (text)
//   - `file`          (binary)
// Response: { state: ProjectedState } on success; { error } on failure.
// Returns 200 with the fresh projected state (same shape as /api/mutate) so
// the client can adopt the new attachments slice without a second request.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function maxBytes(): number {
  const v = Number(process.env.FINCH_ATTACHMENT_MAX_BYTES);
  return Number.isFinite(v) && v > 0 ? v : 50 * 1024 * 1024; // 50 MB default
}

function maxPerTx(): number {
  const v = Number(process.env.FINCH_ATTACHMENT_MAX_PER_TX);
  return Number.isFinite(v) && v > 0 ? v : 20;
}

class HttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export async function POST(req: Request) {
  try {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      // A malformed multipart body is bad input, not a server fault.
      throw new InputRefusal('Invalid multipart form data');
    }

    const transactionId = form.get('transactionId');
    const file = form.get('file');

    // Validation ladder #1: shape of the multipart body.
    if (typeof transactionId !== 'string' || !transactionId) {
      throw new HttpError(400, 'Missing transactionId');
    }
    if (!(file instanceof File)) {
      throw new HttpError(400, 'Missing file');
    }
    if (file.size === 0) {
      throw new HttpError(400, 'File is empty');
    }
    if (file.size > maxBytes()) {
      throw new HttpError(
        413,
        `File exceeds the ${(maxBytes() / 1024 / 1024).toFixed(0)} MB limit`,
      );
    }

    // Validation ladder #2: magic-byte sniff. Defends against renamed
    // extensions (a .exe relabelled to .jpg). Plan §10.
    const rawBuf = Buffer.from(await file.arrayBuffer());
    const detected = await detectFile(rawBuf);
    if (!detected) {
      throw new HttpError(400, 'Unsupported file type — images and PDFs only');
    }

    // Process bytes (image → JPEG with EXIF stripped + orientation applied;
    // PDF passthrough) BEFORE taking the DB lock: it's CPU work that needs no
    // DB, and every other request — reads included — waits on that lock.
    const processed = await processBytes(rawBuf, detected.kind);

    // Validation ladder #3: resolve the transaction (for its entry id in the
    // path) and check the per-transaction cap under a short read lock, so the
    // file write below runs outside the DB lock. Both are re-checked inside
    // the insert transaction.
    const target = await withDb(async ({ exec }) => {
      const t = await resolveAttachmentTarget(exec, transactionId);
      if (!t) throw new HttpError(404, 'Transaction not found');
      const existingCount = await countAttachmentsForTransaction(exec, transactionId);
      if (existingCount >= maxPerTx()) {
        throw new HttpError(400, `Maximum ${maxPerTx()} attachments per transaction`);
      }
      return t;
    });

    // Compose paths + integrity hash, then write the file with no transaction
    // or DB lock held (atomic tmp → rename).
    const id = randomUUID();
    const sha256 = createHash('sha256').update(processed.bytes).digest('hex');
    // path.posix.join keeps the rel_path forward-slashed for cross-platform
    // pack interop (PACK_FORMAT_PLAN); the on-disk path uses the OS sep
    // via resolveAttachmentPath.
    const relPath = path.posix.join('attachments', target.entryId, `${id}.${processed.outExt}`);
    const absPath = resolveAttachmentPath(relPath);
    if (!absPath) {
      // Defense-in-depth — should never trip with a server-built rel_path.
      throw new HttpError(500, 'Path resolution failed');
    }
    const tmpPath = `${absPath}.tmp`;
    await mkdir(path.dirname(absPath), { recursive: true });
    await writeFile(tmpPath, processed.bytes);
    try {
      await rename(tmpPath, absPath);
    } catch (err) {
      await unlink(tmpPath).catch(() => {});
      throw err;
    }

    // The DB write lock is taken only for the row insert (and its checks).
    // Adding a receipt is the user's change, counted for the overwrite warning
    // like any action (design §7.2); it doesn't go through applyMutation.
    let state;
    try {
      state = await withWrite((exec) => countingUserChange(exec, async () => {
        const check = await resolveAttachmentTarget(exec, transactionId);
        if (!check) throw new HttpError(404, 'Transaction not found');
        const existingCount = await countAttachmentsForTransaction(exec, transactionId);
        if (existingCount >= maxPerTx()) {
          throw new HttpError(400, `Maximum ${maxPerTx()} attachments per transaction`);
        }
        await insertAttachment(exec, {
          id,
          ledgerId: check.ledgerId,
          transactionId: check.entryId,
          kind: processed.outKind,
          relPath,
          mimeType: processed.outMime,
          byteSize: processed.bytes.length,
          sha256,
          originalFilename: file.name || null,
        });
      }));
    } catch (err) {
      // withWrite can reject after COMMIT if projecting the state fails, so
      // only unlink when the row did not commit. If the check itself fails,
      // keep the file: an orphan is harmless, a committed row pointing at a
      // missing file is not.
      const committed = await withDb(async ({ exec }) =>
        (await exec('SELECT 1 AS ok FROM entry_attachments WHERE id = ?', [id])).length > 0,
      ).catch(() => true);
      if (!committed) await unlink(absPath).catch(() => {});
      throw err;
    }

    return NextResponse.json(state);
  } catch (err) {
    if (err instanceof HttpError) {
      return errorMessage(err.message, err.status);
    }
    // Known refusals (engine refusals, a malformed body) are returned verbatim
    // with their own status and code.
    if (isKnownRefusal(err)) {
      return errorResponse(err, 400);
    }
    console.error('POST /api/attachments failed', err);
    return errorMessage('Upload failed', 500);
  }
}
