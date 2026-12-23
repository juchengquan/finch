import { test, expect, beforeEach, afterEach, describe } from 'bun:test';
import { Database } from 'bun:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { migrate, FROZEN_VERSION, SCHEMA_VERSION, MIN_READER_VERSION } from './core/schema';
import { freshDb } from './core/test-utils';
import { getServerDb, withWrite, exportPackBytes, _resetServerDbForTests } from './core/server';
import { parsePack, extractPack } from './core/pack';
import { packFormatFor } from './core/version-probe';
import { readExportVersions } from './queries/metadata';
import type { Exec } from './core/repo';

// Stamping (plans/2026-12-15-contract-and-versions-design.md §3.1-§3.2):
// versions only ever go up. Nothing but a completed step or a fresh file
// writes them; the frozen list stamps FROZEN_VERSION once, at its end, as a
// MAX; and an export copies them from the database, never from the app.

const NEWER = '2027-02-01T00:00:00Z';

const versions = async (exec: Exec) =>
  (await exec('SELECT * FROM db_metadata WHERE id = 1'))[0] as Record<string, unknown>;

/** Make a fresh ledger stand in for one from before the contract: no
 *  contract_version or floor, and the given schema_version. Its shape is the
 *  contract's, which no frozen step due on it minds. */
async function preContract(exec: Exec, schemaVersion: string): Promise<void> {
  await exec('UPDATE db_metadata SET contract_version = NULL, min_reader_version = NULL, schema_version = ? WHERE id = 1', [
    schemaVersion,
  ]);
}

describe('migrate never lowers a version (S3)', () => {
  test('a file stamped above this build keeps its schema_version', async () => {
    const { exec } = await freshDb();
    await migrate(exec, { fresh: true });
    await exec('UPDATE db_metadata SET schema_version = ? WHERE id = 1', [NEWER]);
    await migrate(exec, { fresh: false });
    expect((await versions(exec)).schema_version).toBe(NEWER);
  });

  test('and leaves contract_version and min_reader_version alone', async () => {
    const { exec } = await freshDb();
    await migrate(exec, { fresh: true });
    await exec(
      'UPDATE db_metadata SET schema_version = ?, contract_version = ?, min_reader_version = ? WHERE id = 1',
      [NEWER, NEWER, FROZEN_VERSION],
    );
    await migrate(exec, { fresh: false });
    const v = await versions(exec);
    expect([v.schema_version, v.contract_version, v.min_reader_version]).toEqual([NEWER, NEWER, FROZEN_VERSION]);
  });

  test('the frozen list still records which app last opened a file from before the contract', async () => {
    const { exec } = await freshDb();
    await migrate(exec, { fresh: true });
    await preContract(exec, FROZEN_VERSION);
    await exec("UPDATE db_metadata SET app_version = 'old', updated_at = 'old' WHERE id = 1");
    await migrate(exec, { fresh: false });
    const v = await versions(exec);
    expect(v.app_version).not.toBe('old');
    expect(v.updated_at).not.toBe('old');
  });
});

describe('the frozen list stamps FROZEN_VERSION once', () => {
  test('a file below it is raised to it', async () => {
    const { exec } = await freshDb();
    await migrate(exec, { fresh: true });
    await preContract(exec, '2026-08-12T01:00:00Z');
    await migrate(exec, { fresh: false });
    expect((await versions(exec)).schema_version).toBe(FROZEN_VERSION);
  });

  test('the stamp is at the end of the list, not only its newest step\'s', async () => {
    // Today's newest frozen step IS FROZEN_VERSION, so its own stamp hides the
    // end stamp; a list that stops short of it shows which one ran.
    const { exec } = await freshDb();
    await migrate(exec, { fresh: true });
    await preContract(exec, '2000-01-01T00:00:00Z');
    await migrate(exec, { fresh: false }, { '2000-01-02T00:00:00Z': ['CREATE TABLE step_one (id TEXT)'] });
    expect((await versions(exec)).schema_version).toBe(FROZEN_VERSION);
  });

  test('a file without a metadata row gets one, at FROZEN_VERSION', async () => {
    const { exec } = await freshDb();
    await migrate(exec, { fresh: true });
    await exec('DELETE FROM db_metadata');
    await migrate(exec, { fresh: false });
    const v = await versions(exec);
    expect(v.schema_version).toBe(FROZEN_VERSION);
    expect(v.app_name).toBe('finch');
  });

  test('a fresh file is stamped at this build\'s versions, all three (S2)', async () => {
    const { exec } = await freshDb();
    await migrate(exec, { fresh: true });
    const v = await versions(exec);
    expect([v.schema_version, v.contract_version, v.min_reader_version]).toEqual([SCHEMA_VERSION, SCHEMA_VERSION, MIN_READER_VERSION]);
  });
});

