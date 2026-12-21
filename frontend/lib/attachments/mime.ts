// Attachment type and filename rules shared by upload, pack import, and the
// serve route. Kept free of sharp/DB imports so the format layer can use it.

import { fileTypeFromBuffer } from 'file-type';

/** Allowed image inputs (sniffed mime, not Content-Type header). */
export const ALLOWED_IMAGE_MIMES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

export const PDF_MIME = 'application/pdf';
export const FALLBACK_ATTACHMENT_MIME = 'application/octet-stream';

export type AttachmentKind = 'image' | 'pdf';

/** A stored mime_type must agree with the row's kind. */
export function isAllowedAttachmentMime(kind: string, mimeType: string): boolean {
  if (kind === 'pdf') return mimeType === PDF_MIME;
  if (kind === 'image') return ALLOWED_IMAGE_MIMES.has(mimeType);
  return false;
}

/** Pack-internal attachment paths are forward-slashed, live under
 *  attachments/, and never contain traversal or empty segments. */
export function isSafeAttachmentRelPath(relPath: string): boolean {
  if (typeof relPath !== 'string' || !relPath.startsWith('attachments/')) return false;
  if (relPath.includes('\0') || relPath.includes('\\')) return false;
  const parts = relPath.split('/');
  return parts.every((p) => p !== '' && p !== '.' && p !== '..');
}

/** The Content-Type to serve: derived from the validated kind, never from the
 *  stored mime_type. An image's type is sniffed from the file bytes; a file
 *  that doesn't sniff as an allowed image is served as opaque bytes. */
export async function servedContentType(kind: AttachmentKind, head: Uint8Array): Promise<string> {
  if (kind === 'pdf') return PDF_MIME;
  const sniffed = await fileTypeFromBuffer(head);
  if (sniffed && ALLOWED_IMAGE_MIMES.has(sniffed.mime)) return sniffed.mime;
  return FALLBACK_ATTACHMENT_MIME;
}

/** Content-Disposition with an ASCII-only `filename="..."` fallback plus the
 *  RFC 5987 `filename*=UTF-8''...` form so non-Latin-1 names don't break the
 *  header (and modern clients still show the real name). */
export function contentDisposition(
  filename: string,
  fallback: string,
  disposition: 'inline' | 'attachment' = 'inline',
): string {
  const cleaned = (filename || fallback)
    .replace(/[\x00-\x1f\x7f]/g, '_')
    .replace(/["\\]/g, '_')
    .trim();
  const name = cleaned || fallback;
  const ascii = name.replace(/[^\x20-\x7e]/g, '_');
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
