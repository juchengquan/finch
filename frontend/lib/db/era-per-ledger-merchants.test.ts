import { test, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  getServerDb,
  importDbBytes,
  importPackBytes,
  withDb,
  _resetServerDbForTests,
} from './core/server';
import { buildPack } from './core/pack';
import { SCHEMA_VERSION } from './core/schema';
import { auditLedger } from './core/entries';
import type { Exec } from './core/repo';

// The round-9 bug of the version-checks design
// (plans/2026-12-15-contract-and-versions-design.md §3.2): a web ledger made
// before 2026-07-20 still has the per-ledger `counterparties` table. Running
// today's DDL first gave `entries` the two pending_kind triggers before their
// column existed, so the 2026-07-23 rebuild's RENAME re-parsed them and failed
// ("no such column: NEW.pending_kind"), on every open and every import.
//
// The fixture comes from that era's own code (scripts/make-era-fixture.ts).
const FIXTURE = path.join(
  import.meta.dir, '..', '..', '..',
  'ios/FinchCore/Tests/FinchCoreTests/Eras/web-2026-06-14-per-ledger-merchants.sqlite3',
);

let tmpDir: string;
let originalDir: string | undefined;
let originalFile: string | undefined;
let originalInterval: string | undefined;

// The live file is `<FINCH_DB_DIR>/finch.sqlite3`, whatever an earlier test file
// left in FINCH_DB_FILE: with another name, open() finds no file at the
// fixture's path and seeds a fresh ledger instead.
beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  originalFile = process.env.FINCH_DB_FILE;
  originalInterval = process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-era-'));
  process.env.FINCH_DB_DIR = tmpDir;
  delete process.env.FINCH_DB_FILE;
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  _resetServerDbForTests();
});

afterEach(async () => {
  _resetServerDbForTests();
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  if (originalFile === undefined) delete process.env.FINCH_DB_FILE;
  else process.env.FINCH_DB_FILE = originalFile;
  if (originalInterval === undefined) delete process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  else process.env.FINCH_BACKUP_MIN_INTERVAL_MS = originalInterval;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const fixtureBytes = async () => new Uint8Array(await fs.readFile(FIXTURE));

/** Every schema object a brand-new web ledger has, by type and name. */
async function freshShape(): Promise<string[]> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-era-fresh-'));
  const prev = process.env.FINCH_DB_DIR;
  try {
    _resetServerDbForTests();
    process.env.FINCH_DB_DIR = dir;
    return await withDb(({ exec }) => shape(exec));
  } finally {
    _resetServerDbForTests();
    process.env.FINCH_DB_DIR = prev;
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const shape = async (exec: Exec) =>
  (await exec(
    "SELECT type || ' ' || name AS o FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY 1",
  )).map((r) => String(r.o));

const count = async (exec: Exec, table: string) =>
  Number((await exec(`SELECT COUNT(*) AS n FROM ${table}`))[0].n);

/** What the era file holds before any upgrade, read from a scratch copy. */
async function eraCounts(): Promise<Record<string, number>> {
  const { openDb, execFor } = await import('./core/driver');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-era-counts-'));
  try {
    const file = path.join(dir, 'era.sqlite3');
    await fs.copyFile(FIXTURE, file);
    const d = await openDb(file);
    try {
      const exec = execFor(d);
      const out: Record<string, number> = {};
      for (const t of ['ledgers', 'accounts', 'categories', 'entries', 'postings', 'counterparties']) {
        out[t] = await count(exec, t);
      }
      return out;
    } finally {
      d.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** The live ledger is the era file, upgraded: global merchants, every row kept,
 *  the shape of a fresh ledger, and a clean audit. */
async function expectUpgraded(before: Record<string, number>, fresh: string[]): Promise<void> {
  await withDb(async ({ exec }) => {
    const cols = (await exec('PRAGMA table_info(counterparties)')).map((r) => String(r.name));
    expect(cols).not.toContain('ledger_id');
    const after: Record<string, number> = {};
    for (const t of Object.keys(before)) after[t] = await count(exec, t);
    expect(after).toEqual(before); // a mismatch names its table
    // Both ledgers' "7-Eleven" survive as their own rows in the one list.
    const names = (await exec("SELECT name FROM counterparties WHERE name = '7-eleven' ORDER BY id"))
      .map((r) => String(r.name));
    expect(names).toHaveLength(2);
    expect((await exec('SELECT schema_version AS v FROM db_metadata'))[0].v).toBe(SCHEMA_VERSION);
    expect(await exec('PRAGMA foreign_key_check')).toEqual([]);
    expect((await exec('PRAGMA integrity_check'))[0].integrity_check).toBe('ok');
    expect(await shape(exec)).toEqual(fresh);
    expect(await auditLedger(exec)).toEqual([]);
  });
}

test('a 2026-06-14-era ledger with per-ledger merchants opens as the live file', async () => {
  const before = await eraCounts();
  const fresh = await freshShape();
  await fs.copyFile(FIXTURE, path.join(tmpDir, 'finch.sqlite3'));
  await getServerDb();
  await expectUpgraded(before, fresh);
});

test('a 2026-06-14-era ledger with per-ledger merchants imports as a bare .sqlite3', async () => {
  const before = await eraCounts();
  const fresh = await freshShape();
  await getServerDb();
  await importDbBytes(await fixtureBytes());
  await expectUpgraded(before, fresh);
});

test('a 2026-06-14-era ledger with per-ledger merchants imports inside a .finch pack', async () => {
  const before = await eraCounts();
  const fresh = await freshShape();
  await getServerDb();
  const { bytes } = await buildPack({
    dbBytes: await fixtureBytes(),
    attachmentFiles: [],
    meta: {
      appVersion: '0.1.0',
      schemaVersion: '2026-06-14T00:00:00Z',
      exportedAt: '2026-07-01T00:00:00Z',
      exportedFrom: { device: 'web' },
      rowCounts: {},
    },
  });
  await importPackBytes(bytes);
  await expectUpgraded(before, fresh);
});

// The SCHEMA still runs on an existing file, after the frozen list: until the
// contract's baseline step exists it is the only thing that creates objects the
// baseline added without a version bump. No MIGRATIONS entry creates this one.
test('an object the era file lacks, that no migration creates, is created after the frozen list', async () => {
  const { openDb } = await import('./core/driver');
  const live = path.join(tmpDir, 'finch.sqlite3');
  await fs.copyFile(FIXTURE, live);
  const d = await openDb(live);
  d.exec('DROP TRIGGER tr_holdings_investment_only_insert');
  d.close();
  await withDb(async ({ exec }) => {
    // The era file is what opened, not a fresh ledger (which has the trigger too).
    expect(await exec("SELECT 1 FROM ledgers WHERE id = 'era-second'")).toHaveLength(1);
    const found = await exec(
      "SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'tr_holdings_investment_only_insert'",
    );
    expect(found).toHaveLength(1);
  });
});
