// frontend/scripts/make-probe-fixtures.ts — write the version-probe fixtures
// both engines classify (plans/2026-12-15-contract-and-versions-design.md
// §2.1, §11 item 2).
//
// Each file is the contract's baseline (contract/baseline.sql: the shape every
// ledger had before the baseline upgrade) with its db_metadata row set to one
// case: a file at FROZEN_VERSION, one too new for any build (TOO_NEW), a
// lowered one, one from before
// double-entry, a malformed version, an inconsistent contract file, a file
// with no metadata row, and a hot journal (a write killed mid-transaction,
// with its pages spilled into the main file). Two packs: one whose database
// is empty, and a format "2" pack whose manifest names a newer reader.
//
// What each one must classify as is NOT written here: it is the hand-kept
// `expected.json` beside them, which both engines' tests compare against. Its
// answers hold for every reader from FROZEN_VERSION up to TOO_NEW, so they
// stay true as contract steps raise SCHEMA_VERSION.
//
// Rerunning rewrites every file, including the hot journal (random). The
// baseline upgrade regenerated only the three that are too new (too-new,
// newer-admitting-floor, format-2.finch), then the two lowered ones (at B),
// and kept the rest as committed.
//
// Not part of export-fixtures.ts: these aren't parity output, and the hot
// journal can't be reproduced byte for byte (its header carries a random
// nonce). The committed copies are the fixtures; nothing compares a fresh run
// with them.
//
// Run from frontend/:  bun scripts/make-probe-fixtures.ts
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Database } from 'bun:sqlite';
import { FROZEN_VERSION } from '@/lib/db/core/schema';
import { BASELINE_DDL, BASELINE_VERSION } from '@/lib/db/core/contract.generated';
import { buildPack } from '@/lib/db/core/pack';

const REPO_ROOT = path.join(import.meta.dir, '..', '..');
export const PROBE_FIXTURES = path.join(REPO_ROOT, 'ios/FinchCore/Tests/FinchCoreTests/VersionProbe');

/** One second past FROZEN_VERSION: a version for the malformed and lowered cases,
 *  whose answers don't depend on the reader. */
const FROZEN_PLUS_ONE = '2026-10-19T00:00:01Z';
/** A version no build reads: what "saved by a newer finch" means in these fixtures. */
const TOO_NEW = '2999-01-01T00:00:00Z';
const PINNED = '2026-12-15T00:00:00Z';

interface Meta {
  schema?: string;
  /** The four columns step B adds; left out, the file has none of them. */
  contract?: { contract: string | null; minReader: string | null; loweredPending?: number };
  /** No db_metadata row at all. */
  noRow?: boolean;
}