describe('the frozen list runs only before any contract step (§3.2 item 3)', () => {
  test('a file with a contract_version never goes through it, however low its schema_version', async () => {
    const { exec } = await freshDb();
    await migrate(exec, { fresh: true });
    // An older build re-stamped the mirror (§2.6): nothing new decides from it.
    await exec("UPDATE db_metadata SET schema_version = '2000-01-01T00:00:00Z' WHERE id = 1");
    await migrate(exec, { fresh: false }, { '2000-01-02T00:00:00Z': ['CREATE TABLE step_one (id TEXT)'] });
    expect(await exec("SELECT 1 FROM sqlite_master WHERE name = 'step_one'")).toEqual([]);
    expect((await versions(exec)).schema_version).toBe('2000-01-01T00:00:00Z');
  });

  test('the same file without a contract_version does', async () => {
    const { exec } = await freshDb();
    await migrate(exec, { fresh: true });
    await preContract(exec, '2000-01-01T00:00:00Z');
    await migrate(exec, { fresh: false }, { '2000-01-02T00:00:00Z': ['CREATE TABLE step_one (id TEXT)'] });
    expect(await exec("SELECT 1 FROM sqlite_master WHERE name = 'step_one'")).toHaveLength(1);
  });

  test('a file from before db_metadata gets the table and its row from the baseline, at FROZEN_VERSION', async () => {
    const { exec } = await freshDb();
    await exec('DROP TABLE db_metadata');
    await migrate(exec, { fresh: false }, {});
    const v = await versions(exec);
    expect([v.schema_version, v.app_name]).toEqual([FROZEN_VERSION, 'finch']);
    // The baseline's table: the contract's columns are the baseline upgrade's to add.
    expect('contract_version' in v).toBe(false);
  });
});

describe('the pack format follows the floor (§1.6)', () => {
  test('"1" for a file at or below FROZEN_VERSION, "2" above it or when it cannot be read', () => {
    const file = (floor: string) => ({
      kind: 'file' as const, schema: floor, contract: null, floor, freshVisit: false, lowered: false,
    });
    expect(packFormatFor(file(FROZEN_VERSION))).toBe('1');
    expect(packFormatFor(file(''))).toBe('1');
    expect(packFormatFor(file('2026-10-19T00:00:01Z'))).toBe('2');
    expect(packFormatFor({ kind: 'malformed', reason: 'unreadableVersion' })).toBe('2');
    expect(packFormatFor({ kind: 'preDoubleEntry' })).toBe('2');
  });
});

