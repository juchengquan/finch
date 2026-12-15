import { test, expect, beforeEach, afterEach, describe } from 'bun:test';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  getServerDb,
  readState,
  importPackBytes,
  listBackups,
  _resetServerDbForTests,
  _setSwapCrashPointForTests,
  SWAP_CRASH_POINTS,
  type SwapCrashPoint,
} from './core/server';
import { seededDb } from './core/test-utils';
import { migrate } from './core/schema';
import { buildPack, parsePack, extractPack } from './core/pack';

// The swap's completion marker, `finch.swap` (plans/2026-12-15-contract-and-versions-design.md
// §2.2.1 item 4): a crash at any point of a swap leaves a state open()
// settles, rolling back before the database rename and finishing after it.
// No receipt is ever lost, and the next swap never deletes the only copy of
// one. Each crash point of the design's table is simulated: the swap stops
// there as a killed process would, without cleaning up, and the server then
// opens the ledger again.

let dir: string;
let originalDir: string | undefined;
let originalInterval: string | undefined;
beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  originalInterval = process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-swap-marker-'));
  process.env.FINCH_DB_DIR = dir;
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  _resetServerDbForTests();
});
afterEach(async () => {
  _setSwapCrashPointForTests(null);
  _resetServerDbForTests();
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  if (originalInterval === undefined) delete process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  else process.env.FINCH_BACKUP_MIN_INTERVAL_MS = originalInterval;
  await fs.rm(dir, { recursive: true, force: true });
});

interface Receipt {
  entryId: string;
  id: string;
  bytes: Buffer;
}
const relOf = (r: Receipt) => `attachments/${r.entryId}/${r.id}.jpg`;

/** A seeded ledger named `name` with one receipt row, as a file's bytes. */
async function ledgerWithReceipt(name: string, receipt: Receipt): Promise<Uint8Array> {
  const file = path.join(dir, `src-${Math.random().toString(36).slice(2)}.sqlite3`);
  const { exec, driver, close } = await seededDb();
  try {
    await exec('UPDATE ledgers SET name = ?', [name]);
    await migrate(exec, { fresh: true });
    const [entry] = await exec('SELECT id, ledger_id FROM entries ORDER BY id LIMIT 1');
    receipt.entryId = String(entry.id);
    await exec(
      `INSERT INTO entry_attachments
         (id, ledger_id, entry_id, kind, rel_path, mime_type, byte_size, sha256, original_filename, created_at, updated_at)
       VALUES (?, ?, ?, 'image', ?, 'image/jpeg', ?, ?, NULL, datetime('now'), datetime('now'))`,
      [
        receipt.id,
        String(entry.ledger_id),
        receipt.entryId,
        relOf(receipt),
        receipt.bytes.length,
        createHash('sha256').update(receipt.bytes).digest('hex'),
      ],
    );
    driver.prepare('VACUUM INTO ?').run(file);
    return new Uint8Array(await fs.readFile(file));
  } finally {
    close();
    for (const sfx of ['', '-wal', '-shm']) await fs.unlink(file + sfx).catch(() => {});
  }
}

/** A pack of that ledger, with the receipt file in it. */
async function packWithReceipt(name: string, receipt: Receipt): Promise<Uint8Array> {
  const db = await ledgerWithReceipt(name, receipt);
  const src = path.join(dir, `r-${receipt.id}.jpg`);
  await fs.writeFile(src, receipt.bytes);
  try {
    return (
      await buildPack({
        dbBytes: db,
        attachmentFiles: [{ id: receipt.id, relPath: relOf(receipt), absPath: src }],
        meta: { appVersion: 'test', schemaVersion: 'unknown', exportedAt: '2026-12-15T00:00:00Z', rowCounts: {} },
      })
    ).bytes;
  } finally {
    await fs.rm(src, { force: true });
  }
}

/** Every receipt file under a folder, as `relative path → contents`. */
async function filesUnder(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (d: string): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else out[path.relative(root, p).split(path.sep).join('/')] = await fs.readFile(p, 'utf8');
    }
  };
  await walk(root);
  return out;
}

const liveReceipts = () => filesUnder(path.join(dir, 'attachments'));
const liveName = async () => {
  const state = await readState();
  return [...new Set(state.ledgers.map((l) => l.name))];
};

/** Live ledger "Old" with its receipt, then a pack "New" with another. */
async function setUp(): Promise<{ oldR: Receipt; newR: Receipt; pack: Uint8Array }> {
  const oldR: Receipt = { entryId: '', id: 'att-old', bytes: Buffer.from('the old ledger receipt') };
  const newR: Receipt = { entryId: '', id: 'att-new', bytes: Buffer.from('the new ledger receipt') };
  await getServerDb();
  await importPackBytes(await packWithReceipt('Old', oldR));
  for (const b of await listBackups()) await fs.rm(b.path);
  _resetServerDbForTests();
  expect(await liveName()).toEqual(['Old']);
  return { oldR, newR, pack: await packWithReceipt('New', newR) };
}

