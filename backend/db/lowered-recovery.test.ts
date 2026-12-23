// What finch does when it gets back a ledger an older finch opened in the
// meantime (plans/2026-12-15-contract-and-versions-design.md §2.6.2, §2.6.3),
// on the web's real paths: open(), the import, Upgrade anyway. Each "visit" is
// what an older build leaves: schema_version re-stamped to 2026-10-19 below the
// ledger's contract_version, and the damage its old code can do. FinchCore's
// LoweredRecoveryTests run the same cases.
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  getServerDb,
  getCachedAudit,
  importDbBytes,
  listBackups,
  takeLedgerNotice,
  upgradeAnyway,
  exportPackBytes,
  _resetServerDbForTests,
  _resetAuditCacheForTests,
} from './core/server';
import { LedgerRefusedError, ImportRefusedError } from './core/refusal';
import { _setContractSourceForTests } from './core/upgrade';
import { CONTRACT_KNOWN_EXTRAS, CONTRACT_SOURCE, shapeAt } from './core/contract';
import { contractDump } from './core/contract-dump';
import { fingerprint, shapeCheck, type ShapeSource } from './core/contract-shape';
import type { ContractStep } from './core/contract-runner';
import { openDb } from './core/driver';
import { FROZEN_VERSION, SCHEMA_VERSION } from './core/contract.generated';
import { parsePack, extractPack } from './core/pack';
import { loweredVisitDump, LOWERED_VISIT_DUMP } from './core/contract-eras';
import { lastAuditJson, recoverLiveLedger } from './core/lowered-recovery';

/** The newest step: what this build's ledgers are at. */
const CURRENT = SCHEMA_VERSION;
const NEXT = '2027-01-01T00:00:00Z';
/** A step waiting above this build's newest: what makes a hold possible (§2.6.2 step 5). */
const WAITING: ContractStep = {
  version: NEXT,
  minReaderVersion: NEXT,
  kind: 'sql',
  foreignKeysOff: false,
  legacyAlterTable: false,
  summary: 'a test step after this build\'s newest',
  sql: 'CREATE INDEX IF NOT EXISTS idx_waiting_test ON tags(color);',
};
const WITH_WAITING: ShapeSource = { ...CONTRACT_SOURCE, steps: [...CONTRACT_SOURCE.steps, WAITING] };

let dir: string;
let originalDir: string | undefined;
beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-lowered-'));
  process.env.FINCH_DB_DIR = dir;
  _resetServerDbForTests();
  _resetAuditCacheForTests();
  _setContractSourceForTests(null);
  await takeLedgerNotice();
});
afterEach(async () => {
  _setContractSourceForTests(null);
  _resetServerDbForTests();
  _resetAuditCacheForTests();
  await new Promise((r) => setTimeout(r, 10));
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  await fs.rm(dir, { recursive: true, force: true });
});

const live = () => path.join(dir, 'finch.sqlite3');

async function closeLive(): Promise<void> {
  _resetServerDbForTests();
  await new Promise((r) => setTimeout(r, 10));
}

/** Work on the closed live file directly, as an older build would. */
function onFile<T>(fn: (db: Database) => T): T {
  const db = new Database(live());
  try {
    return fn(db);
  } finally {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
  }
}

/** The shared rows of the live file (§5.3 dump), db_metadata left out. */
async function rows(file = live()): Promise<string> {
  const db = await openDb(file);
  try {
    const dump = contractDump(db).split('\n');
    const out: string[] = [];
    let skip = false;
    for (const l of dump) {
      if (l.startsWith('T ') || l.startsWith('A ') || l.startsWith('FP ')) skip = l === 'T db_metadata';
      if (!skip && !l.startsWith('FP ')) out.push(l);
    }
    return out.join('\n');
  } finally {
    db.close();
  }
}

const meta = () => onFile((db) => db.prepare('SELECT schema_version AS s, contract_version AS c, lowered_pending AS p, last_audit AS a FROM db_metadata').get() as { s: string; c: string; p: number; a: string | null });

/** A ledger this build made, then visited by an older build: the re-stamp it
 *  always does, and `damage`, what its old code did besides. */
async function visited(damage: (db: Database) => void = () => {}, opts: { lastAudit?: string[] } = {}): Promise<string> {
  await getServerDb();
  await closeLive();
  const before = await rows();
  onFile((db) => {
    if (opts.lastAudit) {
      db.prepare('UPDATE db_metadata SET last_audit = ?').run(JSON.stringify({ at: 'x', contract_version: CURRENT, keys: opts.lastAudit }));
    }
    db.exec(`UPDATE db_metadata SET schema_version = '${FROZEN_VERSION}'`);
    damage(db);
  });
  return before;
}

