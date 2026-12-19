// The parity fixtures the web exports for the iOS tests: two exports give the
// same bytes, and the freshness check (scripts/check-fixtures.ts) tells a
// stale committed fixture from one that only differs in bytes.
import { test, expect, beforeAll, afterAll } from 'bun:test';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import JSZip from 'jszip';
import { exportFixtures, deterministic, restampSqlNow } from '@/scripts/export-fixtures';
import {
  FIXTURE_DIRS, REGENERATE_COMMAND, staleFixtures, staleReport, firstDifference,
} from '@/scripts/fixture-freshness';
import { openDb, execFor } from '@/lib/db/core/driver';
import { applySchema, SCHEMA_VERSION, MIN_READER_VERSION } from '@/lib/db/core/schema';
import { buildPack } from '@/lib/db/core/pack';

const quiet = () => {};
let scratch: string;
let exported: string;

beforeAll(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-fixture-freshness-'));
  exported = path.join(scratch, 'exported');
  await exportFixtures(exported, quiet);
});
afterAll(async () => {
  await fs.rm(scratch, { recursive: true, force: true });
});

async function listAll(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const dir of FIXTURE_DIRS) {
    for (const e of await fs.readdir(path.join(root, dir), { recursive: true, withFileTypes: true })) {
      if (e.isFile()) out.push(path.relative(root, path.join(e.parentPath, e.name)));
    }
  }
  return out.sort();
}

/** A copy of the exported tree to break. */
async function copyOfExport(name: string): Promise<string> {
  const dest = path.join(scratch, name);
  await fs.cp(exported, dest, { recursive: true });
  return dest;
}

/** Run SQL against a fixture DB on disk, then rewrite the file through
 *  VACUUM INTO (a different byte layout, as another SQLite build gives). */
async function editDb(file: string, sql: string[], pageSize?: number): Promise<void> {
  const db = await openDb(file);
  for (const s of sql) db.exec(s);
  const tmp = `${file}.rewrite`;
  if (pageSize) db.exec(`PRAGMA page_size = ${pageSize}`);
  db.prepare('VACUUM INTO ?').run(tmp);
  db.close();
  await fs.rename(tmp, file);
}

/** Rebuild a `.finch` pack around its own inner DB after `edit` has run on it. */
async function editPack(file: string, edit: (dbFile: string) => Promise<void>, exportedAt?: string): Promise<void> {
  const zip = await JSZip.loadAsync(await fs.readFile(file));
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
  const dbFile = `${file}.db.sqlite3`;
  await fs.writeFile(dbFile, await zip.file('finch.sqlite3')!.async('uint8array'));
  await edit(dbFile);
  const { bytes } = await buildPack({
    dbBytes: new Uint8Array(await fs.readFile(dbFile)),
    attachmentFiles: [],
    meta: {
      appVersion: manifest.app_version, schemaVersion: manifest.schema_version,
      exportedAt: exportedAt ?? manifest.exported_at, rowCounts: manifest.db.row_counts,
    },
    entryDate: new Date('2026-06-14T00:00:00Z'),
  });
  await fs.rm(dbFile, { force: true });
  await fs.writeFile(file, bytes);
}

const PARITY = 'ios/FinchCore/Tests/ParityTests/Fixtures';
const APP = 'ios/FinchApp/Tests/FinchAppTests/Fixtures/roundtrip';

test('two exports in a row write byte-identical files', async () => {
  const second = path.join(scratch, 'second');
  await exportFixtures(second, quiet);
  const files = await listAll(exported);
  expect(await listAll(second)).toEqual(files);
  expect(files.length).toBeGreaterThan(70);
  const differ: string[] = [];
  for (const f of files) {
    const [a, b] = await Promise.all([fs.readFile(path.join(exported, f)), fs.readFile(path.join(second, f))]);
    if (!a.equals(b)) differ.push(f);
  }
  expect(differ).toEqual([]);
});

