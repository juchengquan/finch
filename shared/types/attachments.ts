// shared/types/attachments.ts — a receipt as the server projects it and the screens show it.

/** Client-projected attachment shape. `rel_path` is **deliberately omitted**
 *  so the client cannot construct a file URL; clients reach the bytes via
 *  GET /api/attachments/:id. */
export interface Attachment {
  id: string;
  ledgerId: string;
  // transactionId carries the account-posting id as projected by state.ts;
  // the entry→posting remap lives in state.ts's projection.
  transactionId: string;
  kind: 'image' | 'pdf';
  mimeType: string;
  byteSize: number;
  sha256: string;
  originalFilename: string | null;
  createdAt: string;
}