const settled = async () => {
  for (const n of ['finch.swap', 'attachments.old', 'finch.sqlite3.incoming']) {
    expect(existsSync(path.join(dir, n))).toBe(false);
  }
};

// The design's table: before the database rename it rolls back, after it finishes.
const ROLLS_BACK: SwapCrashPoint[] = ['markerWritten', 'sidecarsRemoved'];
const FINISHES: SwapCrashPoint[] = ['dbRenamed', 'liveReceiptsMoved', 'incomingReceiptsIn', 'oldReceiptsDeleted'];

test('every crash point is covered here', () => {
  expect([...SWAP_CRASH_POINTS].sort() as string[]).toEqual(['copiedBeforeMarker', ...ROLLS_BACK, ...FINISHES].sort());
});

describe('a crash during a swap, then the next open', () => {
  test('copiedBeforeMarker: nothing live was touched; open() ignores the copies, the next swap clears them', async () => {
    const { oldR, newR, pack } = await setUp();
    _setSwapCrashPointForTests('copiedBeforeMarker');
    await expect(importPackBytes(pack)).rejects.toThrow(/simulated crash/);
    _setSwapCrashPointForTests(null);
    _resetServerDbForTests();
    expect(existsSync(path.join(dir, 'finch.swap'))).toBe(false);
    expect(existsSync(path.join(dir, 'attachments.incoming'))).toBe(true);
    expect(await liveName()).toEqual(['Old']);
    expect(await liveReceipts()).toEqual({ [relOf(oldR).slice(12)]: oldR.bytes.toString() });

    // The next swap clears them first; the leftover receipt never goes live.
    await importPackBytes(pack);
    _resetServerDbForTests();
    expect(await liveName()).toEqual(['New']);
    expect(await liveReceipts()).toEqual({ [relOf(newR).slice(12)]: newR.bytes.toString() });
    await settled();
    expect(existsSync(path.join(dir, 'attachments.incoming'))).toBe(false);
  });

  for (const point of ROLLS_BACK) {
    test(`${point}: open() rolls back; the old ledger and its receipts stay live`, async () => {
      const { oldR, pack } = await setUp();
      _setSwapCrashPointForTests(point);
      await expect(importPackBytes(pack)).rejects.toThrow(/simulated crash/);
      _setSwapCrashPointForTests(null);
      expect(existsSync(path.join(dir, 'finch.swap'))).toBe(true);
      _resetServerDbForTests();
      expect(await liveName()).toEqual(['Old']);
      expect(await liveReceipts()).toEqual({ [relOf(oldR).slice(12)]: oldR.bytes.toString() });
      await settled();
      expect(existsSync(path.join(dir, 'attachments.incoming'))).toBe(false);
    });
  }

  for (const point of FINISHES) {
    test(`${point}: open() finishes; the new ledger goes live with its receipts`, async () => {
      const { newR, pack } = await setUp();
      _setSwapCrashPointForTests(point);
      await expect(importPackBytes(pack)).rejects.toThrow(/simulated crash/);
      _setSwapCrashPointForTests(null);
      expect(existsSync(path.join(dir, 'finch.swap'))).toBe(true);
      _resetServerDbForTests();
      expect(await liveName()).toEqual(['New']);
      expect(await liveReceipts()).toEqual({ [relOf(newR).slice(12)]: newR.bytes.toString() });
      await settled();
      expect(existsSync(path.join(dir, 'attachments.incoming'))).toBe(false);
    });
  }

  test('a crash between the two receipt renames, then another import with no restart: no receipt is lost', async () => {
    // The reviewer's S4: the new ledger is live, its receipts are still in
    // attachments.incoming, and the old ones in attachments.old.
    const { newR, pack } = await setUp();
    _setSwapCrashPointForTests('liveReceiptsMoved');
    await expect(importPackBytes(pack)).rejects.toThrow(/simulated crash/);
    _setSwapCrashPointForTests(null);
    expect(await filesUnder(path.join(dir, 'attachments.incoming'))).toEqual({
      [relOf(newR).slice(12)]: newR.bytes.toString(),
    });

    const third: Receipt = { entryId: '', id: 'att-third', bytes: Buffer.from('the third ledger receipt') };
    const r = await importPackBytes(await packWithReceipt('Third', third));
    // The backup taken before the third import is of the ledger that was
    // live, "New", and holds its receipt: the swap was finished first.
    const parsed = await parsePack(new Uint8Array(await fs.readFile(r.backupPath)));
    const out = path.join(dir, 'backup-extracted');
    await extractPack(parsed, out);
    expect(await filesUnder(path.join(out, 'attachments'))).toEqual({
      [relOf(newR).slice(12)]: newR.bytes.toString(),
    });
    _resetServerDbForTests();
    expect(await liveName()).toEqual(['Third']);
    expect(await liveReceipts()).toEqual({ [relOf(third).slice(12)]: third.bytes.toString() });
    await settled();
  });

  test('a crash after the database rename and a second crash while settling: settling again finishes', async () => {
    const { newR, pack } = await setUp();
    _setSwapCrashPointForTests('liveReceiptsMoved');
    await expect(importPackBytes(pack)).rejects.toThrow(/simulated crash/);
    // A settle that stopped after moving the incoming receipts in, before
    // its cleanup: the same as a crash at incomingReceiptsIn.
    await fs.rename(path.join(dir, 'attachments.incoming'), path.join(dir, 'attachments'));
    _setSwapCrashPointForTests(null);
    _resetServerDbForTests();
    expect(await liveName()).toEqual(['New']);
    expect(await liveReceipts()).toEqual({ [relOf(newR).slice(12)]: newR.bytes.toString() });
    await settled();
  });
});

