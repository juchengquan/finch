import { test, expect, beforeEach, afterEach, describe } from 'bun:test';
import { Database } from 'bun:sqlite';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getServerDb,
  readState,
  withWrite,
  autoBackup,
  getCachedAudit,
  importDbBytes,
  importPackBytes,
  restoreBackup,
  listBackups,
  exportPackBytes,
  exportDbBytes,
  _resetServerDbForTests,
  _resetAuditCacheForTests,
  _setProbeBusyTimeoutForTests,
  _setSwapCrashPointForTests,
} from './core/server';
import { seededDb } from './core/test-utils';
import { buildPack, parsePack, extractPack } from './core/pack';
import { probe, admit, type Probe } from './core/version-probe';
import { migrate, SCHEMA_VERSION } from './core/schema';
import { ContractStepError } from './core/contract-runner';
import { openDb, execFor } from './core/driver';
import { computeChecksum } from './core/checksum';
import { LedgerRefusedError, LedgerBusyError, ImportRefusedError } from './core/refusal';

// The version checks on the web's own paths
// (plans/2026-12-15-contract-and-versions-design.md §2.2–§2.4): the live file
// is probed before open() writes anything, and every import is probed,
// checked and upgraded on one staged copy that is then swapped in. Part A's
// fixtures (shared with FinchCore) are run through each path.

const FIXTURES = path.join(import.meta.dir, '..', '..', '..', 'contract/fixtures/version-probe');
const ERAS = path.join(import.meta.dir, '..', '..', '..', 'contract/fixtures/eras');

interface Expected {
  databases: Record<string, { probe: Probe; admit: ReturnType<typeof admit> }>;
  packs: Record<string, { admitWithManifest: ReturnType<typeof admit> }>;
}
const expected = JSON.parse(await fs.readFile(path.join(FIXTURES, 'expected.json'), 'utf8')) as Expected;

let dir: string;
let originalDir: string | undefined;
let originalInterval: string | undefined;
beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  originalInterval = process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-version-gates-'));
  process.env.FINCH_DB_DIR = dir;
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  _resetServerDbForTests();
  _resetAuditCacheForTests();
});
afterEach(async () => {
  _resetServerDbForTests();
  _resetAuditCacheForTests();
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  if (originalInterval === undefined) delete process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  else process.env.FINCH_BACKUP_MIN_INTERVAL_MS = originalInterval;
  await fs.chmod(dir, 0o755).catch(() => {});
  await fs.rm(dir, { recursive: true, force: true });
});

const live = () => path.join(dir, 'finch.sqlite3');

/** Put a fixture, with its sidecars, where the live ledger lives. */
async function fixtureAsLive(name: string): Promise<void> {
  for (const sfx of ['', '-journal', '-wal', '-shm']) {
    const from = path.join(FIXTURES, name + sfx);
    if (existsSync(from)) await fs.copyFile(from, live() + sfx);
  }
}

const fixtureBytes = async (name: string) => new Uint8Array(await fs.readFile(path.join(FIXTURES, name)));

/** A too-new ledger in WAL mode whose newest row is only in its -wal, as the
 *  live file: copied, with its -wal and -shm, while its writer still holds the row. */
async function tooNewWalLedgerAsLive(): Promise<void> {
  const src = path.join(dir, `walsrc-${Math.random().toString(36).slice(2)}.sqlite3`);
  await fs.copyFile(path.join(FIXTURES, 'too-new.sqlite3'), src);
  const writer = new Database(src);
  writer.exec('PRAGMA journal_mode = WAL');
  writer.exec('PRAGMA wal_autocheckpoint = 0');
  writer.exec("CREATE TABLE only_in_wal (v TEXT); INSERT INTO only_in_wal VALUES ('newest')");
  for (const sfx of ['', '-wal', '-shm']) await fs.copyFile(src + sfx, live() + sfx);
  writer.close();
  for (const sfx of ['', '-wal', '-shm']) await fs.rm(src + sfx, { force: true });
}

/** The live file's bytes and which sidecars sit beside it. */
async function liveSnapshot(): Promise<{ bytes: Buffer; sidecars: string[] }> {
  return {
    bytes: await fs.readFile(live()),
    sidecars: ['-journal', '-wal', '-shm'].filter((s) => existsSync(live() + s)),
  };
}