// The byte comparison above only catches a wall-clock stamp when the two runs
// straddle a second; this one doesn't depend on timing.
test('every stamp in an exported DB is the fixed time, and every zip entry carries the fixed date', async () => {
  const fixed = new Set(['2026-06-14T00:00:00.000Z', '2026-06-14 00:00:00']);
  const files = await listAll(exported);
  const dbs: { name: string; bytes: Uint8Array }[] = [];
  for (const f of files) {
    const bytes = new Uint8Array(await fs.readFile(path.join(exported, f)));
    if (f.endsWith('.sqlite3')) dbs.push({ name: f, bytes });
    if (f.endsWith('.finch')) {
      const zip = await JSZip.loadAsync(bytes);
      for (const e of Object.values(zip.files)) expect([f, e.name, e.date.toISOString()]).toEqual([f, e.name, '2026-06-14T00:00:00.000Z']);
      dbs.push({ name: f, bytes: await zip.file('finch.sqlite3')!.async('uint8array') });
    }
  }
  // 11 audit + projection + ios-rows (#885) + 2 packs' inner DBs.
  expect(dbs.length).toBe(15);
  const stamps: string[] = [];
  for (const { name, bytes } of dbs) {
    const file = path.join(scratch, 'stamps.sqlite3');
    await fs.writeFile(file, bytes);
    const db = await openDb(file);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'").all();
    for (const { name: t } of tables as { name: string }[]) {
      for (const { name: c } of db.prepare(`PRAGMA table_info("${t}")`).all() as { name: string }[]) {
        if (!c.endsWith('_at')) continue;
        for (const r of db.prepare(`SELECT DISTINCT "${c}" AS v FROM "${t}" WHERE "${c}" IS NOT NULL`).all() as { v: string }[]) {
          stamps.push(`${name} ${t}.${c}=${r.v}`);
        }
      }
    }
    db.close();
    await fs.rm(file, { force: true });
  }
  expect(stamps.length).toBeGreaterThan(0);
  expect(stamps.filter((s) => !fixed.has(s.slice(s.indexOf('=') + 1)))).toEqual([]);
});

// A fresh ledger is stamped with this build's three versions (S2, design §3.1),
// and every fixture here IS a fresh ledger. Without the stamp the file has no
// `contract_version`, so the contract runner treats it as a ledger from before
// the contract: the baseline upgrade runs, and its shape check refuses the
// file, because it already carries the current DDL. The app could not import
// the round-trip packs at all.
test('every exported ledger is stamped with this build\'s versions', async () => {
  const files = await listAll(exported);
  const dbs: { name: string; bytes: Uint8Array }[] = [];
  for (const f of files) {
    const bytes = new Uint8Array(await fs.readFile(path.join(exported, f)));
    if (f.endsWith('.sqlite3')) dbs.push({ name: f, bytes });
    if (f.endsWith('.finch')) {
      const zip = await JSZip.loadAsync(bytes);
      dbs.push({ name: f, bytes: await zip.file('finch.sqlite3')!.async('uint8array') });
    }
  }
  expect(dbs.length).toBe(15);
  for (const { name, bytes } of dbs) {
    const file = path.join(scratch, 'stamped.sqlite3');
    await fs.writeFile(file, bytes);
    const db = await openDb(file);
    const row = db.prepare('SELECT contract_version, min_reader_version FROM db_metadata WHERE id = 1').all()[0] as
      { contract_version: string; min_reader_version: string } | undefined;
    db.close();
    await fs.rm(file, { force: true });
    expect([name, row?.contract_version, row?.min_reader_version]).toEqual([name, SCHEMA_VERSION, MIN_READER_VERSION]);
  }
});

test('an export matches itself', async () => {
  expect(await staleFixtures(exported, exported)).toEqual([]);
});

test('a hand-edited JSON fixture is stale', async () => {
  const root = await copyOfExport('edited-json');
  const f = path.join(root, PARITY, 'projection', 'projection.json');
  await fs.writeFile(f, (await fs.readFile(f, 'utf8')).replace('"Coffee"', '"Tea"'));
  const stale = await staleFixtures(root, exported);
  expect(stale.map((s) => s.path)).toEqual([`${PARITY}/projection/projection.json`]);
  expect(stale[0].why).toContain('Tea');
});

test('a fixture DB with a changed row is stale', async () => {
  const root = await copyOfExport('edited-db');
  await editDb(path.join(root, PARITY, 'audit', 'unsealed.sqlite3'), ["UPDATE categories SET name = 'Groceries' WHERE id = 'c1'"]);
  const stale = await staleFixtures(root, exported);
  expect(stale.map((s) => s.path)).toEqual([`${PARITY}/audit/unsealed.sqlite3`]);
  expect(stale[0].why).toContain('Groceries');
});

test('a fixture DB with a changed schema is stale', async () => {
  const root = await copyOfExport('edited-schema');
  await editDb(path.join(root, PARITY, 'projection', 'projection.sqlite3'), ['DROP TRIGGER tr_entry_seal']);
  expect((await staleFixtures(root, exported)).map((s) => s.path)).toEqual([`${PARITY}/projection/projection.sqlite3`]);
});

test('a fixture DB with the same rows in different bytes is NOT stale', async () => {
  const root = await copyOfExport('rewritten-db');
  const f = path.join(root, PARITY, 'projection', 'projection.sqlite3');
  const before = await fs.readFile(f);
  await editDb(f, [], 1024);
  expect((await fs.readFile(f)).equals(before)).toBe(false);
  expect(await staleFixtures(root, exported)).toEqual([]);
});

