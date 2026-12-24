import { randomUUID, createHash } from 'node:crypto';
import { writeFile, mkdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Exec } from '@/backend/db/core/repo';
import { queueBackup } from '@/backend/db/backup-queue';
import { withDb, withWrite } from '@/backend/db/core/server';
import { stampState } from '@/backend/db/core/state-stamp';
import { projectState } from '@/backend/db/state';
import { countingUserChange } from '@/backend/db/core/timeline';
import {
  insertAttachment,
  countAttachmentsForTransaction,
  resolveAttachmentTarget,
} from '@/backend/db/domain/attachments/queries';
import { resolveAttachmentPath } from '@/backend/db/core/paths';
import { detectFile, processBytes } from '@/backend/attachments/process';
import { errorMessage, errorResponse } from '@/backend/api-error';
import { answer, formOf, type ApiAnswer, type SentForm } from '@/backend/api-route';
import { isKnownRefusal, InputRefusal } from '@/backend/db/core/refusal';
import { logFault } from '@/backend/log';

// Multipart upload route for receipt photos / PDFs. RECEIPT_PHOTOS_PLAN §5.1.
// Body: multipart/form-data with parts:
//   - `transactionId` (text)
//   - `file`          (binary)
//   - `id`            (text, optional: the receipt's id, chosen by the caller, so
//                      that sending it again answers for the first try)
// Returns 200 with the fresh projected state (same shape as /api/mutate) so
// the client can adopt the new attachments slice without a second request.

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

/** Whether this receipt is there already, from an earlier try. Refuses an id that is
 *  another transaction's receipt. */
async function isAttached(exec: Exec, id: string, transactionId: string): Promise<boolean> {
  const [row] = await exec('SELECT entry_id FROM entry_attachments WHERE id = ?', [id]);
  if (!row) return false;
  const target = await resolveAttachmentTarget(exec, transactionId);
  if (target?.entryId !== String(row.entry_id)) throw new HttpError(400, 'This receipt belongs to another transaction');
  return true;
}

export async function POST(req: Request): Promise<ApiAnswer<'POST /api/attachments'>> {
  try {
    let form: SentForm<'POST /api/attachments'>;
    try {
      form = await formOf<'POST /api/attachments'>(req);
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
    const givenId = form.get('id');
    // It names the file on disk, so it has to be one of ours (`newId('att')`).
    if (givenId !== null && (typeof givenId !== 'string' || !/^att-[a-z0-9]{1,16}-[a-f0-9]{12}$/.test(givenId))) {
      throw new HttpError(400, 'Invalid receipt id');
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

    if (givenId !== null) {
      const earlier = await withDb(async ({ exec, saves }) => {
        if (!(await isAttached(exec, givenId, transactionId))) return null;
        return stampState(await projectState(exec), saves);
      });
      if (earlier) return answer<'POST /api/attachments'>(earlier);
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
    const id = givenId ?? randomUUID();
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
    // Its own name: two tries with one id can be here at once.
    const tmpPath = `${absPath}.${randomUUID()}.tmp`;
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
        // Two tries at once: the other one was first, with the same bytes.
        if (givenId !== null && (await isAttached(exec, givenId, transactionId))) return;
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

    queueBackup();
    return answer<'POST /api/attachments'>(state);
  } catch (err) {
    if (err instanceof HttpError) {
      return errorMessage(err.message, err.status);
    }
    // Known refusals (engine refusals, a malformed body) are returned verbatim
    // with their own status and code.
    if (isKnownRefusal(err)) {
      return errorResponse(err, 400);
    }
    logFault('POST /api/attachments failed', err);
    return errorMessage('Upload failed', 500);
  }
}