describe('the marker is settled before anything else', () => {
  test('a marker a failed swap left is finished before the next import backs up the live ledger', async () => {
    const { newR, pack } = await setUp();
    _setSwapCrashPointForTests('liveReceiptsMoved');
    await expect(importPackBytes(pack)).rejects.toThrow(/simulated crash/);
    _setSwapCrashPointForTests(null);
    // No reopen between: the next swap must settle the marker itself.
    const r = await importPackBytes(await packWithReceipt('Third', { entryId: '', id: 'att-3', bytes: Buffer.from('3') }));
    const out = path.join(dir, 'backup-extracted');
    await extractPack(await parsePack(new Uint8Array(await fs.readFile(r.backupPath))), out);
    expect(Object.values(await filesUnder(path.join(out, 'attachments')))).toEqual([newR.bytes.toString()]);
  });

  test('a marker with both a live attachments folder and attachments.old, before the rename: .old is removed, live kept', async () => {
    const { oldR, pack } = await setUp();
    _setSwapCrashPointForTests('markerWritten');
    await expect(importPackBytes(pack)).rejects.toThrow(/simulated crash/);
    _setSwapCrashPointForTests(null);
    await fs.mkdir(path.join(dir, 'attachments.old'), { recursive: true });
    await fs.writeFile(path.join(dir, 'attachments.old', 'stray.jpg'), 'stray');
    _resetServerDbForTests();
    expect(await liveName()).toEqual(['Old']);
    expect(await liveReceipts()).toEqual({ [relOf(oldR).slice(12)]: oldR.bytes.toString() });
    await settled();
  });

  test('after the rename with live, .old and incoming receipts all present: nothing is deleted and the open fails', async () => {
    // No swap leaves this; settling it would have to drop one set of receipts.
    const { pack } = await setUp();
    _setSwapCrashPointForTests('liveReceiptsMoved');
    await expect(importPackBytes(pack)).rejects.toThrow(/simulated crash/);
    _setSwapCrashPointForTests(null);
    await fs.mkdir(path.join(dir, 'attachments', 'e-x'), { recursive: true });
    await fs.writeFile(path.join(dir, 'attachments', 'e-x', 'x.jpg'), 'a third set');
    const before = {
      live: await filesUnder(path.join(dir, 'attachments')),
      old: await filesUnder(path.join(dir, 'attachments.old')),
      incoming: await filesUnder(path.join(dir, 'attachments.incoming')),
    };
    _resetServerDbForTests();
    await expect(getServerDb()).rejects.toThrow(/can't tell which receipts/);
    expect({
      live: await filesUnder(path.join(dir, 'attachments')),
      old: await filesUnder(path.join(dir, 'attachments.old')),
      incoming: await filesUnder(path.join(dir, 'attachments.incoming')),
    }).toEqual(before);
    expect(existsSync(path.join(dir, 'finch.swap'))).toBe(true);
  });

  test('before the rename with no live attachments folder: attachments.old is put back', async () => {
    const { oldR, pack } = await setUp();
    _setSwapCrashPointForTests('markerWritten');
    await expect(importPackBytes(pack)).rejects.toThrow(/simulated crash/);
    _setSwapCrashPointForTests(null);
    await fs.rename(path.join(dir, 'attachments'), path.join(dir, 'attachments.old'));
    _resetServerDbForTests();
    expect(await liveName()).toEqual(['Old']);
    expect(await liveReceipts()).toEqual({ [relOf(oldR).slice(12)]: oldR.bytes.toString() });
    await settled();
  });
});