// FTS5's index tables encode the index the way the SQLite build does; merging
// its segments stands in for another build's encoding of the same rows.
test('a fixture DB whose full-text index is laid out differently is NOT stale', async () => {
  const root = await copyOfExport('reindexed-db');
  const f = path.join(root, PARITY, 'projection', 'projection.sqlite3');
  const before = await (async () => {
    const db = await openDb(f);
    const rows = db.prepare('SELECT id, hex(block) AS b FROM entries_fts_data ORDER BY id').all();
    db.close();
    return JSON.stringify(rows);
  })();
  await editDb(f, ["INSERT INTO entries_fts(entries_fts) VALUES('optimize')"]);
  const db = await openDb(f);
  const after = JSON.stringify(db.prepare('SELECT id, hex(block) AS b FROM entries_fts_data ORDER BY id').all());
  db.close();
  expect(after).not.toBe(before);
  expect(await staleFixtures(root, exported)).toEqual([]);
});

test('a .finch whose inner DB changed is stale', async () => {
  const root = await copyOfExport('edited-pack');
  await editPack(path.join(root, APP, 'sample.finch'), (db) => editDb(db, ["UPDATE ledgers SET name = 'Household' WHERE id = 'l1'"]));
  const stale = await staleFixtures(root, exported);
  expect(stale.map((s) => s.path)).toEqual([`${APP}/sample.finch`]);
  expect(stale[0].why).toContain('Household');
});

test('a .finch whose manifest changed is stale', async () => {
  const root = await copyOfExport('edited-manifest');
  await editPack(path.join(root, APP, 'dirty.finch'), async () => {}, '2027-01-01T00:00:00Z');
  expect((await staleFixtures(root, exported)).map((s) => s.path)).toEqual([`${APP}/dirty.finch`]);
});

test('a .finch with the same content in different DB bytes is NOT stale', async () => {
  // The manifest's db sha256 + byte_size change with the bytes; neither counts.
  const root = await copyOfExport('rewritten-pack');
  const f = path.join(root, APP, 'sample.finch');
  const before = await fs.readFile(f);
  await editPack(f, (db) => editDb(db, [], 1024));
  expect((await fs.readFile(f)).equals(before)).toBe(false);
  expect(await staleFixtures(root, exported)).toEqual([]);
});

test('a missing fixture and an extra one are both stale', async () => {
  const root = await copyOfExport('missing-and-extra');
  await fs.rm(path.join(root, PARITY, 'audit', 'kind-shape__corrupt.json'));
  await fs.writeFile(path.join(root, PARITY, 'audit', 'retired__corrupt.json'), '{}\n');
  const stale = await staleFixtures(root, exported);
  expect(stale).toEqual([
    { path: `${PARITY}/audit/kind-shape__corrupt.json`, why: 'exported but not committed' },
    { path: `${PARITY}/audit/retired__corrupt.json`, why: 'committed but no longer exported' },
  ]);
});

test('the report lists each stale file and the command that regenerates them', () => {
  const report = staleReport([
    { path: `${PARITY}/a.json`, why: 'line 2: …' },
    { path: `${APP}/sample.finch`, why: 'line 9: …' },
  ]);
  expect(report).toContain('2 parity fixtures out of date');
  expect(report).toContain(`${PARITY}/a.json`);
  expect(report).toContain(`${APP}/sample.finch`);
  expect(report).toContain(REGENERATE_COMMAND);
});

// A pack whose manifest no longer describes its DB is one iOS refuses
// (Pack.swift's shaMismatch), so it must not pass as fresh.
test('a .finch whose inner DB was rewritten under the old manifest is stale', async () => {
  const root = await copyOfExport('stale-manifest');
  const f = path.join(root, APP, 'sample.finch');
  const zip = await JSZip.loadAsync(await fs.readFile(f));
  const dbFile = `${f}.db.sqlite3`;
  await fs.writeFile(dbFile, await zip.file('finch.sqlite3')!.async('uint8array'));
  await editDb(dbFile, [], 1024); // same rows, different bytes
  const repacked = new JSZip();
  for (const name of Object.keys(zip.files)) {
    const bytes = name === 'finch.sqlite3' ? await fs.readFile(dbFile) : await zip.files[name].async('uint8array');
    repacked.file(name, bytes, { compression: 'DEFLATE', date: new Date('2026-06-14T00:00:00Z') });
  }
  await fs.writeFile(f, await repacked.generateAsync({ type: 'uint8array' }));
  await fs.rm(dbFile, { force: true });
  const stale = await staleFixtures(root, exported);
  expect(stale.map((s) => s.path)).toEqual([`${APP}/sample.finch`]);
  expect(stale[0].why).toContain('matches its DB: false');
});

