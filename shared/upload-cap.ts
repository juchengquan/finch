// The largest request body the API takes, in MB: the routes' own caps, plus multipart
// overhead. The backend refuses a larger one before reading it (backend/server/node.ts), and
// in development Next.js passes on bodies up to this size (frontend/next.config.ts).

const positive = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** FINCH_IMPORT_MAX_MB and FINCH_ATTACHMENT_MAX_BYTES are the caps the routes themselves
 *  read, so this one is never below what they accept. */
export function uploadCapMb(): number {
  const importMb = positive(process.env.FINCH_IMPORT_MAX_MB, 50);
  const attachmentMb = positive(process.env.FINCH_ATTACHMENT_MAX_BYTES, 50 * 1024 * 1024) / (1024 * 1024);
  return Math.ceil(Math.max(importMb, attachmentMb)) + 5;
}