const REFUSED_CODE: Record<string, string> = {
  needsNewerApp: 'error.ledgerRefused.needsNewerApp',
  unreadableVersion: 'error.ledgerRefused.unreadable',
  predatesDoubleEntry: 'error.ledgerRefused.predatesDoubleEntry',
};
const IMPORT_REFUSED_CODE: Record<string, string> = {
  needsNewerApp: 'error.importRefused.needsNewerApp',
  unreadableVersion: 'error.importRefused.unreadable',
  predatesDoubleEntry: 'error.importRefused.predatesDoubleEntry',
  noLedger: 'error.importRefused.noLedger',
};

const refusedFixtures = Object.entries(expected.databases).filter(([, w]) => 'refuse' in w.admit);
const admittedFixtures = Object.entries(expected.databases).filter(([, w]) => 'admit' in w.admit);

test('the fixtures cover both answers', () => {
  expect(refusedFixtures.length).toBeGreaterThan(0);
  expect(admittedFixtures.length).toBeGreaterThan(0);
});

/** A seeded ledger, every ledger named `marker`, as one self-contained file's bytes. */
async function ledgerBytes(marker: string): Promise<Uint8Array> {
  const file = path.join(dir, `src-${Math.random().toString(36).slice(2)}.sqlite3`);
  const { exec, driver, close } = await seededDb();
  try {
    await exec('UPDATE ledgers SET name = ?', [marker]);
    await migrate(exec, { fresh: true }); // the metadata row every ledger has
    driver.prepare('VACUUM INTO ?').run(file);
    return new Uint8Array(await fs.readFile(file));
  } finally {
    close();
    for (const sfx of ['', '-wal', '-shm']) await fs.unlink(file + sfx).catch(() => {});
  }
}

async function packOf(dbBytes: Uint8Array): Promise<Uint8Array> {
  const built = await buildPack({
    dbBytes,
    attachmentFiles: [],
    meta: { appVersion: 'test', schemaVersion: 'unknown', exportedAt: '2026-12-15T00:00:00Z', rowCounts: {} },
  });
  return built.bytes;
}

/** Staging folders this process left in the temp folder. */
async function stagingLeftovers(before: Set<string>): Promise<string[]> {
  return (await fs.readdir(os.tmpdir())).filter((n) => n.startsWith('finch-import-') && !before.has(n));
}
const stagingNow = async () => new Set((await fs.readdir(os.tmpdir())).filter((n) => n.startsWith('finch-import-')));