// S6 and S7, through the server: open, write, export.
describe('an export copies the versions from the database (S6, S7)', () => {
  let dir: string;
  let originalDir: string | undefined;
  beforeEach(async () => {
    originalDir = process.env.FINCH_DB_DIR;
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-stamping-'));
    process.env.FINCH_DB_DIR = dir;
    _resetServerDbForTests();
  });
  afterEach(async () => {
    _resetServerDbForTests();
    if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
    else process.env.FINCH_DB_DIR = originalDir;
    await fs.rm(dir, { recursive: true, force: true });
  });

  /** A ledger the server made, then restamped by hand while closed. */
  async function liveLedgerStamped(sql: string[], binds: (string | null)[][]): Promise<void> {
    await getServerDb();
    _resetServerDbForTests();
    // The reset closes asynchronously; let it finish before touching the file.
    await new Promise((r) => setTimeout(r, 10));
    const db = new Database(path.join(dir, 'finch.sqlite3'));
    try {
      sql.forEach((s, i) => db.prepare(s).run(...binds[i]));
    } finally {
      db.close();
    }
  }

  async function exported() {
    const { bytes } = await exportPackBytes();
    const parsed = await parsePack(bytes);
    const staged = await extractPack(parsed, path.join(dir, 'staged'));
    // Read-write: the copy is WAL-mode with no sidecars, which Apple's SQLite
    // can't open read-only (the probe's recovery open is what handles that).
    const db = new Database(staged.dbPath);
    try {
      return { manifest: parsed.manifest, inside: db.prepare('SELECT * FROM db_metadata WHERE id = 1').get() as Record<string, unknown> };
    } finally {
      db.close();
    }
  }

  test('a file above this build, with an admitting floor: written and exported, nothing is lowered', async () => {
    await liveLedgerStamped(
      ['UPDATE db_metadata SET schema_version = ?, contract_version = ?, min_reader_version = ? WHERE id = 1'],
      [[NEWER, NEWER, FROZEN_VERSION]],
    );
    await withWrite(async (exec) => {
      await exec("UPDATE app_state SET value = value WHERE key = 'none'");
    });
    const live = await (await getServerDb()).exec('SELECT * FROM db_metadata WHERE id = 1');
    expect([live[0].schema_version, live[0].contract_version, live[0].min_reader_version])
      .toEqual([NEWER, NEWER, FROZEN_VERSION]);

    const { manifest, inside } = await exported();
    expect(manifest.schema_version).toBe(NEWER);
    expect(manifest.min_reader_version).toBe(FROZEN_VERSION);
    expect(manifest.pack_format_version).toBe('1');
    expect([inside.schema_version, inside.contract_version, inside.min_reader_version])
      .toEqual([NEWER, NEWER, FROZEN_VERSION]);
  });

  test('a new ledger exports its contract version and floor, as format "2" (§1.6: old builds refuse it)', async () => {
    await getServerDb();
    const { manifest, inside } = await exported();
    expect(manifest.schema_version).toBe(SCHEMA_VERSION);
    expect(manifest.min_reader_version).toBe(MIN_READER_VERSION);
    expect(manifest.pack_format_version).toBe('2');
    expect([inside.schema_version, inside.contract_version, inside.min_reader_version])
      .toEqual([SCHEMA_VERSION, SCHEMA_VERSION, MIN_READER_VERSION]);
  });

  test('the manifest copies the file, not the app: a file with a lower floor says so', async () => {
    await getServerDb();
    await withWrite(async (exec) => {
      await exec('UPDATE db_metadata SET min_reader_version = ? WHERE id = 1', [FROZEN_VERSION]);
    });
    const { manifest } = await exported();
    expect(manifest.min_reader_version).toBe(FROZEN_VERSION);
    expect(manifest.pack_format_version).toBe('1');
  });

  test('a lowered file (an older build put the mirror back) exports its contract version', async () => {
    await liveLedgerStamped(
      ['UPDATE db_metadata SET schema_version = ?, contract_version = ?, min_reader_version = ? WHERE id = 1'],
      [[FROZEN_VERSION, SCHEMA_VERSION, MIN_READER_VERSION]],
    );
    const { manifest } = await exported();
    expect(manifest.schema_version).toBe(SCHEMA_VERSION);
    expect(manifest.min_reader_version).toBe(MIN_READER_VERSION);
  });

  test('a file whose floor is above FROZEN_VERSION exports as format "2", with its versions', async () => {
    // The versions an export copies are read from the database the same way
    // whichever build exports it.
    const { exec } = await freshDb();
    await migrate(exec, { fresh: true });
    await exec('UPDATE db_metadata SET schema_version = ?, contract_version = ?, min_reader_version = ? WHERE id = 1', [
      NEWER,
      NEWER,
      NEWER,
    ]);
    expect(await readExportVersions(exec)).toEqual({
      schemaVersion: NEWER,
      minReaderVersion: NEWER,
      packFormatVersion: '2',
    });
  });

  test('a live file whose floor is above this build is refused, and exported as it is: format "2", no claims', async () => {
    await liveLedgerStamped(
      ['UPDATE db_metadata SET schema_version = ?, contract_version = ?, min_reader_version = ? WHERE id = 1'],
      [[NEWER, NEWER, NEWER]],
    );
    const { manifest, inside } = await exported();
    expect(manifest.pack_format_version).toBe('2');
    expect(manifest.schema_version).toBe('unknown');
    expect('min_reader_version' in manifest).toBe(false);
    expect([inside.schema_version, inside.contract_version, inside.min_reader_version]).toEqual([NEWER, NEWER, NEWER]);
  });
});
