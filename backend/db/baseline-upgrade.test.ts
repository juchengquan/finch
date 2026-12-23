// Contract step B, the baseline upgrade (plans/2026-12-15-contract-and-versions-design.md §6),
// on the web: its own fixture, its guards, the pragmas it needs, the behaviour of
// what it rebuilds, and every era of the corpus through the whole open path, as
// a live file and as an import (§6.7). FinchCore's BaselineUpgradeTests run the
// same cases; the per-step harness (contract-eras.test.ts) holds the two engines
// to the same bytes on every era.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDb, allOnce, type SqliteDriver } from './core/driver';
import { runContractSteps, ContractStepError, type ContractStep } from './core/contract-runner';
import { applyContractPragmas, contractCounts, fingerprint, HARNESS_INSTANCE_ID, HARNESS_NOW, shapeCheck } from './core/contract-shape';
import { contractDump } from './core/contract-dump';
import { CONTRACT_KNOWN_EXTRAS, CONTRACT_SOURCE, shapeAt } from './core/contract';
import { afterDumpFile, eraFile, eraNames, postFrozenFile, stepFixtureDump, stepFixtureFile } from './core/contract-eras';
import { BASELINE_VERSION, SCHEMA_VERSION } from './core/contract.generated';
import { getServerDb, importDbBytes, _resetServerDbForTests } from './core/server';
import { checkList } from './contract-steps/20261216T000000Z';

const B = BASELINE_VERSION!;
const ERAS = await eraNames();
const REGENERATE = 'cd frontend && bun scripts/write-contract-fixtures.ts';

/** The step's before.sql in memory, ready for the runner. */
async function before(): Promise<SqliteDriver> {
  const db = await openDb(':memory:');
  db.exec(await fs.readFile(stepFixtureFile(B, 'before.sql'), 'utf8'));
  applyContractPragmas(db);
  return db;
}

const runB = (db: SqliteDriver, steps: readonly ContractStep[] = CONTRACT_SOURCE.steps) =>
  runContractSteps(db, steps, {
    now: HARNESS_NOW,
    instanceId: HARNESS_INSTANCE_ID,
    appVersion: 'test',
    paired: CONTRACT_SOURCE.paired,
    contract: { baselineDdl: CONTRACT_SOURCE.baselineDdl, knownExtras: CONTRACT_SOURCE.knownExtras },
    upTo: B,
  });

/** B with one of its declared pragmas the wrong way round. */
const bWith = (over: Partial<ContractStep>): ContractStep[] => [{ ...CONTRACT_SOURCE.steps.find((s) => s.version === B)!, ...over }];

const one = (db: SqliteDriver, sql: string) => allOnce(db, sql)[0];