describe('open: a live file is probed before anything writes to it', () => {
  for (const [name, want] of refusedFixtures) {
    test(`${name}: refused, and its bytes are unchanged`, async () => {
      await fixtureAsLive(name);
      const before = await liveSnapshot();
      const err = await getServerDb().then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(LedgerRefusedError);
      const refusal = want.admit as { refuse: string };
      expect((err as LedgerRefusedError).code).toBe(REFUSED_CODE[refusal.refuse]);
      expect((err as LedgerRefusedError).status).toBe(409);
      expect(await liveSnapshot()).toEqual(before);
    });
  }

  // The hot journal's file is a toy, not a ledger: db_metadata and one table of
  // rows. The probe's recovery open admits it; the baseline upgrade then
  // refuses the table it doesn't know, and rolls back (design §6.5, §6.8).
  for (const [name] of admittedFixtures.filter(([n]) => n !== 'hot-journal.sqlite3')) {
    test(`${name}: admitted, and opens`, async () => {
      await fixtureAsLive(name);
      const db = await getServerDb();
      const [row] = await db.exec('SELECT app_name FROM db_metadata WHERE id = 1');
      expect(row?.app_name).toBe('finch');
    });
  }

  test('hot-journal.sqlite3: admitted (its journal rolled back), then the upgrade refuses its unknown table and changes nothing', async () => {
    await fixtureAsLive('hot-journal.sqlite3');
    const err = await getServerDb().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ContractStepError);
    expect(String((err as Error).message)).toContain('unknown table committed_rows');
    const db = new Database(live(), { readonly: true });
    try {
      // Only the committed rows: the crash's are gone, and the failed step left nothing.
      expect(db.prepare("SELECT COUNT(*) AS n FROM committed_rows WHERE v LIKE 'committed-%' AND v NOT LIKE '%-twice'").get()).toEqual({ n: 2000 });
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'entries'").all()).toEqual([]);
      expect(db.prepare('SELECT schema_version FROM db_metadata').get()).toEqual({ schema_version: '2026-10-19T00:00:00Z' });
    } finally {
      db.close();
    }
  });

  test('a too-new WAL ledger with rows only in its -wal: refused, main file and -wal unchanged', async () => {
    await tooNewWalLedgerAsLive();
    const before = await liveSnapshot();
    const walBefore = await fs.readFile(`${live()}-wal`);
    expect(walBefore.length).toBeGreaterThan(0);
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    await expect(readState()).rejects.toBeInstanceOf(LedgerRefusedError);
    await exportPackBytes();
    await exportDbBytes();
    expect((await fs.readFile(live())).equals(before.bytes)).toBe(true);
    expect((await fs.readFile(`${live()}-wal`)).equals(walBefore)).toBe(true);
  });

  test('a too-new WAL ledger with no sidecars: refused, and its main file unchanged (SQLite may add an empty -wal and a -shm)', async () => {
    const src = path.join(dir, 'walsrc.sqlite3');
    await fs.copyFile(path.join(FIXTURES, 'too-new.sqlite3'), src);
    const w = new Database(src);
    w.exec('PRAGMA journal_mode = WAL');
    w.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    w.close();
    await fs.copyFile(src, live());
    const before = await fs.readFile(live());
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    expect((await fs.readFile(live())).equals(before)).toBe(true);
    const wal = await fs.stat(`${live()}-wal`).catch(() => null);
    expect(wal?.size ?? 0).toBe(0);
  });

  test('a refusal is remembered: nothing reopens the file until it is replaced', async () => {
    await fixtureAsLive('too-new.sqlite3');
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    // The file changes underneath; the server still holds the refusal.
    await fs.copyFile(path.join(FIXTURES, 'frozen.sqlite3'), live());
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
  });

  test('every read and write on a refused ledger is refused, and none writes to it', async () => {
    await fixtureAsLive('too-new.sqlite3');
    const before = await liveSnapshot();
    await expect(readState()).rejects.toBeInstanceOf(LedgerRefusedError);
    await expect(withWrite(async () => {})).rejects.toBeInstanceOf(LedgerRefusedError);
    await expect(getCachedAudit()).rejects.toBeInstanceOf(LedgerRefusedError);
    // The scheduled backup, and a forced one: neither may read a ledger it
    // can't promise to read correctly.
    await expect(autoBackup()).rejects.toBeInstanceOf(LedgerRefusedError);
    await expect(autoBackup({ force: true })).rejects.toBeInstanceOf(LedgerRefusedError);
    expect(await listBackups()).toEqual([]);
    expect(await liveSnapshot()).toEqual(before);
  });

  test('a live file another connection holds is busy: refused now, and not remembered', async () => {
    await fixtureAsLive('frozen.sqlite3');
    const holder = new Database(live());
    holder.exec('BEGIN EXCLUSIVE');
    holder.exec("UPDATE db_metadata SET app_version = 'held'");
    const restore = _setProbeBusyTimeoutForTests(50);
    try {
      const err = await getServerDb().then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(LedgerBusyError);
      expect((err as LedgerBusyError).status).toBe(503);
    } finally {
      restore();
      holder.exec('ROLLBACK');
      holder.close();
    }
    await expect(getServerDb()).resolves.toBeDefined();
  });
});

