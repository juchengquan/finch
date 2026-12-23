import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  _resetServerDbForTests,
  getServerDb,
  withDb,
  withWrite,
} from './core/server';
import { applyMutation } from './mutate';
import { deferAttachmentCleanup } from './domain/_shared/attachment-cleanup';

let dir: string;
let originalDir: string | undefined;
let originalInterval: string | undefined;

beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  originalInterval = process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-transfer-att-'));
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

async function addReceipt(entryId: string, ledgerId: string, name: string): Promise<string> {
  const relPath = `attachments/${entryId}/${name}`;
  const abs = path.join(dir, ...relPath.split('/'));
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, Buffer.from('receipt-bytes'));
  await withWrite(async (exec) => {
    await exec(
      `INSERT INTO entry_attachments
         (id, ledger_id, entry_id, kind, rel_path, mime_type, byte_size, sha256, original_filename, created_at, updated_at)
       VALUES (?, ?, ?, 'image', ?, 'image/jpeg', 13, ?, 'receipt.jpg', datetime('now'), datetime('now'))`,
      [`att-${name}`, ledgerId, entryId, relPath, 'a'.repeat(64)],
    );
  });
  return abs;
}

/** Any other change ends the Undo offer, and with it the receipts it held on to. */
const changeSomethingElse = () => withWrite(async (exec) => {
  await applyMutation(exec, 'createTag', { ledgerId: 'personal', name: `tag ${Math.random()}` });
});

const exists = (abs: string) => fs.access(abs).then(() => true, () => false);

test('deleteTransfer removes the receipt files too, once it can no longer be undone', async () => {
  await getServerDb();
  await withWrite(async (exec) => {
    await applyMutation(exec, 'createTransfer', {
      fromAccountId: 'chk', toAccountId: 'sav', fromAmount: 12, date: '2026-06-01',
    });
  });
  const entry = await withDb(async ({ exec }) =>
    (await exec("SELECT id, ledger_id FROM entries WHERE kind = 'transfer' ORDER BY created_at DESC LIMIT 1"))[0],
  );
  const entryId = String(entry.id);
  const abs = await addReceipt(entryId, String(entry.ledger_id), 'x.jpg');

  await withWrite(async (exec) => {
    await applyMutation(exec, 'deleteTransfer', { id: entryId });
  });

  expect(await withDb(async ({ exec }) => exec('SELECT id FROM entry_attachments'))).toHaveLength(0);
  expect(await exists(abs)).toBe(true);
  await changeSomethingElse();
  expect(await exists(abs)).toBe(false);
});

test('deleteInterledgerTransfer removes receipts from both halves', async () => {
  await getServerDb();
  await withWrite(async (exec) => {
    await applyMutation(exec, 'createInterledgerTransfer', {
      fromAccountId: 'chk', toAccountId: 'f-dbs', fromAmount: 10,
      date: '2026-06-01', time: '10:00',
    });
  });
  const halves = await withDb(async ({ exec }) =>
    (await exec("SELECT id, ledger_id FROM entries WHERE kind = 'interledger'")).map((r) => ({
      id: String(r.id), ledgerId: String(r.ledger_id),
    })),
  );
  expect(halves).toHaveLength(2);
  const files: string[] = [];
  for (const h of halves) files.push(await addReceipt(h.id, h.ledgerId, `${h.id}.jpg`));

  await withWrite(async (exec) => {
    await applyMutation(exec, 'deleteInterledgerTransfer', { id: halves[0].id });
  });

  expect(await withDb(async ({ exec }) => exec('SELECT id FROM entry_attachments'))).toHaveLength(0);
  for (const abs of files) expect(await exists(abs)).toBe(true);
  await changeSomethingElse();
  for (const abs of files) expect(await exists(abs)).toBe(false);
});

test('deferred unlinks run only after commit; a rollback keeps the files', async () => {
  const keepRel = 'attachments/keep/keep.jpg';
  const goneRel = 'attachments/gone/gone.jpg';
  for (const rel of [keepRel, goneRel]) {
    const abs = path.join(dir, ...rel.split('/'));
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, Buffer.from('x'));
  }
  const keepAbs = path.join(dir, ...keepRel.split('/'));
  const goneAbs = path.join(dir, ...goneRel.split('/'));

  await expect(withWrite(async (exec) => {
    deferAttachmentCleanup(exec, [keepRel]);
    throw new Error('boom');
  })).rejects.toThrow('boom');
  // The discarded queue must not leak into the next committed transaction.
  await withWrite(async () => {});
  expect(await exists(keepAbs)).toBe(true);

  await withWrite(async (exec) => {
    deferAttachmentCleanup(exec, [goneRel]);
  });
  expect(await exists(goneAbs)).toBe(false);
});

test('deleting a transaction, a receipt or a ledger, and a reset: a rollback keeps the files, a commit removes them', async () => {
  await getServerDb();
  for (const action of ['removeAttachment', 'deleteTransaction', 'deleteLedger', 'reset'] as const) {
    const [entry] = await withDb(({ exec }) => exec("SELECT id, ledger_id FROM entries WHERE ledger_id = 'family' AND kind = 'expense' LIMIT 1"));
    const abs = await addReceipt(String(entry.id), 'family', `${action}.jpg`);
    const args = { removeAttachment: { id: `att-${action}.jpg` }, deleteTransaction: { id: String(entry.id) }, deleteLedger: { id: 'family' }, reset: {} }[action];
    await expect(withWrite(async (exec) => {
      await applyMutation(exec, action, args);
      throw new Error('boom');
    })).rejects.toThrow('boom');
    expect([action, await exists(abs)]).toEqual([action, true]);
    await withWrite(async (exec) => { await applyMutation(exec, action, args); });
    if (action === 'deleteTransaction') {
      // It can still be undone.
      expect([action, await exists(abs)]).toEqual([action, true]);
      await changeSomethingElse();
    }
    expect([action, await exists(abs)]).toEqual([action, false]);
    if (action === 'deleteLedger') await withWrite(async (exec) => { await applyMutation(exec, 'reset', {}); });
  }
});