const timeline = () =>
  onFile((db) => db.prepare('SELECT instance_id AS i, change_count AS n, lineage AS l FROM db_metadata').get() as { i: string; n: number; l: string });

describe("the timeline after an older build's visit (§2.6.2 step 0, §7.1)", () => {
  test('is ended once per visit: not again at the next launch, and again at a second visit', async () => {
    await visited();
    const first = timeline().i;
    await getServerDb();
    await closeLive();
    const t1 = timeline();
    expect(JSON.parse(t1.l)).toEqual({ [first]: 2 ** 53 });
    expect(t1.i).not.toBe(first);
    expect(Number(t1.n)).toBe(0);
    await getServerDb();
    await closeLive();
    expect(timeline()).toEqual(t1);
    onFile((db) => db.exec(`UPDATE db_metadata SET schema_version = '${FROZEN_VERSION}'`));
    await getServerDb();
    await closeLive();
    expect(JSON.parse(timeline().l)).toEqual({ [first]: 2 ** 53, [t1.i]: 2 ** 53 });
  });
});

/** What an older web build's DDL and code can leave behind (§2.6, §12.10). */
const OLD_BUILD_DAMAGE = (db: Database) => {
  // A trigger a later step renamed, brought back: it would count every posting twice.
  db.exec(`CREATE TRIGGER tr_post_balance_old AFTER INSERT ON postings BEGIN
             UPDATE accounts SET current_balance = current_balance + NEW.amount WHERE id = NEW.account_id; END`);
  // A trigger with the right name and the wrong body.
  db.exec('DROP TRIGGER tr_entry_fts_update');
  db.exec(`CREATE TRIGGER tr_entry_fts_update AFTER UPDATE OF description ON entries BEGIN
             UPDATE entries_fts SET description = NEW.description WHERE id = NEW.id; END`);
  // An index of its own.
  db.exec('CREATE INDEX idx_old_build ON entries(date)');
  // Writes made while those weren't right: stale search and balances.
  db.exec('DELETE FROM entries_fts WHERE rowid IN (SELECT rowid FROM entries_fts LIMIT 3)');
  db.exec('UPDATE accounts SET current_balance = current_balance + 1');
};

/** A problem the audit will find: an entry left unsealed. */
const NEW_PROBLEM = (db: Database) => db.exec('UPDATE entries SET sealed = 0 WHERE id = (SELECT id FROM entries ORDER BY id LIMIT 1)');
const unsealedKey = () => onFile((db) => `unsealed:${(db.prepare('SELECT id FROM entries ORDER BY id LIMIT 1').get() as { id: string }).id}`);