describe('import: refused files leave the live ledger as it was', () => {
  for (const [name, want] of refusedFixtures) {
    test(`${name}: refused as a database file and inside a pack`, async () => {
      await getServerDb();
      const refusal = want.admit as { refuse: string };
      const before = await liveSnapshot();
      const staging = await stagingNow();
      const bytes = await fixtureBytes(name);
      for (const run of [() => importDbBytes(bytes), async () => importPackBytes(await packOf(bytes))]) {
        const err = await run().then(
          () => null,
          (e: unknown) => e,
        );
        expect(err).toBeInstanceOf(ImportRefusedError);
        expect((err as ImportRefusedError).code).toBe(IMPORT_REFUSED_CODE[refusal.refuse]);
      }
      expect((await liveSnapshot()).bytes.equals(before.bytes)).toBe(true);
      expect(await listBackups()).toEqual([]);
      expect(await stagingLeftovers(staging)).toEqual([]);
    });
  }

  for (const [name] of admittedFixtures.filter(([n]) => n !== 'hot-journal.sqlite3')) {
    test(`${name}: admitted, imported, and opens`, async () => {
      await getServerDb();
      const result = await importDbBytes(await fixtureBytes(name));
      expect(result.ok).toBe(true);
      const db = await getServerDb();
      const [row] = await db.exec('SELECT app_name FROM db_metadata WHERE id = 1');
      expect(row?.app_name).toBe('finch');
    });
  }

  for (const [name, want] of Object.entries(expected.packs)) {
    test(`${name}: the same answer through a pack import`, async () => {
      await getServerDb();
      const before = await liveSnapshot();
      const err = await importPackBytes(await fixtureBytes(name)).then(
        () => null,
        (e: unknown) => e,
      );
      const refusal = want.admitWithManifest as { refuse: string };
      expect((err as ImportRefusedError).code).toBe(IMPORT_REFUSED_CODE[refusal.refuse]);
      expect((await liveSnapshot()).bytes.equals(before.bytes)).toBe(true);
    });
  }

  test('a pack whose manifest claims a newer floor is refused before it is unpacked', async () => {
    await getServerDb();
    const staging = await stagingNow();
    const built = await buildPack({
      dbBytes: new Uint8Array(Buffer.from('never unpacked')),
      attachmentFiles: [],
      meta: {
        appVersion: 'test',
        schemaVersion: '2027-01-10T00:00:00Z',
        minReaderVersion: '2027-01-10T00:00:00Z',
        packFormatVersion: '2',
        exportedAt: '2026-12-15T00:00:00Z',
        rowCounts: {},
      },
    });
    const err = await importPackBytes(built.bytes).then(
      () => null,
      (e: unknown) => e,
    );
    expect((err as ImportRefusedError).code).toBe('error.importRefused.needsNewerApp');
    expect(await stagingLeftovers(staging)).toEqual([]);
  });

  test('a restore of a backup this build can\'t read is refused the same way', async () => {
    await getServerDb();
    const name = 'finch-2026-12-01T00-00-00Z.sqlite3.bak';
    await fs.copyFile(path.join(FIXTURES, 'too-new.sqlite3'), path.join(dir, name));
    const before = await liveSnapshot();
    const err = await restoreBackup(name).then(
      () => null,
      (e: unknown) => e,
    );
    expect((err as ImportRefusedError).code).toBe('error.importRefused.needsNewerApp');
    expect((await liveSnapshot()).bytes.equals(before.bytes)).toBe(true);
    expect((await listBackups()).map((b) => b.name)).toEqual([name]);
  });
});

describe('the staged copy', () => {
  test('the checksum is checked on the file as exported, before any upgrade', async () => {
    // A web export from before the contract (the 2026-10-19 era), with the
    // checksum its export stamped: the baseline upgrade adds entries.group_id
    // and entries.interledger_link_id, which changes SELECT * (design §2.2).
    // Taken after the upgrade, the checksum would refuse this healthy file.
    await getServerDb();
    const file = path.join(dir, 'exported.sqlite3');
    await fs.copyFile(path.join(ERAS, 'web-2026-10-19.sqlite3'), file);
    const db = await openDb(file);
    try {
      const exec = execFor(db);
      await exec('UPDATE db_metadata SET checksum = ? WHERE id = 1', [await computeChecksum(exec)]);
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      db.close();
    }
    const result = await importDbBytes(new Uint8Array(await fs.readFile(file)));
    expect(result.ok).toBe(true);
    const live = await getServerDb();
    expect((await live.exec('PRAGMA table_info(entries)')).map((c) => c.name)).toContain('group_id');
    expect(await live.exec('SELECT contract_version FROM db_metadata')).toEqual([{ contract_version: SCHEMA_VERSION }]);
  });

  test('an import whose rows are only in the staged -wal goes live with every row', async () => {
    // No metadata row: the staged upgrade inserts it, in WAL mode, so until a
    // checkpoint it is only in the staged file's -wal.
    await getServerDb();
    await importDbBytes(await fixtureBytes('no-metadata.sqlite3'));
    // The main file alone, without any sidecar: everything must be in it.
    const alone = path.join(dir, 'alone.sqlite3');
    await fs.copyFile(live(), alone);
    // Read-write: Apple's SQLite can't open a WAL file with no sidecars read-only.
    const db = new Database(alone);
    try {
      expect(db.prepare('SELECT app_name FROM db_metadata WHERE id = 1').get()).toEqual({ app_name: 'finch' });
    } finally {
      db.close();
    }
  });

  test('nothing is left beside the live file but the ledger itself', async () => {
    await getServerDb();
    const { bytes } = await exportPackBytes();
    await importPackBytes(bytes);
    const names = (await fs.readdir(dir)).filter((n) => !n.endsWith('.bak'));
    // The note says what the last backup holds (backup-note.ts); it stays beside the ledger.
    expect(names.sort()).toEqual(['attachments', 'finch.sqlite3', 'finch.sqlite3.backup.json']);
  });

  test('leftovers of a swap that stopped before touching anything live are cleared by the next one', async () => {
    await getServerDb();
    await fs.writeFile(`${live()}.incoming`, 'half a copy');
    await fs.mkdir(path.join(dir, 'attachments.incoming', 'e-old'), { recursive: true });
    await fs.writeFile(path.join(dir, 'attachments.incoming', 'e-old', 'stale.jpg'), 'from the stopped swap');
    await fs.mkdir(path.join(dir, 'attachments.old'), { recursive: true });
    await fs.writeFile(path.join(dir, 'attachments.old', 'older.jpg'), 'from the stopped swap');
    const { bytes } = await exportPackBytes();
    await importPackBytes(bytes);
    for (const n of ['finch.sqlite3.incoming', 'attachments.incoming', 'attachments.old']) {
      expect(existsSync(path.join(dir, n))).toBe(false);
    }
    // The stopped swap's receipts never reach the live folder.
    expect(existsSync(path.join(dir, 'attachments', 'e-old'))).toBe(false);
  });
});