describe('step B on its own fixture', () => {
  test('gives fixture/after.dump, byte for byte (FinchCore compares against the same file)', async () => {
    const got = await stepFixtureDump(B);
    const want = await fs.readFile(stepFixtureFile(B, 'after.dump'), 'utf8');
    if (got !== want) throw new Error(`fixture/after.dump is stale or B changed:\n  ${REGENERATE}`);
  });

  test('keeps every row and every link through the two rebuilds, and gives the web the widened CHECKs', async () => {
    const db = await before();
    try {
      const counts = contractCounts(db);
      expect(await runB(db)).toEqual([B]);
      const after = contractCounts(db);
      expect({ ...after, entries_fts: 0 }).toEqual({ ...counts, entries_fts: 0 });
      expect(after.entries_fts).toBe(after.entries); // rebuilt: the stale index had lost e3
      expect(one(db, "SELECT refunded_entry_id AS r FROM entries WHERE id = 'e2'")).toEqual({ r: 'e1' });
      expect(one(db, "SELECT parent_id AS p FROM categories WHERE id = 'groceries'")).toEqual({ p: 'food' });
      expect(one(db, "SELECT pending_kind AS k FROM entries WHERE id = 'e4'")).toEqual({ k: 'due' });
      expect(checkList(String(one(db, "SELECT sql FROM sqlite_master WHERE name = 'entries'").sql), 'kind')).toContain('interledger');
      expect(checkList(String(one(db, "SELECT sql FROM sqlite_master WHERE name = 'categories'").sql), 'system')).toContain('interledger');
      expect(allOnce(db, 'PRAGMA foreign_key_check')).toEqual([]);
      expect(one(db, 'PRAGMA integrity_check')).toEqual({ integrity_check: 'ok' });
      expect(shapeCheck(fingerprint(db), await shapeAt(B), CONTRACT_KNOWN_EXTRAS).differences).toEqual([]);
      expect(one(db, 'SELECT schema_version AS s, contract_version AS c, min_reader_version AS m FROM db_metadata')).toEqual({ s: B, c: B, m: B });
    } finally {
      db.close();
    }
  });

  test('the rebuilt tables still act on their references (FKs point at the new tables, triggers fire)', async () => {
    const db = await before();
    try {
      await runB(db);
      db.exec('PRAGMA foreign_keys = ON');
      // The self-reference: deleting the refunded entry sets the refund's link to NULL.
      db.exec("UPDATE entries SET sealed = 0 WHERE id = 'e1'");
      db.exec("DELETE FROM postings WHERE entry_id = 'e1'");
      db.exec("DELETE FROM entries WHERE id = 'e1'");
      expect(one(db, "SELECT refunded_entry_id AS r FROM entries WHERE id = 'e2'")).toEqual({ r: null });
      // The cascades from entries: its tags and receipts went with it.
      expect(one(db, "SELECT COUNT(*) AS n FROM entry_tags WHERE entry_id = 'e1'")).toEqual({ n: 0 });
      expect(one(db, "SELECT COUNT(*) AS n FROM entry_attachments WHERE entry_id = 'e1'")).toEqual({ n: 0 });
      // A category's children: its child becomes top-level, its postings uncategorised.
      db.exec("DELETE FROM scheduled_splits WHERE category_id = 'food'");
      db.exec("UPDATE entries SET sealed = 0 WHERE id IN ('e4','e5')");
      db.exec("DELETE FROM categories WHERE id = 'food'");
      expect(one(db, "SELECT parent_id AS p FROM categories WHERE id = 'groceries'")).toEqual({ p: null });
      expect(one(db, "SELECT COUNT(*) AS n FROM postings WHERE entry_id = 'e4' AND account_id IS NULL AND category_id IS NULL")).toEqual({ n: 1 });
      // The converged triggers: a new pending row gets its kind, and is searchable.
      db.exec(`INSERT INTO entries (id, ledger_id, date, description, kind, status, sealed, created_at, updated_at)
               VALUES ('n1', 'L1', '1998-01-01', 'Brand new', 'expense', 'pending', 0, 'x', 'x')`);
      expect(one(db, "SELECT pending_kind AS k FROM entries WHERE id = 'n1'")).toEqual({ k: 'due' });
      expect(one(db, "SELECT id FROM entries_fts WHERE entries_fts MATCH 'Brand'")).toEqual({ id: 'n1' });
      // An interledger half is now a kind the file accepts.
      db.exec(`INSERT INTO entries (id, ledger_id, date, kind, status, sealed, interledger_link_id, created_at, updated_at)
               VALUES ('il', 'L1', '2026-02-01', 'interledger', 'confirmed', 0, 'link', 'x', 'x')`);
    } finally {
      db.close();
    }
  });

  test('a second run does nothing: the runner sees contract_version at B', async () => {
    const db = await before();
    try {
      await runB(db);
      const dump = contractDump(db);
      expect(await runB(db)).toEqual([]);
      expect(contractDump(db)).toBe(dump);
    } finally {
      db.close();
    }
  });
});

describe("step B's guards: each refusal rolls back and leaves the ledger as it was", () => {
  const refused = async (prepare: (db: SqliteDriver) => void, message: string, steps?: ContractStep[]) => {
    const db = await before();
    try {
      prepare(db);
      const dump = contractDump(db);
      const err = await runB(db, steps).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(ContractStepError);
      expect((err as ContractStepError).version).toBe(B);
      expect((err as Error).message).toContain(message);
      expect(contractDump(db)).toBe(dump);
    } finally {
      db.close();
    }
  };

  test('an unknown column in entries (the rebuild would drop it)', () =>
    refused((db) => db.exec("ALTER TABLE entries ADD COLUMN mystery TEXT DEFAULT 'kept'"), 'unknown column entries.mystery'));

  test('an unknown column in categories', () =>
    refused((db) => db.exec('ALTER TABLE categories ADD COLUMN mystery TEXT'), 'unknown column categories.mystery'));

  test('an unknown table (the shape check names it)', () =>
    refused((db) => db.exec('CREATE TABLE mystery (x)'), 'unknown table mystery'));

  test('foreign keys left ON: on this fixture SQLite itself aborts the drop (sealed postings, a RESTRICT child)', () =>
    refused(() => {}, 'FOREIGN KEY constraint failed', bWith({ foreignKeysOff: false })));

  test('foreign keys left ON on a ledger nothing protects: the drop would delete every posting; the count check refuses', () =>
    refused((db) => {
      // Nothing left to stop the cascade: no RESTRICT child, no sealed entry.
      db.exec('DELETE FROM scheduled_splits');
      db.exec('DROP TRIGGER tr_post_sealed_delete');
    }, 'count postings went from 10 to 0', bWith({ foreignKeysOff: false })));

  test('legacy ALTER left OFF: the rename fails re-parsing a posting trigger', () =>
    refused(() => {}, 'no such table: main.entries', bWith({ legacyAlterTable: false })));
});