test('the failure message shows where a long line differs, not just its start', () => {
  const head = 'x'.repeat(400);
  const why = firstDifference(`a\n${head}|committed-end\n`, `a\n${head}|exported-end\n`);
  expect(why).toContain('line 2');
  expect(why).toContain('committed-end');
  expect(why).toContain('exported-end');
  expect(why).toContain('…');
  expect(why.length).toBeLessThan(400);
  // A short line is shown whole, with no ellipsis.
  expect(firstDifference('one\ntwo\n', 'one\nTWO\n')).toBe('line 2: committed "two", fresh export "TWO"');
});

// Only stamps written by "now" are restamped; a data timestamp the fixture
// sets on purpose, even one in datetime('now')'s shape, is kept.
test('restampSqlNow keeps a deliberate past timestamp and fixes the ones from now', async () => {
  const kept = await deterministic(async () => {
    const driver = await openDb(':memory:');
    const x = execFor(driver);
    await applySchema(x);
    await x("INSERT INTO ledgers (id,name,base_currency,is_default,created_at,updated_at) VALUES ('l1','l1','SGD',0,datetime('now'),datetime('now'))");
    await x(`INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,last_reconciled_at,created_at,updated_at)
             VALUES ('a1','l1','a1','savings','SGD',0,0,1,1,'2026-05-31 09:15:00',datetime('now'),datetime('now'))`);
    await restampSqlNow(x);
    const rows = await x('SELECT last_reconciled_at, created_at, updated_at FROM accounts');
    driver.close();
    return rows[0];
  });
  expect(kept).toEqual({ last_reconciled_at: '2026-05-31 09:15:00', created_at: '2026-06-14 00:00:00', updated_at: '2026-06-14 00:00:00' });
});

test('restampSqlNow refuses to run outside a deterministic builder', async () => {
  const driver = await openDb(':memory:');
  await expect(restampSqlNow(execFor(driver))).rejects.toThrow(/deterministic/);
  driver.close();
});

/** Rewrite one field of a pack's manifest `db` block, leaving the DB alone. */
async function tamperManifest(file: string, field: 'sha256' | 'byte_size', value: unknown): Promise<void> {
  const zip = await JSZip.loadAsync(await fs.readFile(file));
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
  manifest.db[field] = value;
  const repacked = new JSZip();
  for (const name of Object.keys(zip.files)) {
    const bytes = name === 'manifest.json' ? JSON.stringify(manifest, null, 2) : await zip.files[name].async('uint8array');
    repacked.file(name, bytes, { compression: 'DEFLATE', date: new Date('2026-06-14T00:00:00Z') });
  }
  await fs.writeFile(file, await repacked.generateAsync({ type: 'uint8array' }));
}

test('a .finch whose manifest sha256 alone is wrong is stale', async () => {
  const root = await copyOfExport('wrong-sha');
  await tamperManifest(path.join(root, APP, 'sample.finch'), 'sha256', '0'.repeat(64));
  const stale = await staleFixtures(root, exported);
  expect(stale.map((s) => s.path)).toEqual([`${APP}/sample.finch`]);
  expect(stale[0].why).toContain('db.sha256 matches its DB: false');
});

test('a .finch whose manifest byte_size alone is wrong is stale', async () => {
  const root = await copyOfExport('wrong-size');
  await tamperManifest(path.join(root, APP, 'dirty.finch'), 'byte_size', 1);
  const stale = await staleFixtures(root, exported);
  expect(stale.map((s) => s.path)).toEqual([`${APP}/dirty.finch`]);
  expect(stale[0].why).toContain('db.byte_size matches its DB: false');
});

// The window has an upper bound too: a deliberate future value in
// datetime('now')'s shape would otherwise be overwritten until its date came.
test('restampSqlNow keeps a deliberate future timestamp', async () => {
  const kept = await deterministic(async () => {
    const driver = await openDb(':memory:');
    const x = execFor(driver);
    await applySchema(x);
    await x("INSERT INTO ledgers (id,name,base_currency,is_default,created_at,updated_at) VALUES ('l1','l1','SGD',0,datetime('now'),datetime('now'))");
    await x(`INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,archived_at,created_at,updated_at)
             VALUES ('a1','l1','a1','savings','SGD',0,0,0,1,'2099-01-01 00:00:00',datetime('now'),datetime('now'))`);
    await restampSqlNow(x);
    const rows = await x('SELECT archived_at, updated_at FROM accounts');
    driver.close();
    return rows[0];
  });
  expect(kept).toEqual({ archived_at: '2099-01-01 00:00:00', updated_at: '2026-06-14 00:00:00' });
});