describe('a refused live ledger is kept before it is replaced', () => {
  const RECEIPT = { rel: 'attachments/e-1/att-1.jpg', bytes: Buffer.from('a receipt of the refused ledger') };

  async function refusedLiveWithReceipt(): Promise<Buffer> {
    await fixtureAsLive('too-new.sqlite3');
    const abs = path.join(dir, ...RECEIPT.rel.split('/'));
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, RECEIPT.bytes);
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    return fs.readFile(live());
  }

  /** The one `.kept.` copy holds `original`'s rows and the receipt, as they
   *  were; and no ordinary backup was taken of the refused ledger. */
  async function expectKeptCopyOf(original: Buffer, otherBackups: string[] = []): Promise<void> {
    const backups = await listBackups();
    expect(backups.filter((b) => !b.kept).map((b) => b.name)).toEqual(otherBackups);
    const keptCopies = backups.filter((b) => b.kept);
    expect(keptCopies).toHaveLength(1);
    const [kept] = keptCopies;
    expect(kept.name).toMatch(/^finch-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z(-\d+)?\.kept\.finch\.bak$/);

    const parsed = await parsePack(new Uint8Array(await fs.readFile(kept.path)));
    // As-is: no claim about versions, and a format old builds refuse (§1.5, §1.6).
    expect(parsed.manifest.pack_format_version).toBe('2');
    expect(parsed.manifest.schema_version).toBe('unknown');
    expect(parsed.manifest.min_reader_version).toBeUndefined();
    const out = path.join(dir, 'kept-extracted');
    const extracted = await extractPack(parsed, out);
    expect(await probe(extracted.dbPath, 'import')).toEqual(
      expected.databases['too-new.sqlite3'].probe,
    );
    // The same rows as the file it was kept from.
    const orig = path.join(dir, 'orig.sqlite3');
    await fs.writeFile(orig, original);
    expect(dump(extracted.dbPath)).toEqual(dump(orig));
    const receipt = await fs.readFile(path.join(out, ...RECEIPT.rel.split('/')));
    expect(receipt.equals(RECEIPT.bytes)).toBe(true);
    await fs.rm(out, { recursive: true, force: true });
  }

  function dump(file: string): unknown {
    const db = new Database(file, { readonly: true });
    try {
      return {
        meta: db.prepare('SELECT * FROM db_metadata').all(),
        objects: db.prepare("SELECT type, name FROM sqlite_master ORDER BY type, name").all(),
      };
    } finally {
      db.close();
    }
  }

  test('an import keeps a .kept. copy as it was, then replaces the ledger', async () => {
    const original = await refusedLiveWithReceipt();
    const result = await importDbBytes(await ledgerBytes('Imported'));
    expect(result.backupPath).toMatch(/\.kept\.finch\.bak$/);
    await expectKeptCopyOf(original);
    const state = await readState();
    expect(state.ledgers.every((l) => l.name === 'Imported')).toBe(true);
  });

  test('a pack import does the same, and the kept copy holds the receipts the pack replaces', async () => {
    const original = await refusedLiveWithReceipt();
    await importPackBytes(await packOf(await ledgerBytes('Imported')));
    await expectKeptCopyOf(original);
    expect(existsSync(path.join(dir, ...RECEIPT.rel.split('/')))).toBe(false);
  });

  test('a restore does the same', async () => {
    const original = await refusedLiveWithReceipt();
    const name = 'finch-2026-12-01T00-00-00Z.finch.bak';
    await fs.writeFile(path.join(dir, name), await packOf(await ledgerBytes('Restored')));
    await fs.utimes(path.join(dir, name), new Date('2026-12-01'), new Date('2026-12-01'));
    await restoreBackup(name);
    await expectKeptCopyOf(original, [name]);
    const state = await readState();
    expect(state.ledgers.every((l) => l.name === 'Restored')).toBe(true);
  });

  test('a refused WAL ledger with rows only in its -wal: the kept copy has them, and the main file is unchanged', async () => {
    // A too-new web ledger whose server stopped before a checkpoint: its newest
    // rows are only in the -wal. Copied while the writer still holds them.
    const src = path.join(dir, 'src.sqlite3');
    await fs.copyFile(path.join(FIXTURES, 'too-new.sqlite3'), src);
    const writer = new Database(src);
    writer.exec('PRAGMA journal_mode = WAL');
    writer.exec('PRAGMA wal_autocheckpoint = 0');
    writer.exec("CREATE TABLE only_in_wal (v TEXT); INSERT INTO only_in_wal VALUES ('newest')");
    for (const sfx of ['', '-wal', '-shm']) await fs.copyFile(src + sfx, live() + sfx);
    writer.close();
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);

    await importDbBytes(await ledgerBytes('Imported'));

    const [kept] = await listBackups();
    const extracted = await extractPack(
      await parsePack(new Uint8Array(await fs.readFile(kept.path))),
      path.join(dir, 'kept-extracted'),
    );
    const db = new Database(extracted.dbPath);
    try {
      expect(db.prepare('SELECT v FROM only_in_wal').all()).toEqual([{ v: 'newest' }]);
    } finally {
      db.close();
    }
  });

  test('copies of a ledger edited since its import restore once finch can read them (no stale checksum)', async () => {
    // Import, then edit: the live db_metadata.checksum, from the export, no
    // longer matches the rows. Then a newer finch stamps the ledger.
    await getServerDb();
    await importDbBytes((await exportDbBytes()).bytes);
    const [{ checksum }] = await (await getServerDb()).exec('SELECT checksum FROM db_metadata WHERE id = 1');
    expect(checksum).toBeNull();
    await withWrite(async (exec) => {
      await exec("UPDATE ledgers SET name = 'Edited after import'");
    });
    _resetServerDbForTests();
    await new Promise((r) => setTimeout(r, 20));
    const w = new Database(live());
    // A checksum that doesn't match the rows, as a ledger imported before
    // this change carries one.
    w.prepare('UPDATE db_metadata SET checksum = ?, schema_version = ?, contract_version = ?, min_reader_version = ? WHERE id = 1')
      .run('0'.repeat(64), '2099-01-01T00:00:00Z', '2099-01-01T00:00:00Z', '2099-01-01T00:00:00Z');
    w.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    w.close();
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);

    const asIs = await exportPackBytes();
    await importDbBytes(await ledgerBytes('Replacement'));
    const [kept] = (await listBackups()).filter((b) => b.kept);

    // "After an update": lower only db_metadata, which the checksum doesn't cover.
    for (const [i, bytes] of [asIs.bytes, new Uint8Array(await fs.readFile(kept.path))].entries()) {
      const x = await extractPack(await parsePack(bytes), path.join(dir, `copy-${i}`));
      const d = new Database(x.dbPath);
      try {
        expect(d.prepare('SELECT checksum FROM db_metadata').get()).toEqual({ checksum: null });
        d.prepare('UPDATE db_metadata SET schema_version = ?, contract_version = NULL, min_reader_version = NULL').run(
          '2026-10-19T00:00:00Z',
        );
        // Lowered to a pre-contract file: the balance trigger as a later step
        // leaves it is not part of that shape. The upgrade recreates it.
        d.exec('DROP TRIGGER tr_post_balance');
        d.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } finally {
        d.close();
      }
      await importDbBytes(new Uint8Array(await fs.readFile(x.dbPath)));
      expect((await readState()).ledgers.every((l) => l.name === 'Edited after import')).toBe(true);
    }
  });

  test('a crash while writing the kept copy leaves no .kept. copy listed, and the ledger as it was', async () => {
    const original = await refusedLiveWithReceipt();
    _setSwapCrashPointForTests('keptCopyWritten');
    try {
      await expect(importDbBytes(await ledgerBytes('Imported'))).rejects.toThrow(/simulated crash/);
    } finally {
      _setSwapCrashPointForTests(null);
    }
    expect(await listBackups()).toEqual([]);
    expect((await fs.readFile(live())).equals(original)).toBe(true);
  });

  test('a refused import keeps nothing and changes nothing', async () => {
    const original = await refusedLiveWithReceipt();
    await expect(importDbBytes(await fixtureBytes('too-new.sqlite3'))).rejects.toBeInstanceOf(
      ImportRefusedError,
    );
    expect(await listBackups()).toEqual([]);
    expect((await fs.readFile(live())).equals(original)).toBe(true);
  });

  test('two in the same second keep two copies', async () => {
    await refusedLiveWithReceipt();
    await importDbBytes(await ledgerBytes('A'));
    // The ledger is now admitted; make it refused again and replace it once more.
    _resetServerDbForTests();
    await fixtureAsLive('too-new.sqlite3');
    await importDbBytes(await ledgerBytes('B'));
    const kept = (await listBackups()).filter((b) => b.kept);
    expect(kept.length).toBe(2);
    expect(new Set(kept.map((k) => k.name)).size).toBe(2);
  });
});