/** The baseline in a small file (512-byte pages), with its metadata row. */
function writeLedger(file: string, meta: Meta, shape?: (db: Database) => void): void {
  const db = new Database(file);
  try {
    db.exec('PRAGMA page_size = 512');
    db.exec('PRAGMA journal_mode = DELETE');
    db.exec(BASELINE_DDL);
    shape?.(db);
    if (meta.contract) {
      db.exec('ALTER TABLE db_metadata ADD COLUMN contract_version TEXT');
      db.exec('ALTER TABLE db_metadata ADD COLUMN min_reader_version TEXT');
      db.exec('ALTER TABLE db_metadata ADD COLUMN last_audit TEXT');
      db.exec('ALTER TABLE db_metadata ADD COLUMN lowered_pending INTEGER NOT NULL DEFAULT 0');
    }
    if (!meta.noRow) {
      db.prepare(
        `INSERT INTO db_metadata (id, app_name, schema_version, app_version, created_at, updated_at)
         VALUES (1, 'finch', ?, '0.0.0', ?, ?)`,
      ).run(meta.schema ?? FROZEN_VERSION, PINNED, PINNED);
    }
    if (meta.contract) {
      db.prepare('UPDATE db_metadata SET contract_version = ?, min_reader_version = ?, lowered_pending = ? WHERE id = 1')
        .run(meta.contract.contract, meta.contract.minReader, meta.contract.loweredPending ?? 0);
    }
    db.exec('VACUUM');
    // Everything into the main file: a WAL-mode fixture ships without its -wal.
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
}

/** Committed rows, then a second process that rewrites every one of them and
 *  the version inside one transaction, spills dirty pages into the main file
 *  (a 5-page cache), and is killed before it commits. Read-only, the file
 *  fails with SQLITE_READONLY_ROLLBACK (776) until something rolls it back. */
function writeHotJournal(file: string): void {
  const db = new Database(file);
  try {
    db.exec('PRAGMA journal_mode = DELETE');
    db.exec(`CREATE TABLE db_metadata (
      id INTEGER PRIMARY KEY CHECK (id = 1), app_name TEXT NOT NULL, schema_version TEXT NOT NULL,
      app_version TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    db.prepare(`INSERT INTO db_metadata VALUES (1, 'finch', ?, '0.0.0', ?, ?)`).run(FROZEN_VERSION, PINNED, PINNED);
    db.exec('CREATE TABLE committed_rows (id INTEGER PRIMARY KEY, v TEXT NOT NULL)');
    const ins = db.prepare('INSERT INTO committed_rows (v) VALUES (?)');
    db.exec('BEGIN');
    for (let i = 0; i < 2000; i++) ins.run(`committed-${i}-${'c'.repeat(40)}`);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  const child = `
    const { Database } = require('bun:sqlite');
    const db = new Database(process.argv[1]);
    db.exec('PRAGMA cache_size = 5');
    db.exec('PRAGMA cache_spill = ON');
    db.exec('BEGIN');
    db.exec("UPDATE db_metadata SET schema_version = 'uncommitted'");
    db.exec("UPDATE committed_rows SET v = 'uncommitted-' || v");
    db.exec("UPDATE committed_rows SET v = v || '-twice'");
    process.kill(process.pid, 'SIGKILL');
  `;
  const r = spawnSync(process.execPath, ['-e', child, file], { stdio: 'inherit' });
  if (r.signal !== 'SIGKILL') throw new Error(`hot journal: the writer ended with ${r.status ?? r.signal}, not killed`);
  // Without the spill the journal is cold (its header still zero) and a
  // read-only open simply reads the committed rows: not the crash case.
  const ro = new Database(file, { readonly: true });
  try {
    ro.prepare('SELECT schema_version FROM db_metadata').all();
    throw new Error('hot journal: a read-only open read the file, so the journal is not hot');
  } catch (err) {
    if ((err as { code?: string }).code !== 'SQLITE_READONLY_ROLLBACK') throw err;
  } finally {
    ro.close();
  }
}

async function main(): Promise<void> {
  const out = PROBE_FIXTURES;
  await fs.mkdir(out, { recursive: true });
  const at = (name: string) => path.join(out, name);
  // Every file this writes, and nothing else: expected.json lives here too.
  for (const f of await fs.readdir(out)) {
    if (f !== 'expected.json') await fs.rm(at(f), { force: true });
  }

  writeLedger(at('frozen.sqlite3'), {});
  writeLedger(at('too-new.sqlite3'), {
    schema: TOO_NEW,
    contract: { contract: TOO_NEW, minReader: TOO_NEW },
  });
  // Stamped by a newer finch whose step declared a floor this build meets
  // (design §3.3, Example 1b): above this build, and still admitted.
  writeLedger(at('newer-admitting-floor.sqlite3'), {
    schema: TOO_NEW,
    contract: { contract: TOO_NEW, minReader: FROZEN_VERSION },
  });
  // An older build wrote it after a newer one: the mirror is back at
  // FROZEN_VERSION, but the floor (min_reader_version) still admits it. At the
  // baseline upgrade B, a real step, so a recovery has a real shape to restore:
  // the file is that shape (the baseline plus B's four columns).
  writeLedger(at('lowered.sqlite3'), {
    schema: FROZEN_VERSION,
    contract: { contract: BASELINE_VERSION!, minReader: FROZEN_VERSION },
  });
  // A recovery from a lowered visit that hasn't finished (§2.6.2): the mirror
  // already restored, lowered_pending still set.
  writeLedger(at('lowered-pending.sqlite3'), {
    schema: BASELINE_VERSION!,
    contract: { contract: BASELINE_VERSION!, minReader: FROZEN_VERSION, loweredPending: 1 },
  });
  // `categories` without the equity `system` marker column.
  writeLedger(at('pre-double-entry.sqlite3'), { schema: '2026-06-12T00:00:00Z' }, (db) => {
    db.exec('DROP INDEX idx_cat_system');
    db.exec('ALTER TABLE categories DROP COLUMN system');
  });
  // `MAX('7', '2026-…')` is '7' (§12.4): a version that doesn't sort.
  writeLedger(at('malformed-version.sqlite3'), { schema: '7' });
  // A contract version with no floor beside it.
  writeLedger(at('inconsistent.sqlite3'), {
    schema: FROZEN_PLUS_ONE,
    contract: { contract: FROZEN_PLUS_ONE, minReader: null },
  });
  // A floor with no contract version beside it.
  writeLedger(at('floor-without-contract.sqlite3'), {
    schema: FROZEN_VERSION,
    contract: { contract: null, minReader: FROZEN_PLUS_ONE },
  });
  // A floor above the contract version: no step can need a newer reader than itself.
  writeLedger(at('floor-above-contract.sqlite3'), {
    schema: FROZEN_PLUS_ONE,
    contract: { contract: FROZEN_PLUS_ONE, minReader: '2026-10-19T00:00:02Z' },
  });
  writeLedger(at('no-metadata.sqlite3'), { noRow: true });
  // A WAL-mode ledger closed cleanly, with no -wal or -shm beside it: every
  // exported pack's database, and a web ledger better-sqlite3 closed. Apple's
  // SQLite can't open it read-only (SQLITE_CANTOPEN) until something has made
  // its sidecars, which is the recovery open.
  writeLedger(at('wal-no-sidecars.sqlite3'), {}, (db) => db.exec('PRAGMA journal_mode = WAL'));
  for (const sfx of ['-wal', '-shm']) await fs.rm(at('wal-no-sidecars.sqlite3') + sfx, { force: true });
  writeHotJournal(at('hot-journal.sqlite3'));

  const entryDate = new Date(PINNED);
  const meta = { appVersion: '0.0.0', schemaVersion: FROZEN_VERSION, exportedAt: PINNED, rowCounts: {} };
  const empty = await buildPack({ dbBytes: new Uint8Array(0), attachmentFiles: [], meta, entryDate });
  await fs.writeFile(at('empty.finch'), empty.bytes);
  const two = await buildPack({
    dbBytes: new Uint8Array(await fs.readFile(at('frozen.sqlite3'))),
    attachmentFiles: [],
    meta: { ...meta, minReaderVersion: TOO_NEW, packFormatVersion: '2' },
    entryDate,
  });
  await fs.writeFile(at('format-2.finch'), two.bytes);

  for (const f of (await fs.readdir(out)).sort()) {
    const st = await fs.stat(at(f));
    console.log(`${f}  ${st.size} bytes`);
  }
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
