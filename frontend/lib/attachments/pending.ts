// Pure helpers for receipts picked in the add sheet, before the entry exists.
// The picker filters what it can cheaply (type, size); the server stays the
// authority (magic bytes, the per-entry cap) and its failure is surfaced like
// any upload failure.
//
// Kept free of React/store imports so it is unit-testable on its own.

/** Mirrors the upload route's allowlist. An empty `File.type` (some HEIC and
 *  camera files) is let through: the server sniffs the magic bytes anyway. */
export const RECEIPT_ACCEPT =
  'image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf';

/** The server's default cap (`FINCH_ATTACHMENT_MAX_BYTES`); a client can't read
 *  that env, so this is the best early guess and the server still decides. */
export const RECEIPT_MAX_BYTES = 50 * 1024 * 1024;

const ALLOWED = new Set(RECEIPT_ACCEPT.split(','));

export type ReceiptRejectionReason = 'empty' | 'type' | 'size';
export interface ReceiptRejection {
  file: File;
  reason: ReceiptRejectionReason;
}

/** Split picked files into the ones worth keeping and the ones the server
 *  would refuse anyway, so a bad pick says so before the entry is created. */
export function partitionReceipts(files: readonly File[]): {
  accepted: File[];
  rejected: ReceiptRejection[];
} {
  const accepted: File[] = [];
  const rejected: ReceiptRejection[] = [];
  for (const file of files) {
    const reason: ReceiptRejectionReason | null =
      file.size === 0
        ? 'empty'
        : file.size > RECEIPT_MAX_BYTES
          ? 'size'
          : file.type && !ALLOWED.has(file.type)
            ? 'type'
            : null;
    if (reason) rejected.push({ file, reason });
    else accepted.push(file);
  }
  return { accepted, rejected };
}

/** What the add sheet should do after a create-with-receipts attempt.
 *  - close: the entry was created and every receipt went with it.
 *  - retry: the entry was created but some receipts failed; keep the sheet
 *    open and finish them against the same entry (never create a second one).
 *  - closeAfterFailure: created, but the server gave no entry id to retry
 *    against, so the remaining receipts can only be reported.
 *  - keepOpen: the create itself was rejected; nothing to retry, the inputs
 *    stay for another attempt. */
export type ReceiptSavePlan =
  | { kind: 'close' }
  | { kind: 'retry'; entryId: string; failed: File[] }
  | { kind: 'closeAfterFailure'; failed: File[] }
  | { kind: 'keepOpen' };

export function receiptSavePlan(result: {
  created: boolean;
  entryId?: string;
  failed: { file: File }[];
}): ReceiptSavePlan {
  if (!result.created) return { kind: 'keepOpen' };
  if (result.failed.length === 0) return { kind: 'close' };
  const failed = result.failed.map((f) => f.file);
  return result.entryId
    ? { kind: 'retry', entryId: result.entryId, failed }
    : { kind: 'closeAfterFailure', failed };
}