describe('export of a refused ledger is as-is', () => {
  test('a pack: format 2, no version claims, the database as it is, and the live file untouched', async () => {
    await fixtureAsLive('too-new.sqlite3');
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    const before = await liveSnapshot();
    const { bytes, filename } = await exportPackBytes();
    expect(filename).toMatch(/\.finch$/);
    const parsed = await parsePack(bytes);
    expect(parsed.manifest.pack_format_version).toBe('2');
    expect(parsed.manifest.schema_version).toBe('unknown');
    expect(parsed.manifest.min_reader_version).toBeUndefined();
    const extracted = await extractPack(parsed, path.join(dir, 'x'));
    expect(await probe(extracted.dbPath, 'import')).toEqual(expected.databases['too-new.sqlite3'].probe);
    expect(await liveSnapshot()).toEqual(before);
  });

  test('a WAL ledger with no sidecars, and one with rows only in its -wal: the main file is never written', async () => {
    const src = path.join(dir, 'src.sqlite3');
    await fs.copyFile(path.join(FIXTURES, 'too-new.sqlite3'), src);
    const writer = new Database(src);
    writer.exec('PRAGMA journal_mode = WAL');
    writer.exec('PRAGMA wal_autocheckpoint = 0');
    writer.exec("CREATE TABLE only_in_wal (v TEXT); INSERT INTO only_in_wal VALUES ('newest')");
    for (const sfx of ['', '-wal', '-shm']) await fs.copyFile(src + sfx, live() + sfx);
    writer.close();
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    const mainBefore = await fs.readFile(live());
    const { bytes } = await exportPackBytes();
    expect((await fs.readFile(live())).equals(mainBefore)).toBe(true);
    const extracted = await extractPack(await parsePack(bytes), path.join(dir, 'x'));
    const db = new Database(extracted.dbPath);
    try {
      expect(db.prepare('SELECT v FROM only_in_wal').all()).toEqual([{ v: 'newest' }]);
    } finally {
      db.close();
    }
  });

  test('/api/export: a busy ledger is 503', async () => {
    const { GET } = await import('@/app/api/export/route');
    await fixtureAsLive('frozen.sqlite3');
    const holder = new Database(live());
    holder.exec('BEGIN EXCLUSIVE');
    holder.exec("UPDATE db_metadata SET app_version = 'held'");
    const restore = _setProbeBusyTimeoutForTests(50);
    try {
      for (const q of ['', '?withAttachments=1']) {
        const res = await GET(new Request(`http://localhost/api/export${q}`));
        expect(res.status).toBe(503);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe('error.ledgerBusy');
      }
    } finally {
      restore();
      holder.exec('ROLLBACK');
      holder.close();
    }
  });

  test('a refused ledger another connection is writing: the export is busy, not a copy of a half-written file', async () => {
    await fixtureAsLive('too-new.sqlite3');
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    const holder = new Database(live());
    holder.exec('BEGIN EXCLUSIVE');
    holder.exec("UPDATE db_metadata SET app_version = 'held'");
    const restore = _setProbeBusyTimeoutForTests(50);
    try {
      await expect(exportPackBytes()).rejects.toBeInstanceOf(LedgerBusyError);
      await expect(exportDbBytes()).rejects.toBeInstanceOf(LedgerBusyError);
    } finally {
      restore();
      holder.exec('ROLLBACK');
      holder.close();
    }
  });

  test('a refused WAL ledger in a folder nothing can write to is still exported as it is', async () => {
    await tooNewWalLedgerAsLive();
    // Without its -shm, as a server that stopped would leave it, in a folder
    // the server can't write to: no connection to it can make one.
    await fs.rm(`${live()}-shm`);
    const before = await fs.readFile(live());
    const walBefore = await fs.readFile(`${live()}-wal`);
    await fs.chmod(dir, 0o555);
    let bytes: Uint8Array;
    try {
      await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
      bytes = (await exportPackBytes()).bytes;
    } finally {
      await fs.chmod(dir, 0o755);
    }
    expect((await fs.readFile(live())).equals(before)).toBe(true);
    expect((await fs.readFile(`${live()}-wal`)).equals(walBefore)).toBe(true);
    const x = await extractPack(await parsePack(bytes!), path.join(dir, 'ro-export'));
    const db = new Database(x.dbPath);
    try {
      expect(db.prepare('SELECT v FROM only_in_wal').all()).toEqual([{ v: 'newest' }]);
    } finally {
      db.close();
    }
  });

  test('the same ledger torn: the export fails with the original error, and makes no copy', async () => {
    await tooNewWalLedgerAsLive();
    await fs.rm(`${live()}-shm`);
    const fh = await fs.open(live(), 'r+');
    try {
      await fh.write(Buffer.alloc(8 * 1024, 0x5a), 0, 8 * 1024, 4 * 1024);
    } finally {
      await fh.close();
    }
    await fs.chmod(dir, 0o555);
    try {
      await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
      await expect(exportPackBytes()).rejects.toMatchObject({ code: 'SQLITE_CANTOPEN' });
    } finally {
      await fs.chmod(dir, 0o755);
    }
  });

  test('a refused WAL ledger SQLite cannot read in place, in a writable folder: the export fails, no lock-free copy', async () => {
    // Its -shm can't be opened, so neither can the ledger; its folder is
    // writable, so this isn't the read-only-folder case, and a copy of its
    // files taken with no lock is not exported.
    await tooNewWalLedgerAsLive();
    await fs.chmod(`${live()}-shm`, 0o000);
    try {
      await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
      await expect(exportPackBytes()).rejects.toMatchObject({ code: 'SQLITE_CANTOPEN' });
    } finally {
      await fs.chmod(`${live()}-shm`, 0o644);
    }
  });

  test("a ledger SQLite can't open in a folder that IS writable is not copied: the error stands", async () => {
    // Not a read-only folder, so no lock-free copy of its files is made.
    await fixtureAsLive('too-new.sqlite3');
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    const { cantReadInPlace } = await import('./core/as-is-copy');
    expect(await cantReadInPlace({ code: 'SQLITE_CANTOPEN', errno: 14 }, live())).toBe(false);
    expect(await cantReadInPlace({ code: 'SQLITE_READONLY_DIRECTORY', errno: 1544 }, live())).toBe(true);
    await fs.chmod(dir, 0o555);
    try {
      expect(await cantReadInPlace({ code: 'SQLITE_CANTOPEN', errno: 14 }, live())).toBe(true);
      expect(await cantReadInPlace({ code: 'SQLITE_CORRUPT', errno: 11 }, live())).toBe(false);
    } finally {
      await fs.chmod(dir, 0o755);
    }
  });

  test('a bare database: the file as it is, unstamped', async () => {
    await fixtureAsLive('too-new.sqlite3');
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    const before = await liveSnapshot();
    const { bytes } = await exportDbBytes();
    const out = path.join(dir, 'out.sqlite3');
    await fs.writeFile(out, bytes);
    expect(await probe(out, 'import')).toEqual(expected.databases['too-new.sqlite3'].probe);
    const db = new Database(out, { readonly: true });
    try {
      expect(db.prepare('SELECT exported_at, checksum FROM db_metadata').get()).toEqual({
        exported_at: null,
        checksum: null,
      });
    } finally {
      db.close();
    }
    expect(await liveSnapshot()).toEqual(before);
  });
});
