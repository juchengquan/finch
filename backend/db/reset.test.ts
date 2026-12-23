import { expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyMutation } from '@/backend/db/mutate';
import { flushAttachmentCleanup } from '@/backend/db/domain/_shared/attachment-cleanup';
import { auditLedger } from './core/entries';
import { seededDb } from './core/test-utils';
import type { Exec } from './core/repo';

const count = async (exec: Exec, table: string) =>
  Number((await exec(`SELECT COUNT(*) AS n FROM ${table}`))[0].n);

test('reset wipes every ledger and re-seeds the demo data', async () => {
  const { exec, close } = await seededDb();
  try {
    const before = {
      ledgers: await count(exec, 'ledgers'),
      accounts: await count(exec, 'accounts'),
      entries: await count(exec, 'entries'),
      tags: await count(exec, 'tags'),
    };

    // User data beyond the demo seed, across more than one ledger.
    await applyMutation(exec, 'createTag', { name: 'pre-reset tag' });
    await applyMutation(exec, 'createLedger', { id: 'temp-ledger', name: 'Temporary', base: 'USD' });
    expect(await count(exec, 'ledgers')).toBe(before.ledgers + 1);

    await applyMutation(exec, 'reset', {});

    expect(await count(exec, 'ledgers')).toBe(before.ledgers);
    expect(await count(exec, 'accounts')).toBe(before.accounts);
    expect(await count(exec, 'entries')).toBe(before.entries);
    expect(await count(exec, 'tags')).toBe(before.tags);
    expect(await exec("SELECT id FROM ledgers WHERE id = 'temp-ledger'")).toHaveLength(0);
    expect(await exec("SELECT id FROM tags WHERE name = 'pre-reset tag'")).toHaveLength(0);
    // The demo seed is back, and the books are sound.
    expect(await exec("SELECT id FROM tags WHERE id = 'tag-business'")).toHaveLength(1);
    expect(await auditLedger(exec)).toEqual([]);
  } finally {
    close();
  }
});


test('reset removes attachment files from disk too', async () => {
  const originalDir = process.env.FINCH_DB_DIR;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-reset-attachments-'));
  process.env.FINCH_DB_DIR = dir;
  const { exec, close } = await seededDb();
  try {
    const [entry] = await exec('SELECT id, ledger_id FROM entries LIMIT 1');
    const relPath = `attachments/${entry.id}/att-reset.jpg`;
    const abs = path.join(dir, ...relPath.split('/'));
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, Buffer.from('jpeg bytes'));
    await exec(
      `INSERT INTO entry_attachments
         (id, ledger_id, entry_id, kind, rel_path, mime_type, byte_size, sha256, original_filename, created_at, updated_at)
       VALUES ('att-reset', ?, ?, 'image', ?, 'image/jpeg', 10, ?, 'receipt.jpg', datetime('now'), datetime('now'))`,
      [String(entry.ledger_id), String(entry.id), relPath, 'a'.repeat(64)],
    );
    await fs.access(abs);

    await applyMutation(exec, 'reset', {});

    expect(await exec('SELECT id FROM entry_attachments')).toHaveLength(0);
    await fs.access(abs); // until the write is committed, which withWrite does
    await flushAttachmentCleanup(exec);
    await expect(fs.access(abs)).rejects.toThrow();
  } finally {
    close();
    if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
    else process.env.FINCH_DB_DIR = originalDir;
    await fs.rm(dir, { recursive: true, force: true });
  }
});
