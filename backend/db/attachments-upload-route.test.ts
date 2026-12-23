import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _resetServerDbForTests, getServerDb, withDb } from './core/server';

let dir: string;
let originalDir: string | undefined;

beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-upload-route-'));
  process.env.FINCH_DB_DIR = dir;
  _resetServerDbForTests();
});

afterEach(async () => {
  _resetServerDbForTests();
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  await fs.rm(dir, { recursive: true, force: true });
});

const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\n' +
  'xref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n0000000055 00000 n \n' +
  'trailer<</Size 3/Root 1 0 R>>\nstartxref\n103\n%%EOF',
);

async function firstTransaction(): Promise<{ postingId: string; entryId: string }> {
  return withDb(async ({ exec }) => {
    const [row] = await exec(
      'SELECT p.id AS posting_id, p.entry_id AS entry_id FROM postings p WHERE p.account_id IS NOT NULL LIMIT 1',
    );
    return { postingId: String(row.posting_id), entryId: String(row.entry_id) };
  });
}

async function upload(transactionId: string, id?: string): Promise<Response> {
  const form = new FormData();
  if (id !== undefined) form.append('id', id);
  form.append('transactionId', transactionId);
  form.append('file', new File([PDF], 'receipt.pdf', { type: 'application/pdf' }));
  const { POST } = await import('@/backend/api/attachments/route');
  return POST(new Request('http://localhost/api/attachments', { method: 'POST', body: form }));
}

test('a valid upload stores the row and the file', async () => {
  await getServerDb();
  const { postingId } = await firstTransaction();
  const res = await upload(postingId);
  expect(res.status).toBe(200);
  await res.arrayBuffer();

  const rows = await withDb(async ({ exec }) =>
    exec('SELECT entry_id, rel_path, kind FROM entry_attachments'),
  );
  expect(rows).toHaveLength(1);
  expect(rows[0].kind).toBe('pdf');
  const abs = path.join(dir, ...String(rows[0].rel_path).split('/'));
  expect(await fs.readFile(abs)).toEqual(PDF);
});

test('a failed insert transaction removes the file it already wrote', async () => {
  await getServerDb();
  const { postingId, entryId } = await firstTransaction();
  await withDb(async ({ exec }) =>
    exec("CREATE TRIGGER block_attachment BEFORE INSERT ON entry_attachments BEGIN SELECT RAISE(ABORT, 'blocked'); END"),
  );
  const res = await upload(postingId);
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: { message: 'Upload failed' } });
  const rows = await withDb(async ({ exec }) => exec('SELECT id FROM entry_attachments'));
  expect(rows).toHaveLength(0);
  // The written file was unlinked after the rollback (no orphan).
  const leftover = await fs.readdir(path.join(dir, 'attachments', entryId)).catch(() => []);
  expect(leftover).toEqual([]);
});

test('an unexpected file-system fault is a generic 500 that hides its path', async () => {
  await getServerDb();
  const { postingId } = await firstTransaction();
  // A regular file where the attachments folder should be makes mkdir fail
  // with an error message carrying the absolute path.
  await fs.writeFile(path.join(dir, 'attachments'), 'not a directory');
  const res = await upload(postingId);
  expect(res.status).toBe(500);
  const text = await res.text();
  expect(JSON.parse(text)).toEqual({ error: { message: 'Upload failed' } });
  expect(text).not.toContain(dir);
  expect(text).not.toContain('ENOTDIR');
});

test('a malformed multipart body is a 400 refusal, not a 500', async () => {
  await getServerDb();
  const { POST } = await import('@/backend/api/attachments/route');
  const res = await POST(new Request('http://localhost/api/attachments', {
    method: 'POST',
    headers: { 'Content-Type': 'multipart/form-data; boundary=missing' },
    body: 'not multipart',
  }));
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: { message: 'Invalid multipart form data' } });
});

test('a post-commit failure keeps the committed row and its file', async () => {
  await getServerDb();
  const { postingId } = await firstTransaction();
  const { _setAfterCommitHookForTests } = await import('@/backend/db/core/server');
  _setAfterCommitHookForTests(() => {
    throw new Error('projection failed after commit');
  });
  try {
    const res = await upload(postingId);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { message: 'Upload failed' } });
  } finally {
    _setAfterCommitHookForTests(null);
  }
  // The row committed, so its file must still be on disk.
  const rows = await withDb(async ({ exec }) =>
    exec('SELECT rel_path FROM entry_attachments'),
  );
  expect(rows).toHaveLength(1);
  const abs = path.join(dir, ...String(rows[0].rel_path).split('/'));
  expect(await fs.readFile(abs)).toEqual(PDF);
});

const RECEIPT_ID = 'att-abc123-0123456789ab';

test('a receipt sent again with its id is attached once, also when both tries run together', async () => {
  await getServerDb();
  const { postingId, entryId } = await firstTransaction();
  const first = await Promise.all([upload(postingId, RECEIPT_ID), upload(postingId, RECEIPT_ID)]);
  const again = await upload(entryId, RECEIPT_ID);
  expect([...first, again].map((r) => r.status)).toEqual([200, 200, 200]);
  expect(((await again.json()) as { attachments: { id: string }[] }).attachments.map((a) => a.id)).toEqual([RECEIPT_ID]);
  const rows = await withDb(async ({ exec }) => exec('SELECT rel_path FROM entry_attachments'));
  expect(rows).toHaveLength(1);
  expect(await fs.readFile(path.join(dir, ...String(rows[0].rel_path).split('/')))).toEqual(PDF);
});

test("an id that is not one of ours, or is another transaction's receipt, is refused", async () => {
  await getServerDb();
  const { postingId } = await firstTransaction();
  expect((await upload(postingId, '../../x')).status).toBe(400);
  expect((await upload(postingId, RECEIPT_ID)).status).toBe(200);
  const other = await withDb(async ({ exec }) =>
    String((await exec('SELECT id FROM entries WHERE id <> (SELECT entry_id FROM entry_attachments) LIMIT 1'))[0].id));
  expect((await upload(other, RECEIPT_ID)).status).toBe(400);
  expect(await withDb(async ({ exec }) => exec('SELECT id FROM entry_attachments'))).toHaveLength(1);
});
