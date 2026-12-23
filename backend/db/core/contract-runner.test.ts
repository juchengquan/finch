// The contract runner (plans/2026-12-15-contract-and-versions-design.md §5.4),
// on hand-made steps. The real steps (the baseline upgrade first) are proved on
// the era corpus (contract-eras.test.ts) and in baseline-upgrade.test.ts.
// FinchCore's ContractRunnerTests run the same cases.
import { describe, expect, test } from 'bun:test';
import { openDb, allOnce, type SqliteDriver } from './driver';
import { ContractStepError, runContractSteps, type ContractStep, type PairedStep } from './contract-runner';
import { BASELINE_VERSION, CONTRACT_STEPS, SCHEMA_VERSION } from './contract.generated';

const NOW = '2027-01-01T00:00:00Z';

/** A ledger already at the contract: db_metadata has the version columns. */
async function ledger(contractVersion: string | null = null): Promise<SqliteDriver> {
  const db = await openDb(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA legacy_alter_table = OFF;
    CREATE TABLE db_metadata (id INTEGER PRIMARY KEY CHECK (id = 1), schema_version TEXT NOT NULL,
      contract_version TEXT, min_reader_version TEXT, app_version TEXT, updated_at TEXT);
    CREATE TABLE parent (id TEXT PRIMARY KEY);
    CREATE TABLE child (id TEXT PRIMARY KEY, parent_id TEXT REFERENCES parent(id) ON DELETE CASCADE);
    INSERT INTO parent VALUES ('p1');
    INSERT INTO child VALUES ('c1', 'p1');
  `);
  db.prepare(`INSERT INTO db_metadata VALUES (1, ?, ?, ?, 'old', 'old')`).run(
    contractVersion ?? '2026-10-19T00:00:00Z',
    contractVersion,
    contractVersion,
  );
  return db;
}

const step = (version: string, sql: string, extra: Partial<ContractStep> = {}): ContractStep => ({
  version,
  minReaderVersion: version,
  kind: 'sql',
  foreignKeysOff: false,
  legacyAlterTable: false,
  summary: 'test',
  sql,
  ...extra,
});

const run = (db: SqliteDriver, steps: ContractStep[], paired: Record<string, PairedStep> = {}) =>
  runContractSteps(db, steps, { now: NOW, instanceId: 'i', appVersion: '9.9', paired });

const meta = (db: SqliteDriver) => allOnce(db, 'SELECT * FROM db_metadata')[0];
const pragma = (db: SqliteDriver, p: string) => Number(Object.values(allOnce(db, `PRAGMA ${p}`)[0])[0]);
const tables = (db: SqliteDriver) =>
  allOnce(db, `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).map((r) => r.name);

const V1 = '2027-01-10T00:00:00Z';
const V2 = '2027-02-01T00:00:00Z';

describe('the contract runner', () => {
  test('ships with the baseline upgrade first; a ledger already at the newest step is left exactly as it was', async () => {
    expect(CONTRACT_STEPS[0].version).toBe(BASELINE_VERSION!);
    const db = await ledger(SCHEMA_VERSION);
    const before = JSON.stringify(meta(db));
    expect(await run(db, [...CONTRACT_STEPS])).toEqual([]);
    expect(JSON.stringify(meta(db))).toBe(before);
  });

  test('runs the steps above contract_version in version order, and stamps each (S1)', async () => {
    const db = await ledger();
    const applied = await run(db, [step(V2, 'CREATE TABLE b (x)'), step(V1, 'CREATE TABLE a (x)', { minReaderVersion: '2026-12-01T00:00:00Z' })]);
    expect(applied).toEqual([V1, V2]);
    expect(tables(db)).toContain('a');
    expect(tables(db)).toContain('b');
    expect(meta(db)).toMatchObject({ contract_version: V2, schema_version: V2, min_reader_version: V2, app_version: '9.9', updated_at: NOW });
    // Nothing is due a second time.
    expect(await run(db, [step(V1, 'CREATE TABLE a (x)'), step(V2, 'CREATE TABLE b (x)')])).toEqual([]);
  });

  test('skips steps at or below contract_version, and never lowers a stamp', async () => {
    const db = await ledger(V1);
    db.exec(`UPDATE db_metadata SET min_reader_version = '${V2}'`);
    expect(await run(db, [step(V1, 'CREATE TABLE a (x)'), step(V2, 'CREATE TABLE b (x)', { minReaderVersion: V1 })])).toEqual([V2]);
    expect(tables(db)).not.toContain('a');
    expect(meta(db)).toMatchObject({ contract_version: V2, min_reader_version: V2 });
  });

  test('a failing step rolls back, names its version, and leaves the ledger at its last completed step', async () => {
    const db = await ledger();
    const err = await run(db, [
      step(V1, 'CREATE TABLE a (x)'),
      step(V2, 'CREATE TABLE b (x); INSERT INTO nowhere VALUES (1)'),
      step('2027-03-01T00:00:00Z', 'CREATE TABLE c (x)'),
    ]).catch((e) => e);
    expect(err).toBeInstanceOf(ContractStepError);
    expect(err.version).toBe(V2);
    expect(err.message).toContain('no such table: nowhere');
    expect(tables(db)).toContain('a');
    expect(tables(db)).not.toContain('b');
    expect(tables(db)).not.toContain('c');
    expect(meta(db).contract_version).toBe(V1);
  });

  test('swallows no error, not even one the frozen list treats as "already applied"', async () => {
    const db = await ledger();
    const err = await run(db, [step(V1, 'ALTER TABLE parent ADD COLUMN id TEXT')]).catch((e) => e);
    expect(err).toBeInstanceOf(ContractStepError);
    expect(err.message).toContain('duplicate column name');
    expect(meta(db).contract_version).toBeNull();
  });

  test('foreign_keys goes OFF before BEGIN: a declared rebuild of a parent keeps its children', async () => {
    const db = await ledger();
    const rebuild = `CREATE TABLE parent_new (id TEXT PRIMARY KEY, extra TEXT);
      INSERT INTO parent_new (id) SELECT id FROM parent;
      DROP TABLE parent;
      ALTER TABLE parent_new RENAME TO parent;`;
    await run(db, [step(V1, rebuild, { foreignKeysOff: true, legacyAlterTable: true })]);
    expect(allOnce(db, 'SELECT id FROM child')).toEqual([{ id: 'c1' }]);
    // The same rebuild without the declaration cascades: the reason it is declared.
    const db2 = await ledger();
    await run(db2, [step(V1, rebuild, { legacyAlterTable: true })]);
    expect(allOnce(db2, 'SELECT id FROM child')).toEqual([]);
  });

  test('fails a step that breaks a foreign key, counting only new breakage', async () => {
    const db = await ledger();
    db.exec(`PRAGMA foreign_keys = OFF; INSERT INTO child VALUES ('old-orphan', 'gone'); PRAGMA foreign_keys = ON;`);
    // Breakage already in the file doesn't stop a step.
    expect(await run(db, [step(V1, 'CREATE TABLE a (x)', { foreignKeysOff: true })])).toEqual([V1]);
    const err = await run(db, [step(V2, `INSERT INTO child VALUES ('new-orphan', 'missing')`, { foreignKeysOff: true })]).catch((e) => e);
    expect(err).toBeInstanceOf(ContractStepError);
    expect(err.message).toContain('broke 1 foreign key reference');
    expect(allOnce(db, `SELECT id FROM child WHERE id = 'new-orphan'`)).toEqual([]);
  });

  for (const prior of [0, 1]) {
    test(`puts both pragmas back to their prior values (${prior ? 'ON' : 'OFF'}), after success and after failure`, async () => {
      const db = await ledger();
      db.exec(`PRAGMA foreign_keys = ${prior}; PRAGMA legacy_alter_table = ${prior};`);
      await run(db, [step(V1, 'CREATE TABLE a (x)', { foreignKeysOff: true, legacyAlterTable: true })]);
      expect([pragma(db, 'foreign_keys'), pragma(db, 'legacy_alter_table')]).toEqual([prior, prior]);
      await run(db, [step(V2, 'SELECT * FROM nowhere', { foreignKeysOff: true, legacyAlterTable: true })]).catch(() => {});
      expect([pragma(db, 'foreign_keys'), pragma(db, 'legacy_alter_table')]).toEqual([prior, prior]);
    });
  }

  test('a step that needs foreign keys off refuses to run inside an open transaction', async () => {
    const db = await ledger();
    db.exec('BEGIN');
    const err = await run(db, [step(V1, 'CREATE TABLE a (x)', { foreignKeysOff: true })]).catch((e) => e);
    db.exec('ROLLBACK');
    expect(err).toBeInstanceOf(ContractStepError);
    expect(err.message).toContain('transaction was already open');
  });

  test('a paired step runs its registered half with the injected now and instanceId', async () => {
    const db = await ledger();
    let seen: unknown = null;
    const paired = {
      [V1]: (async (exec, ctx) => {
        seen = ctx;
        await exec('CREATE TABLE a (x)');
      }) as PairedStep,
    };
    await run(db, [step(V1, '', { kind: 'paired', sql: undefined })], paired);
    expect(seen).toMatchObject({ now: NOW, instanceId: 'i', contract: null });
    expect((seen as { db?: unknown } | null)?.db).toBe(db);
    expect(tables(db)).toContain('a');
    const missing = await run(db, [step(V2, '', { kind: 'paired', sql: undefined })]).catch((e) => e);
    expect(missing).toBeInstanceOf(ContractStepError);
  });

  test('a ledger from before the contract has no contract_version column: every step is due', async () => {
    const db = await openDb(':memory:');
    db.exec(`CREATE TABLE db_metadata (id INTEGER PRIMARY KEY, schema_version TEXT NOT NULL); INSERT INTO db_metadata VALUES (1, '2026-10-19T00:00:00Z');`);
    // The stamp needs the columns a real first step (B) adds; without them the step fails and rolls back.
    const err = await run(db, [step(V1, 'CREATE TABLE a (x)')]).catch((e) => e);
    expect(err).toBeInstanceOf(ContractStepError);
    expect(tables(db)).not.toContain('a');
    await run(db, [step(V1, 'ALTER TABLE db_metadata ADD COLUMN contract_version TEXT; ALTER TABLE db_metadata ADD COLUMN min_reader_version TEXT; ALTER TABLE db_metadata ADD COLUMN app_version TEXT; ALTER TABLE db_metadata ADD COLUMN updated_at TEXT;')]);
    expect(meta(db)).toMatchObject({ contract_version: V1, schema_version: V1, min_reader_version: V1 });
  });
});
