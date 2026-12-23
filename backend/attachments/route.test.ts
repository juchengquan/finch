import { afterEach, beforeEach, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { GET } from '@/backend/api/attachments/[id]/route';
import { _resetServerDbForTests, getServerDb, withWrite } from '@/backend/db/core/server';

let dir: string;
let originalDir: string | undefined;

beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-attachment-route-'));
  process.env.FINCH_DB_DIR = dir;
  _resetServerDbForTests();
});

afterEach(async () => {
  _resetServerDbForTests();
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  await fs.rm(dir, { recursive: true, force: true });
});

async function jpeg(): Promise<Buffer> {
  return sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 1, g: 2, b: 3 } } })
    .jpeg()
    .toBuffer();
}

async function addAttachment(opts: {
  kind: 'image' | 'pdf';
  mimeType: string;
  bytes: Buffer;
  filename?: string | null;
  relPath?: string;
}): Promise<{ id: string; relPath: string }> {
  const db = await getServerDb();
  const [entry] = await db.exec('SELECT id, ledger_id FROM entries LIMIT 1');
  const id = randomUUID();
  const relPath = opts.relPath ?? `attachments/${entry.id}/${id}.${opts.kind === 'pdf' ? 'pdf' : 'jpg'}`;
  const abs = path.join(dir, ...relPath.split('/'));
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, opts.bytes);
  await withWrite(async (exec) => {
    await exec(
      `INSERT INTO entry_attachments
         (id, ledger_id, entry_id, kind, rel_path, mime_type, byte_size, sha256, original_filename, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      [id, String(entry.ledger_id), String(entry.id), opts.kind, relPath, opts.mimeType, opts.bytes.length, 'a'.repeat(64), opts.filename ?? null],
    );
  });
  return { id, relPath };
}

async function get(id: string): Promise<Response> {
  return GET(new Request(`http://localhost/api/attachments/${id}`), {
    params: Promise.resolve({ id }),
  });
}

test('Content-Type comes from the validated kind, never the stored mime_type', async () => {
  const bytes = await jpeg();
  const image = await addAttachment({ kind: 'image', mimeType: 'text/html', bytes, filename: 'receipt.jpg' });
  const resImage = await get(image.id);
  expect(resImage.status).toBe(200);
  expect(resImage.headers.get('content-type')).toBe('image/jpeg');
  expect(resImage.headers.get('x-content-type-options')).toBe('nosniff');
  await resImage.arrayBuffer();

  const pdf = await addAttachment({ kind: 'pdf', mimeType: 'text/html', bytes: Buffer.from('%PDF-1.4\n%%EOF') });
  const resPdf = await get(pdf.id);
  expect(resPdf.status).toBe(200);
  expect(resPdf.headers.get('content-type')).toBe('application/pdf');
  expect(resPdf.headers.get('x-content-type-options')).toBe('nosniff');
  await resPdf.arrayBuffer();
});

test('an image row holding non-image bytes falls back to octet-stream with nosniff', async () => {
  const html = Buffer.from('<script>alert(1)</script>');
  const att = await addAttachment({ kind: 'image', mimeType: 'image/jpeg', bytes: html });
  const res = await get(att.id);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('application/octet-stream');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(res.headers.get('content-type')).not.toContain('text/html');
  await res.arrayBuffer();
});

test('a non-Latin-1 filename gets an ASCII fallback plus an RFC 5987 UTF-8 filename', async () => {
  const bytes = await jpeg();
  const att = await addAttachment({ kind: 'image', mimeType: 'image/jpeg', bytes, filename: '收据.jpg' });
  const res = await get(att.id);
  expect(res.status).toBe(200);
  const cd = res.headers.get('content-disposition') ?? '';
  expect(cd).toContain('inline; filename="__.jpg"');
  expect(cd).toContain("filename*=UTF-8''%E6%94%B6%E6%8D%AE.jpg");
  // Header values must stay Latin-1; ours is pure ASCII.
  expect(/^[\x20-\x7e]+$/.test(cd)).toBe(true);
  await res.arrayBuffer();
});
