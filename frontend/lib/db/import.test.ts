import { test, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  exportDbBytes,
  importDbBytes,
  importPackBytes,
  listBackups,
  _resetServerDbForTests,
  getServerDb,
  withDb,
  withWrite,
} from './core/server';
import { seededDb } from './core/test-utils';
import { buildPack } from './core/pack';

// Each test gets its own tmp data dir so files don't bleed across tests.

let tmpDir: string;
let originalDir: string | undefined;
let originalKeep: string | undefined;
let originalInterval: string | undefined;

beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  originalKeep = process.env.FINCH_BACKUP_KEEP;
  originalInterval = process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-import-'));
  process.env.FINCH_DB_DIR = tmpDir;
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  _resetServerDbForTests();
});

afterEach(async () => {
  _resetServerDbForTests();
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  if (originalKeep === undefined) delete process.env.FINCH_BACKUP_KEEP;
  else process.env.FINCH_BACKUP_KEEP = originalKeep;
  if (originalInterval === undefined) delete process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  else process.env.FINCH_BACKUP_MIN_INTERVAL_MS = originalInterval;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('an import of a non-SQLite file is refused with a clear reason', async () => {
  await expect(importDbBytes(new Uint8Array(Buffer.from('not a sqlite file')))).rejects.toThrow(/SQLite/i);
});

test('round-trip: export then import on a fresh process restores identical state', async () => {
  // Boot, get a row count and a known mutation, export.
  await getServerDb();
  const { bytes: stamped } = await exportDbBytes();
  expect(Buffer.from(stamped.subarray(0, 15)).toString('latin1')).toBe('SQLite format 3');

  // Throw away the live DB and force-restore from the bytes.
  _resetServerDbForTests();
  const result = await importDbBytes(stamped);
  expect(result.ok).toBe(true);
  expect(result.metadata.appName).toBe('finch');
  // The auto-backup snapshot lives in the same dir.
  expect(result.backupPath.startsWith(tmpDir)).toBe(true);

  // The reopened DB has the same row counts the export stamped.
  // §2: entries replaces transactions; CANONICAL_TABLES uses 'entries'.
  const db = await getServerDb();
  const [{ n }] = await db.exec('SELECT COUNT(*) AS n FROM entries');
  expect(Number(n)).toBe(result.metadata.rowCounts?.entries ?? -1);
});

test('a read that arrives mid-import never reopens the old file', async () => {
  // Regression: the import closes the live connection, then awaits the sidecar
  // removal + write + rename. A getServerDb() in that gap used to reopen the
  // OLD file and cache it; the rename then swapped the file out from under that
  // connection, so every later write went to a deleted inode (and its WAL got
  // paired with the new file → corruption).
  await getServerDb();
  const { bytes } = await exportDbBytes();

  let stop = false;
  const hammer = (async () => {
    while (!stop) {
      await withDb(async () => {}).catch(() => {});
      await getServerDb().catch(() => {}); // unlocked caller — must wait out the swap too
      await new Promise((r) => setTimeout(r, 0));
    }
  })();
  await importDbBytes(bytes);
  stop = true;
  await hammer;

  // A write after the import must land in the file that's actually on disk.
  const db = await getServerDb();
  await db.exec('CREATE TABLE import_race_probe (v TEXT)');
  await db.exec(`INSERT INTO import_race_probe (v) VALUES ('after-import')`);

  const { openDb, execFor } = await import('./core/driver');
  const fresh = await openDb(path.join(tmpDir, 'finch.sqlite3'));
  try {
    const exec = execFor(fresh);
    const rows = await exec('SELECT v FROM import_race_probe');
    expect(rows.map((r) => r.v)).toEqual(['after-import']);
    const [check] = await exec('PRAGMA integrity_check');
    expect(Object.values(check)[0]).toBe('ok');
  } finally {
    fresh.close();
  }
});

test('an export requested during an open write waits for it instead of failing', async () => {
  // Regression: reads and exports shared the one connection without the lock,
  // so an export that landed inside another request's BEGIN failed with
  // "cannot VACUUM from within a transaction".
  await getServerDb();
  let begun!: () => void;
  const inTransaction = new Promise<void>((r) => (begun = r));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const write = withWrite(async () => {
    begun();
    await gate;
  });
  await inTransaction;
  const exp = exportDbBytes();
  await new Promise((r) => setTimeout(r, 10));
  release();
  await write;
  const { bytes } = await exp;
  expect(Buffer.from(bytes.subarray(0, 15)).toString('latin1')).toBe('SQLite format 3');
});

test('importDbBytes rejects a tampered file (checksum mismatch)', async () => {
  // Export a clean file, then mutate a real row to invalidate the recorded
  // checksum without breaking the SQLite header itself.
  await getServerDb();
  const { bytes } = await exportDbBytes();
  const { openDb, execFor } = await import('./core/driver');
  // Scratch file lives in the per-test tmpDir (not shared os.tmpdir()) so it +
  // its -wal/-shm sidecars are swept by afterEach's `fs.rm(tmpDir)` even when
  // the assertion below throws — no manual unlinks, no cross-test leakage.
  const tamperPath = path.join(tmpDir, 'tamper.sqlite3');
  await fs.writeFile(tamperPath, Buffer.from(bytes));
  const driver = await openDb(tamperPath);
  try {
    const exec = execFor(driver);
    await exec("UPDATE accounts SET name = 'tampered' WHERE id = 'chk'");
    driver.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    // Precondition: the tamper must actually have changed a row. If the seed
    // ever produced a DB without account 'chk', the file would be byte-identical
    // and the import would (correctly) pass its checksum — turning this test's
    // intent into a silent false-negative. Assert loudly instead.
    const [row] = await exec("SELECT name FROM accounts WHERE id = 'chk'");
    expect(row?.name).toBe('tampered');
  } finally {
    driver.close();
  }
  const tampered = new Uint8Array(await fs.readFile(tamperPath));
  await expect(importDbBytes(tampered)).rejects.toThrow(/checksum|corrupted|tamper/i);
});

test('importDbBytes runs autoBackup before swapping', async () => {
  await getServerDb();
  expect((await listBackups()).length).toBe(0);
  const { bytes } = await exportDbBytes();
  await importDbBytes(bytes);
  const backups = await listBackups();
  expect(backups.length).toBe(1); // the autoBackup taken before the swap
});

test('importDbBytes rejects upload above FINCH_IMPORT_MAX_MB', async () => {
  process.env.FINCH_IMPORT_MAX_MB = '1'; // 1 MB cap
  // 2 MB of zero bytes — bigger than the cap, never reaches validation.
  const tooBig = new Uint8Array(2 * 1024 * 1024);
  await expect(importDbBytes(tooBig)).rejects.toThrow(/too large/i);
  delete process.env.FINCH_IMPORT_MAX_MB;
});

test('importDbBytes refuses an audit-failing DB and leaves the live DB untouched', async () => {
  // Boot the live server DB so we have a known-good file on disk to compare against.
  const liveDb = await getServerDb();
  const livePath = liveDb.file;

  // Build a separate in-memory DB with one unsealed entry — the cheapest
  // corruption the audit reliably detects. VACUUM INTO a tempfile to get
  // bytes that look like a real export.
  const tmp = path.join(
    os.tmpdir(),
    `finch-bad-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite3`,
  );
  const { exec, driver, close } = await seededDb();
  try {
    await exec(
      `INSERT INTO entries (id, ledger_id, date, kind, status, sealed, created_at, updated_at)
       VALUES ('e-bad', 'personal', '2026-06-07', 'expense', 'confirmed', 0, datetime('now'), datetime('now'))`,
    );
    await exec(
      `INSERT INTO postings (id, entry_id, account_id, amount, currency, amount_base, exchange_rate)
       VALUES ('p-bad-a', 'e-bad', 'chk', -10, 'USD', -10, 1)`,
    );
    // The file stands in for one from before the contract: it must not carry
    // objects a later contract step adds, or the baseline upgrade would see a
    // shape newer than the baseline it has to reach. The upgrade recreates it.
    await exec('DROP TRIGGER tr_post_balance');
    driver.prepare('VACUUM INTO ?').run(tmp);
    const bytes = new Uint8Array(await fs.readFile(tmp));

    // Snapshot the live DB before the import.
    const liveBefore = await fs.readFile(livePath);

    await expect(importDbBytes(bytes)).rejects.toThrow(/audit|unsealed|unbalanced/i);

    // Live DB unchanged.
    const liveAfter = await fs.readFile(livePath);
    expect(Buffer.compare(liveBefore, liveAfter)).toBe(0);
  } finally {
    close();
    await fs.unlink(tmp).catch(() => {});
    await fs.unlink(`${tmp}-wal`).catch(() => {});
    await fs.unlink(`${tmp}-shm`).catch(() => {});
  }
});

test('importPackBytes refuses an audit-failing pack, leaves the live DB untouched, and tears down the staging dir', async () => {
  // Boot the live server DB so we have a known-good file on disk to compare against.
  const liveDb = await getServerDb();
  const livePath = liveDb.file;

  // Build a separate in-memory DB with one unsealed entry, VACUUM INTO a
  // tempfile, and wrap those bytes in a real `.finch` pack via buildPack.
  // This exercises the full pack import path (parse + extract + audit),
  // not just the bare-DB one covered above.
  const dbTmp = path.join(
    os.tmpdir(),
    `finch-bad-pack-db-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite3`,
  );
  const { exec, driver, close } = await seededDb();
  let packBytes: Uint8Array;
  try {
    await exec(
      `INSERT INTO entries (id, ledger_id, date, kind, status, sealed, created_at, updated_at)
       VALUES ('e-bad', 'personal', '2026-06-07', 'expense', 'confirmed', 0, datetime('now'), datetime('now'))`,
    );
    await exec(
      `INSERT INTO postings (id, entry_id, account_id, amount, currency, amount_base, exchange_rate)
       VALUES ('p-bad-a', 'e-bad', 'chk', -10, 'USD', -10, 1)`,
    );
    // As above: a pre-contract stand-in, without the objects later steps add.
    await exec('DROP TRIGGER tr_post_balance');
    driver.prepare('VACUUM INTO ?').run(dbTmp);
    const dbBytes = new Uint8Array(await fs.readFile(dbTmp));

    const built = await buildPack({
      dbBytes,
      // Empty attachments list keeps the test small — the pack still
      // round-trips through parsePack + extractPack + the audit gate.
      attachmentFiles: [],
      meta: {
        appVersion: 'test',
        schemaVersion: '2026-06-14T00:00:00Z',
        exportedAt: '2026-06-08T00:00:00.000Z',
        rowCounts: {},
      },
    });
    packBytes = built.bytes;
  } finally {
    close();
    await fs.unlink(dbTmp).catch(() => {});
    await fs.unlink(`${dbTmp}-wal`).catch(() => {});
    await fs.unlink(`${dbTmp}-shm`).catch(() => {});
  }

  // Snapshot the live DB before the import.
  const liveBefore = await fs.readFile(livePath);

  // Snapshot any pre-existing `finch-pack-import-*` dirs so we can
  // distinguish leftover artefacts from this test's staging dir. (Other
  // tests use different prefixes — pack.test.ts uses `finch-pack-test-` etc.)
  const beforeDirs = new Set(
    (await fs.readdir(os.tmpdir(), { withFileTypes: true }))
      .filter((d) => d.isDirectory() && d.name.startsWith('finch-pack-import-'))
      .map((d) => d.name),
  );

  await expect(importPackBytes(packBytes!)).rejects.toThrow(/audit|unsealed|unbalanced/i);

  // Live DB byte-identical — audit gate must abort before any swap.
  const liveAfter = await fs.readFile(livePath);
  expect(Buffer.compare(liveBefore, liveAfter)).toBe(0);

  // Staging dir torn down. The function populates `<os.tmpdir()>/finch-pack-import-…`
  // via extractPack and should rm it on EVERY rejection path, including
  // the audit gate. Any new entry in `finch-pack-import-*` after the import
  // is a leak.
  const afterDirs = (await fs.readdir(os.tmpdir(), { withFileTypes: true }))
    .filter((d) => d.isDirectory() && d.name.startsWith('finch-pack-import-'))
    .map((d) => d.name);
  const leaked = afterDirs.filter((n) => !beforeDirs.has(n));
  expect(leaked).toEqual([]);
});

test('a new export stamps the 18-table checksum, and tampering holdings is refused', async () => {
  await getServerDb();
  const { bytes } = await exportDbBytes();
  const { openDb, execFor } = await import('./core/driver');
  const { computeChecksum, LEGACY_CHECKSUM_TABLES } = await import('./core/checksum');
  const scratch = path.join(tmpDir, 'new-format.sqlite3');
  await fs.writeFile(scratch, Buffer.from(bytes));
  const driver = await openDb(scratch);
  try {
    const exec = execFor(driver);
    const [meta] = await exec('SELECT checksum FROM db_metadata WHERE id = 1');
    expect(meta.checksum).toBe(await computeChecksum(exec));
    expect(meta.checksum).not.toBe(await computeChecksum(exec, LEGACY_CHECKSUM_TABLES));
    await exec("UPDATE holdings SET shares = shares + 1 WHERE id = 'h-vti'");
    driver.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    driver.close();
  }
  await expect(importDbBytes(new Uint8Array(await fs.readFile(scratch)))).rejects.toThrow(/checksum|corrupted|tamper/i);
});

test('an old-format pack whose checksum covers only the 15 old tables is still accepted', async () => {
  // A fixed fixture DB with the literal pre-#1018 15-table digest pinned in
  // metadata.test.ts's known-answer test — not recomputed with the code under
  // test, so a typo in LEGACY_CHECKSUM_TABLES cannot hide here.
  const era = path.join(import.meta.dir, '../../../contract/fixtures/eras/web-2026-10-19.sqlite3');
  const scratch = path.join(tmpDir, 'old-format.sqlite3');
  await fs.copyFile(era, scratch);
  const { openDb, execFor } = await import('./core/driver');
  const driver = await openDb(scratch);
  try {
    const exec = execFor(driver);
    await exec('UPDATE db_metadata SET checksum = ? WHERE id = 1', [
      '60eb54aaa77ae7c808467ded1314f5bf80aa9b9b1b9ed334be6c26e2d9498944',
    ]);
    driver.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    driver.close();
  }
  const dbBytes = new Uint8Array(await fs.readFile(scratch));
  const { bytes: packBytes } = await buildPack({
    dbBytes,
    attachmentFiles: [],
    meta: {
      appVersion: '0.1.0',
      schemaVersion: '2026-10-19T00:00:00Z',
      exportedAt: '2026-12-21T00:00:00Z',
      rowCounts: {},
    },
  });
  const result = await importPackBytes(packBytes);
  expect(result.ok).toBe(true);
});
