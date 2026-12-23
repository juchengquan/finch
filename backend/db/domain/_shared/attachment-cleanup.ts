// backend/db/domain/_shared/attachment-cleanup.ts — best-effort attachment-file
// cleanup, once the DB row(s) are gone for good: if the unlink fails the
// orphan is harmless. Handlers use deferAttachmentCleanup.
import { unlink } from 'node:fs/promises';
import { resolveAttachmentPath } from '../../core/paths';
import type { Exec } from '../../core/repo';

/** Best-effort attachment-file cleanup, AFTER the DB row(s) are gone:
 *  if the unlink fails (missing file, EBUSY on Windows in dev, etc.) the
 *  orphan is harmless — `backend/db/queries/attachments.ts` will never surface a
 *  row pointing at it again, and a future vacuum can sweep it. The opposite
 *  order (unlink first, then delete) would risk a phantom DB row pointing
 *  at a missing file. RECEIPT_PHOTOS_PLAN §3.3. */
export async function unlinkAttachmentFiles(relPaths: string[]): Promise<void> {
  if (!relPaths.length) return;
  for (const rel of relPaths) {
    const abs = resolveAttachmentPath(rel);
    if (!abs) continue;
    await unlink(abs).catch(() => {});
  }
}

// --- Deferred cleanup (after the write transaction commits) ----------------
// A handler runs inside withWrite's BEGIN/COMMIT. Unlinking a file there would
// remove it even if the transaction later rolls back, leaving a live row
// pointing at a missing file. Handlers queue the paths on the transaction's
// Exec instead; withWrite flushes the queue after COMMIT and discards it on
// ROLLBACK (backend/db/core/server.ts).

const pending = new WeakMap<Exec, string[]>();

/** Queue attachment files for best-effort removal once this transaction commits. */
export function deferAttachmentCleanup(exec: Exec, relPaths: string[]): void {
  if (!relPaths.length) return;
  const queued = pending.get(exec);
  if (queued) queued.push(...relPaths);
  else pending.set(exec, [...relPaths]);
}

/** Run the unlinks queued for `exec` (after a successful COMMIT). */
export async function flushAttachmentCleanup(exec: Exec): Promise<void> {
  const relPaths = pending.get(exec);
  pending.delete(exec);
  if (relPaths?.length) await unlinkAttachmentFiles(relPaths);
}

/** Drop the unlinks queued for `exec` (after a ROLLBACK: the rows stay). */
export function discardAttachmentCleanup(exec: Exec): void {
  pending.delete(exec);
}