describe('a live ledger an older build opened, with nothing waiting', () => {
  test('is re-converged and re-derived, opens, and finch says it checked it (Q12 a)', async () => {
    const before = await visited(OLD_BUILD_DAMAGE);
    expect(meta()).toMatchObject({ s: FROZEN_VERSION, c: CURRENT, p: 0 });
    await getServerDb();
    await closeLive();
    // Everything the visit left is gone, and every row is as it was.
    expect(await rows()).toBe(before);
    const db = await openDb(live());
    try {
      expect(shapeCheck(fingerprint(db), await shapeAt(CURRENT), CONTRACT_KNOWN_EXTRAS).differences).toEqual([]);
    } finally {
      db.close();
    }
    expect(meta()).toMatchObject({ s: CURRENT, c: CURRENT, p: 0 });
    expect(JSON.parse(meta().a!)).toMatchObject({ contract_version: CURRENT, keys: [] });
    expect(await takeLedgerNotice()).toEqual({ kind: 'olderVersionChecked', problems: 0 });
    expect(await takeLedgerNotice()).toBeNull(); // once
  });

  test('with problems, it still opens, and the notice counts them (Q12 b)', async () => {
    await visited(NEW_PROBLEM, { lastAudit: [] });
    await getServerDb();
    expect(await takeLedgerNotice()).toEqual({ kind: 'olderVersionChecked', problems: 1 });
    await closeLive();
    expect(meta()).toMatchObject({ s: CURRENT, p: 0 });
    expect(JSON.parse(meta().a!).keys).toEqual([unsealedKey()]);
  });

  test('a table it brought back is never dropped; with rows, it is a problem', async () => {
    await visited((db) => db.exec("CREATE TABLE goals (id TEXT); INSERT INTO goals VALUES ('g1')"), { lastAudit: [] });
    await getServerDb();
    expect(await takeLedgerNotice()).toEqual({ kind: 'olderVersionChecked', problems: 1 });
    await closeLive();
    expect(onFile((db) => db.prepare('SELECT COUNT(*) AS n FROM goals').get())).toEqual({ n: 1 });
    expect(JSON.parse(meta().a!).keys).toEqual(['brought-back-table:goals: 1 row']);
  });

  test("the table is in the regular audit too, so Settings lists it and its record stays (finding 2a)", async () => {
    await visited((db) => db.exec("CREATE TABLE goals (id TEXT); INSERT INTO goals VALUES ('g1')"), { lastAudit: [] });
    await getServerDb();
    const audit = await getCachedAudit();
    expect(audit.problems).toContainEqual({ code: 'brought-back-table', detail: 'goals: 1 row' });
    await closeLive();
    // The launch audit recorded it again: it is still on record.
    expect(JSON.parse(meta().a!).keys).toEqual(['brought-back-table:goals: 1 row']);
  });

  test('a second visit, now with a step waiting, does not hold over the table already on record (finding 2b)', async () => {
    await visited((db) => db.exec("CREATE TABLE goals (id TEXT); INSERT INTO goals VALUES ('g1')"), { lastAudit: [] });
    await getServerDb();
    await getCachedAudit(); // the launch audit after the first recovery
    await closeLive();
    onFile((db) => db.exec(`UPDATE db_metadata SET schema_version = '${FROZEN_VERSION}'`)); // the older build again
    _setContractSourceForTests(WITH_WAITING);
    await getServerDb();
    await closeLive();
    expect(meta()).toMatchObject({ c: NEXT, p: 0 });
  });

  test('last_audit.at is whole seconds, as FinchCore writes it (finding 4)', async () => {
    await getServerDb();
    await getCachedAudit();
    await closeLive();
    expect(JSON.parse(meta().a!).at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(JSON.parse(lastAuditJson('2027-01-01T00:00:00.123Z', CURRENT, [])).at).toBe('2027-01-01T00:00:00Z');
  });

  test('the known extras stay: the legacy transactions table and the index named on the list', async () => {
    await visited((db) => {
      db.exec('CREATE TABLE transactions (id TEXT PRIMARY KEY, account_id TEXT, date TEXT)');
      db.exec('CREATE INDEX idx_txn_account_date ON transactions(account_id, date)');
      db.exec('CREATE INDEX idx_txn_not_on_the_list ON transactions(date)');
    });
    await getServerDb();
    await closeLive();
    const left = onFile((db) => db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%txn%' OR name = 'transactions' ORDER BY name").all());
    expect(left).toEqual([{ name: 'idx_txn_account_date' }, { name: 'transactions' }]);
  });

  test('a second launch recovers nothing: the visit was acknowledged', async () => {
    await visited(OLD_BUILD_DAMAGE);
    await getServerDb();
    await takeLedgerNotice();
    await closeLive();
    const after = await rows();
    await getServerDb();
    expect(await takeLedgerNotice()).toBeNull();
    await closeLive();
    expect(await rows()).toBe(after);
  });
});

describe('with a step waiting (§2.6.2 step 5)', () => {
  beforeEach(() => _setContractSourceForTests(WITH_WAITING));

  test('only problems already on record: the step runs, and it opens', async () => {
    await visited(NEW_PROBLEM, { lastAudit: [] });
    // The problem goes on record before the visit's recovery sees it.
    onFile((db) => db.prepare('UPDATE db_metadata SET last_audit = ?').run(JSON.stringify({ keys: [`unsealed:${(db.prepare('SELECT id FROM entries ORDER BY id LIMIT 1').get() as { id: string }).id}`] })));
    await getServerDb();
    await closeLive();
    expect(meta()).toMatchObject({ s: NEXT, c: NEXT, p: 0 });
  });

  test('a ledger with no audit on record: every problem counts as old, so it opens', async () => {
    await visited(NEW_PROBLEM);
    await getServerDb();
    await closeLive();
    expect(meta()).toMatchObject({ c: NEXT, p: 0 });
  });

  test('a new problem: held, not shown, written no further, and still held at the next launch (Q12 c)', async () => {
    await visited((db) => {
      OLD_BUILD_DAMAGE(db);
      NEW_PROBLEM(db);
    }, { lastAudit: [] });
    const err = await getServerDb().then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerRefusedError);
    expect((err as LedgerRefusedError).code).toBe('error.ledgerRefused.loweredHeld');
    expect((err as LedgerRefusedError).params).toMatchObject({ count: 1 });
    await closeLive();
    // Steps 0–2 only: the mirror restored, pending, re-converged; no step, no audit on record.
    expect(meta()).toMatchObject({ s: CURRENT, c: CURRENT, p: 1 });
    expect(JSON.parse(meta().a!).keys).toEqual([]);
    expect(onFile((db) => db.prepare("SELECT name FROM sqlite_master WHERE name IN ('tr_post_balance_old', 'idx_old_build', 'idx_waiting_test')").all())).toEqual([]);
    // Every launch finds the same new problem, because nothing recorded it.
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    await closeLive();
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    expect(await takeLedgerNotice()).toBeNull();
  });

  test('the copy of a held ledger is kept on a drive without hard links too', async () => {
    await visited(NEW_PROBLEM, { lastAudit: [] });
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    const spy = spyOn(fs, 'link').mockImplementation(async () => { throw Object.assign(new Error('no links here'), { code: 'ENOTSUP' }); });
    try {
      const { keptPath } = await upgradeAnyway();
      expect((await listBackups()).find((b) => b.path === keptPath)?.kept).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  test('Upgrade anyway keeps a copy first, records the problems, runs the step, and opens', async () => {
    await visited(NEW_PROBLEM, { lastAudit: [] });
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    const { keptPath } = await upgradeAnyway();
    expect(path.basename(keptPath)).toMatch(/^finch-.*\.kept\.finch\.bak$/);
    expect((await listBackups()).find((b) => b.path === keptPath)?.kept).toBe(true);
    // The copy is the held ledger as it was: at its version, still pending.
    const x = await extractPack(await parsePack(new Uint8Array(await fs.readFile(keptPath))), path.join(dir, 'kept'));
    const k = new Database(x.dbPath);
    try {
      expect(k.prepare('SELECT contract_version AS c, lowered_pending AS p FROM db_metadata').get()).toEqual({ c: CURRENT, p: 1 });
    } finally {
      k.close();
    }
    await getServerDb();
    expect(await takeLedgerNotice()).toEqual({ kind: 'olderVersionChecked', problems: 1 });
    await closeLive();
    expect(meta()).toMatchObject({ s: NEXT, c: NEXT, p: 0 });
    expect(JSON.parse(meta().a!).keys).toEqual([unsealedKey()]);
  });

  test('a held ledger can still be exported as it is', async () => {
    await visited(NEW_PROBLEM, { lastAudit: [] });
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    const pack = await parsePack((await exportPackBytes()).bytes);
    expect(pack.manifest.schema_version).toBe('unknown');
  });

  test('a second visit after a held recovery is acknowledged again, and still held', async () => {
    await visited(NEW_PROBLEM, { lastAudit: [] });
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    await closeLive();
    onFile((db) => db.exec(`UPDATE db_metadata SET schema_version = '${FROZEN_VERSION}'`)); // the older build again
    await expect(getServerDb()).rejects.toBeInstanceOf(LedgerRefusedError);
    await closeLive();
    expect(meta()).toMatchObject({ s: CURRENT, p: 1 });
  });

  test('Upgrade anyway is refused on a ledger that is not held', async () => {
    await getServerDb();
    await expect(upgradeAnyway()).rejects.toMatchObject({ code: 'error.upgradeAnyway.notHeld' });
  });
});

describe('the skip case: last upgraded by a finch newer than this one (Example 4b, Q12 d)', () => {
  const TOO_NEW = '2999-01-01T00:00:00Z';

  test("recoverLiveLedger's own guard: tooNew, and the file's bytes unchanged (finding 3)", async () => {
    await getServerDb();
    await closeLive();
    onFile((db) => {
      db.prepare('UPDATE db_metadata SET schema_version = ?, contract_version = ?, min_reader_version = ?').run(FROZEN_VERSION, TOO_NEW, CURRENT);
      db.exec('CREATE TRIGGER tr_post_balance_old AFTER INSERT ON postings BEGIN SELECT 1; END');
    });
    const bytes = await fs.readFile(live());
    const db = await openDb(live());
    try {
      const outcome = await recoverLiveLedger(db, { now: '2027-01-01T00:00:00Z', instanceId: 'i', appVersion: 'test' });
      expect(outcome).toEqual({ kind: 'tooNew', contractVersion: TOO_NEW });
    } finally {
      db.close();
    }
    expect((await fs.readFile(live())).equals(bytes)).toBe(true);
  });

  /** A ledger stamped by a newer finch with a floor this build meets, then visited. */
  async function newerThenVisited(): Promise<Buffer> {
    await getServerDb();
    await closeLive();
    onFile((db) => {
      db.prepare('UPDATE db_metadata SET schema_version = ?, contract_version = ?, min_reader_version = ?').run(FROZEN_VERSION, TOO_NEW, CURRENT);
      db.exec(`CREATE TRIGGER tr_post_balance_old AFTER INSERT ON postings BEGIN SELECT 1; END`);
    });
    return fs.readFile(live());
  }

  test('live: held as needing a newer finch, and nothing in it is written, launch after launch', async () => {
    const bytes = await newerThenVisited();
    for (let i = 0; i < 2; i++) {
      const err = await getServerDb().then(() => null, (e: unknown) => e);
      expect((err as LedgerRefusedError).code).toBe('error.ledgerRefused.needsNewerApp');
      await closeLive();
      expect((await fs.readFile(live())).equals(bytes)).toBe(true);
    }
  });

  test('import: refused as a too-new backup, and the live ledger is as it was', async () => {
    const bytes = await newerThenVisited();
    await fs.rm(live());
    for (const sfx of ['-wal', '-shm']) await fs.rm(live() + sfx, { force: true });
    await getServerDb();
    const liveBefore = await rows();
    const err = await importDbBytes(new Uint8Array(bytes)).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ImportRefusedError);
    expect((err as ImportRefusedError).code).toBe('error.importRefused.needsNewerApp');
    await closeLive();
    expect(await rows()).toBe(liveBefore);
  });
});

describe('a lowered ledger arriving as an import (§2.6.3)', () => {
  /** The bytes of a visited ledger, and the live ledger replaced by them. */
  async function importVisited(damage: (db: Database) => void, lastAudit?: string[]): Promise<string> {
    const before = await visited(damage, { lastAudit });
    const bytes = new Uint8Array(await fs.readFile(live()));
    await fs.rm(live());
    for (const sfx of ['-wal', '-shm']) await fs.rm(live() + sfx, { force: true });
    await getServerDb(); // a new ledger, which the import replaces
    await importDbBytes(bytes);
    await closeLive();
    return before;
  }

  test('goes live recovered: re-converged, re-derived, mirror restored, audit on record', async () => {
    const before = await importVisited(OLD_BUILD_DAMAGE);
    expect(await rows()).toBe(before);
    expect(meta()).toMatchObject({ s: CURRENT, c: CURRENT, p: 0 });
    expect(JSON.parse(meta().a!).keys).toEqual([]);
    const db = await openDb(live());
    try {
      expect(shapeCheck(fingerprint(db), await shapeAt(CURRENT), CONTRACT_KNOWN_EXTRAS).differences).toEqual([]);
    } finally {
      db.close();
    }
    // An import is the user's choice: no notice.
    await getServerDb();
    expect(await takeLedgerNotice()).toBeNull();
  });

  test('with a step waiting: re-converged at its own version, then the step runs (the round-5 case)', async () => {
    _setContractSourceForTests(WITH_WAITING);
    await importVisited(OLD_BUILD_DAMAGE);
    expect(meta()).toMatchObject({ s: NEXT, c: NEXT, p: 0 });
    expect(onFile((db) => db.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_waiting_test'").all())).toHaveLength(1);
  });

  test('a brought-back table with rows is an audit failure, and the live ledger is kept', async () => {
    await getServerDb();
    const err = await importVisited((db) => db.exec("CREATE TABLE goals (id TEXT); INSERT INTO goals VALUES ('g1')")).then(
      () => null,
      (e: unknown) => e,
    );
    expect(String((err as Error)?.message)).toContain('brought-back-table');
  });
});

test("the recovery of contract/fixtures/lowered/visit.sql gives visit.after.dump, byte for byte (FinchCore compares the same)", async () => {
  if ((await loweredVisitDump()) !== (await fs.readFile(LOWERED_VISIT_DUMP, 'utf8'))) {
    throw new Error('visit.after.dump is stale:  cd frontend && bun scripts/write-contract-fixtures.ts');
  }
});

describe('last_audit is recorded by every full audit that does not hold', () => {
  test("the web's launch audit records the full list", async () => {
    await getServerDb();
    await closeLive();
    onFile(NEW_PROBLEM);
    await getCachedAudit();
    await closeLive();
    expect(JSON.parse(meta().a!)).toMatchObject({ contract_version: CURRENT, keys: [unsealedKey()] });
  });
});