describe('an existing ledger changes only through a contract step (§4.4)', () => {
  let dir: string;
  let originalDir: string | undefined;
  beforeEach(async () => {
    originalDir = process.env.FINCH_DB_DIR;
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-no-applyschema-'));
    process.env.FINCH_DB_DIR = dir;
    _resetServerDbForTests();
  });
  afterEach(async () => {
    _resetServerDbForTests();
    await new Promise((r) => setTimeout(r, 10));
    if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
    else process.env.FINCH_DB_DIR = originalDir;
    await fs.rm(dir, { recursive: true, force: true });
  });

  test("the new-ledger DDL never runs on an existing ledger: an object it lacks isn't quietly made", async () => {
    // From the next step on, today's DDL on a ledger with a step still to run
    // would name columns that step adds (the round-5 failure, design §2.6.2).
    const conn = await getServerDb();
    conn.driver.exec('DROP INDEX idx_cat_parent');
    conn.driver.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    _resetServerDbForTests();
    await new Promise((r) => setTimeout(r, 10));
    const reopened = await getServerDb();
    expect(await reopened.exec("SELECT name FROM sqlite_master WHERE name = 'idx_cat_parent'")).toEqual([]);
  });
});

// §6.7: every era, through the whole new open path (probe, admit, the frozen
// list, the contract runner), once as the live file and once as an import.
// After each, the ledger is exactly what the per-step harness committed for
// the web's post-frozen state: the same rows, at shapeAt(SCHEMA_VERSION).
describe('every era through the whole open path', () => {
  let dir: string;
  let originalDir: string | undefined;
  beforeEach(async () => {
    originalDir = process.env.FINCH_DB_DIR;
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-baseline-'));
    process.env.FINCH_DB_DIR = dir;
    _resetServerDbForTests();
  });
  afterEach(async () => {
    _resetServerDbForTests();
    await new Promise((r) => setTimeout(r, 10));
    if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
    else process.env.FINCH_DB_DIR = originalDir;
    await fs.rm(dir, { recursive: true, force: true });
  });

  const live = () => path.join(dir, 'finch.sqlite3');

  /** The live ledger, checked and dumped through a copy (nothing writes the live file).
   *  An import records its audit (§2.6.2 step 4): checked, then set aside for the dump. */
  async function checkedLive(era: string, imported = false): Promise<void> {
    const conn = await getServerDb();
    conn.driver.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const db = new Database(live(), { readonly: true });
    try {
      expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('SELECT contract_version AS c, schema_version AS s FROM db_metadata').get()).toEqual({ c: SCHEMA_VERSION, s: SCHEMA_VERSION });
    } finally {
      db.close();
    }
    const copy = path.join(dir, 'check.sqlite3');
    await fs.rm(copy, { force: true });
    conn.driver.prepare('VACUUM INTO ?').run(copy);
    const c = await openDb(copy);
    try {
      const lastAudit = (allOnce(c, 'SELECT last_audit AS a FROM db_metadata')[0] as { a: string | null }).a;
      if (imported) {
        expect(JSON.parse(lastAudit!)).toMatchObject({ contract_version: SCHEMA_VERSION, keys: [] });
        c.exec('UPDATE db_metadata SET last_audit = NULL');
        // An import starts a timeline of its own, with nothing to warn about (§7.1);
        // the harness's dump is the era's own, which the timeline step marked.
        expect((allOnce(c, 'SELECT history_unknown AS h, lineage AS l FROM db_metadata')[0] as { h: number; l: string })).toEqual({ h: 0, l: '{}' });
        c.exec('UPDATE db_metadata SET history_unknown = 1');
      } else {
        expect(lastAudit).toBeNull();
      }
      expect(shapeCheck(fingerprint(c), await shapeAt(SCHEMA_VERSION), CONTRACT_KNOWN_EXTRAS).differences).toEqual([]);
      // No count changed from the web's post-frozen state, the full-text index aside.
      const r = await openDb(postFrozenFile(era, 'web-post-frozen'), { readonly: true, busyTimeoutMs: 1000 });
      try {
        const want = { ...contractCounts(r), entries_fts: 0 };
        expect({ ...contractCounts(c), entries_fts: 0 }).toEqual(want);
      } finally {
        r.close();
      }
      // The open path starts the ledger on a timeline of its own (§7.1); the
      // harness's dump has its fixed id there.
      const id = String((allOnce(c, 'SELECT instance_id AS i FROM db_metadata')[0] as { i: string }).i);
      expect(id).toMatch(/^[0-9a-f-]{36}$/i);
      expect(id).not.toBe(HARNESS_INSTANCE_ID);
      c.prepare('UPDATE db_metadata SET instance_id = ?').run(HARNESS_INSTANCE_ID);
      if (contractDump(c) !== (await fs.readFile(afterDumpFile(era, 'web-post-frozen'), 'utf8'))) {
        throw new Error(`${era}: the open path's result differs from ${era}.web-post-frozen.after.dump`);
      }
    } finally {
      c.close();
    }
  }

  for (const era of ERAS) {
    test(`${era}: as the live ledger`, async () => {
      await fs.copyFile(eraFile(era), live());
      await checkedLive(era);
    });

    test(`${era}: imported`, async () => {
      await getServerDb(); // a new ledger, replaced by the import
      await importDbBytes(new Uint8Array(await fs.readFile(eraFile(era))));
      await checkedLive(era, true);
    });
  }
});
