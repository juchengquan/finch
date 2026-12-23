// backend/db/domain/attachments/types.ts — the attachment shapes that carry `rel_path`. Server
// only: what the screens see is in shared/types/attachments.ts. Keep this file free of SQL
// imports.

import type { Attachment } from '@/shared/types/attachments';

/** Server-side row including `rel_path`. Never sent to the client. */
export interface AttachmentFile extends Attachment {
  relPath: string;
}

export interface InsertAttachmentParams {
  id: string;
  ledgerId: string;
  transactionId: string;
  kind: 'image' | 'pdf';
  relPath: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
  originalFilename: string | null;
}
