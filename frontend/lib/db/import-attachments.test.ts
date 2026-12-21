import { afterEach, beforeEach, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  _resetServerDbForTests,
  exportPackBytes,
  getServerDb,
  importPackBytes,
  withWrite,
} from './core/server';

let dir: string;
let originalDir: string | undefined;
let originalInterval: string | undefined;

beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  originalInterval = process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-import-attachments-'));
  process.env.FINCH_DB_DIR = dir;
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  _resetServerDbForTests();
});

afterEach(async () => {
  _resetServerDbForTests();
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  if (originalInterval === undefined) delete process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  else process.env.FINCH_BACKUP_MIN_INTERVAL_MS = originalInterval;
  await fs.rm(dir, { recursive: true, force: true });
});

async function packWithAttachmentRow(fields: {
  mimeType: string;
  relPath: string;
  fileBytes?: Buffer;
}): Promise<Uint8Array> {
  const db = await getServerDb();
  const [entry] = await db.exec('SELECT id, ledger_id FROM entries LIMIT 1');
  if (fields.fileBytes) {
    const abs = path.join(dir, ...fields.relPath.split('/'));
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, fields.fileBytes);
  }
  await withWrite(async (exec) => {
    await exec(
      `INSERT INTO entry_attachments
         (id, ledger_id, entry_id, kind, rel_path, mime_type, byte_size, sha256, original_filename, created_at, updated_at)
       VALUES (?, ?, ?, 'image', ?, ?, ?, ?, 'receipt.jpg', datetime('now'), datetime('now'))`,
      [
        randomUUID(),
        String(entry.ledger_id),
        String(entry.id),
        fields.relPath,
        fields.mimeType,
        fields.fileBytes?.length ?? 3,
        'a'.repeat(64),
      ],
    );
  });
  return (await exportPackBytes()).bytes;
}

test('pack import refuses an attachment row with a disallowed mime_type', async () => {
  const bytes = await packWithAttachmentRow({ mimeType: 'text/html', relPath: 'attachments/e/att.jpg' });
  await expect(importPackBytes(bytes)).rejects.toThrow(/disallowed.*text\/html|attachment.*type/i);
});

test('pack import refuses an attachment row whose rel_path escapes attachments/', async () => {
  const bytes = await packWithAttachmentRow({ mimeType: 'image/jpeg', relPath: 'attachments/../../etc/passwd' });
  await expect(importPackBytes(bytes)).rejects.toThrow(/rel_path|outside attachments/i);
});

test('pack import accepts a legitimate image attachment row and its file', async () => {
  const relPath = 'attachments/e-ok/att-ok.jpg';
  const bytes = await packWithAttachmentRow({
    mimeType: 'image/jpeg',
    relPath,
    fileBytes: Buffer.from('jpeg bytes'),
  });
  const result = await importPackBytes(bytes);
  expect(result.ok).toBe(true);
  const rows = await (await getServerDb()).exec('SELECT rel_path, mime_type FROM entry_attachments');
  expect(rows.map((r) => [String(r.rel_path), String(r.mime_type)])).toEqual([[relPath, 'image/jpeg']]);
  await fs.access(path.join(dir, ...relPath.split('/')));
});
