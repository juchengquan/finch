// Contract step B, the baseline upgrade (plans/2026-12-15-contract-and-versions-design.md
// §6; contract/steps/20261216T000000Z/README.md is the spec both halves follow).
// FinchCore's Step20261216T000000Z.swift is the other half: the era harness
// proves the two give byte-equal dumps on every era.
//
// It brings any ledger from before the contract to exactly the baseline shape
// (contract/baseline.sql plus the four db_metadata columns), checks the result
// and every §6.6 count, and leaves the stamp to the runner. The runner turns
// foreign keys OFF before BEGIN and legacy_alter_table ON (step.json); under
// any other setting the two table rebuilds lose or orphan rows (§6.3).
//
// Imports nothing generated: the baseline DDL and the known extras come in
// through `ctx.contract`.

import { ContractStepError, type PairedStep, type StepContract } from '../core/contract-runner';
import { allOnce, openDb, type SqliteDriver } from '../core/driver';
import { contractCounts, fingerprint, shapeCheck, type Fingerprint } from '../core/contract-shape';

export const VERSION = '2026-12-16T00:00:00Z';

/** Step 1: the columns B adds, in this order, each only where it is missing. */
export const ADDED_COLUMNS: readonly (readonly [table: string, column: string, decl: string])[] = [
  ['entries', 'group_id', 'TEXT'],
  ['entries', 'interledger_link_id', 'TEXT'],
  ['scheduled_templates', 'start_time', 'TEXT'],
  ['db_metadata', 'contract_version', 'TEXT'],
  ['db_metadata', 'min_reader_version', 'TEXT'],
  ['db_metadata', 'last_audit', 'TEXT'],
  ['db_metadata', 'lowered_pending', 'INTEGER NOT NULL DEFAULT 0'],
];

/** The two tables whose CHECK B widens by a rebuild, and the CHECK it looks at. */
export const REBUILDS: readonly (readonly [table: string, checkColumn: string])[] = [
  ['entries', 'kind'],
  ['categories', 'system'],
];

const stripComments = (sql: string) => sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

/** §6.4: the items of the first `CHECK (<col> IN (…))` in a table's comment-stripped DDL. */
export function checkList(createSql: string, column: string): string[] {
  const m = new RegExp(`CHECK\\s*\\(\\s*${column}\\s+IN\\s*\\(([^)]*)\\)`, 'i').exec(stripComments(createSql));
  if (!m) return [];
  return [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]);
}

/** The baseline's `CREATE TABLE IF NOT EXISTS <table> (` statement, renamed to
 *  `<table>_new`. Only the name changes: the self-references inside it
 *  (`REFERENCES entries(id)`, `REFERENCES categories(id)`) stay as written, and
 *  the legacy RENAME leaves them pointing at the final name (§6.2). */
export function baselineCreateRenamed(baselineDdl: string, table: string): string {
  const head = `CREATE TABLE IF NOT EXISTS ${table} (`;
  const start = baselineDdl.indexOf(head);
  if (start < 0) throw new Error(`the baseline has no ${head}`);
  const end = baselineDdl.indexOf('\n);', start);
  if (end < 0) throw new Error(`the baseline's ${table} statement has no end`);
  return `CREATE TABLE ${table}_new (` + baselineDdl.slice(start + head.length, end + 3);
}

interface Reference {
  /** Each rebuilt table's baseline columns, in declaration order. */
  columns: Map<string, string[]>;
  /** Every baseline object, tables first, then indexes, triggers and views, by name. */
  objects: { type: string; name: string; sql: string }[];
  /** The shape B must leave: the baseline plus the step-1 columns (shapeAt(B)). */
  expected: Fingerprint;
}

type Row = Record<string, unknown>;

/** Build the baseline in memory and read off what B needs from it. */
async function reference(contract: StepContract): Promise<Reference> {
  const ref = await openDb(':memory:');
  try {
    ref.exec('PRAGMA foreign_keys = ON; PRAGMA legacy_alter_table = OFF;');
    ref.exec(contract.baselineDdl);
    const columns = new Map<string, string[]>();
    for (const [table] of REBUILDS) {
      columns.set(table, (allOnce(ref, `SELECT name FROM pragma_table_info(?) ORDER BY cid`, table) as Row[]).map((r) => String(r.name)));
    }
    const master = allOnce(
      ref,
      `SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND sql IS NOT NULL`,
    ) as Row[];
    const virtuals = master.filter((r) => r.type === 'table' && /^CREATE VIRTUAL TABLE/i.test(String(r.sql))).map((r) => String(r.name));
    const isShadow = (n: string) => virtuals.some((v) => n.startsWith(v + '_'));
    const rank: Record<string, number> = { table: 0, index: 1, trigger: 2, view: 3 };
    const objects = master
      .filter((r) => !isShadow(String(r.name)))
      .map((r) => ({ type: String(r.type), name: String(r.name), sql: String(r.sql) }))
      .sort((a, b) => rank[a.type] - rank[b.type] || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const [table, column, decl] of ADDED_COLUMNS) addColumnIfMissing(ref, table, column, decl);
    return { columns, objects, expected: fingerprint(ref) };
  } finally {
    ref.close();
  }
}

const columnsOf = (db: SqliteDriver, table: string): string[] =>
  (allOnce(db, `SELECT name FROM pragma_table_info(?)`, table) as Row[]).map((r) => String(r.name));

/** Add a column where the table has it not. A table the file lacks altogether is
 *  left to the convergence (step 4), which creates it whole from the baseline. */
function addColumnIfMissing(db: SqliteDriver, table: string, column: string, decl: string): boolean {
  const cols = columnsOf(db, table);
  if (cols.length === 0 || cols.includes(column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  return true;
}

const tableSql = (db: SqliteDriver, table: string): string =>
  String((allOnce(db, `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`, table) as Row[])[0]?.sql ?? '');

const fail = (detail: string): never => {
  throw new ContractStepError(VERSION, null, detail);
};

export const step: PairedStep = async (exec, { now, db, contract }) => {
  if (!contract) fail('the baseline upgrade needs the contract (baseline DDL and known extras)');
  const ref = await reference(contract!);

  // 0. Counts first (§6.6). Then no unknown column in a table the rebuild copies
  //    column by column, because the copy would silently drop it (§6.4).
  const before = contractCounts(db);
  for (const [table] of REBUILDS) {
    const allowed = new Set([...ref.columns.get(table)!, ...ADDED_COLUMNS.filter(([t]) => t === table).map(([, c]) => c)]);
    for (const c of columnsOf(db, table)) if (!allowed.has(c)) fail(`unknown column ${table}.${c}`);
  }

  // 1. Additive columns, each guarded by table_info, never by catching an error.
  for (const [table, column, decl] of ADDED_COLUMNS) addColumnIfMissing(db, table, column, decl);

  // 2–3. Rebuild entries, then categories, where the CHECK lacks 'interledger':
  //      create from the baseline text under a new name, copy every baseline
  //      column, drop the old table (which takes its indexes and triggers), rename.
  const rebuilt = new Set<string>();
  for (const [table, checkColumn] of REBUILDS) {
    const sql = tableSql(db, table);
    if (sql === '' || checkList(sql, checkColumn).includes('interledger')) continue; // absent: step 4 creates it
    const cols = ref.columns.get(table)!.join(', ');
    await exec(baselineCreateRenamed(contract!.baselineDdl, table));
    await exec(`INSERT INTO ${table}_new (${cols}) SELECT ${cols} FROM ${table}`);
    await exec(`DROP TABLE ${table}`);
    await exec(`ALTER TABLE ${table}_new RENAME TO ${table}`);
    rebuilt.add(table);
  }

  // 4. Converge: every baseline object the file lacks, by name, from its baseline
  //    statement. This puts back the indexes and triggers the rebuilds dropped, and
  //    anything an older file never got. It replaces the web's applySchema on open.
  const present = new Set((allOnce(db, `SELECT name FROM sqlite_master`) as Row[]).map((r) => String(r.name)));
  const created = new Set<string>();
  for (const o of ref.objects) {
    if (present.has(o.name)) continue;
    await exec(o.sql);
    created.add(o.name);
  }

  // 5. The full-text index, when the entries rebuild ran (or the index was just
  //    made): the rows were copied with no trigger on the new table.
  const ftsRebuilt = rebuilt.has('entries') || created.has('entries_fts');
  if (ftsRebuilt) {
    await exec('DELETE FROM entries_fts');
    await exec(`INSERT INTO entries_fts (id, description, notes)
                SELECT id, COALESCE(description, ''), COALESCE(notes, '') FROM entries`);
  }

  // 6. pending_kind consistency (iOS's 2026-11-24 repair, now shared), with
  //    today taken from `now`, never from the clock.
  await exec(`UPDATE entries SET pending_kind = NULL WHERE status <> 'pending' AND pending_kind IS NOT NULL`);
  await exec(
    `UPDATE entries SET pending_kind = CASE WHEN date > ? THEN 'upcoming' ELSE 'due' END
      WHERE status = 'pending' AND pending_kind IS NULL`,
    [now.slice(0, 10)],
  );

  // 7. The shape check (§6.5): exactly the baseline, plus only the known extras.
  const shape = shapeCheck(fingerprint(db), ref.expected, contract!.knownExtras);
  if (shape.differences.length) fail(`the result is not the baseline shape: ${shape.differences.join('; ')}`);

  // 8. The count check (§6.6): nothing appeared or disappeared. The full-text
  //    index, when rebuilt, holds exactly one row per entry.
  const after = contractCounts(db);
  for (const [key, n] of Object.entries(after)) {
    const want = key === 'entries_fts' && ftsRebuilt ? after.entries : before[key];
    if (n !== want) fail(`count ${key} went from ${before[key]} to ${n}`);
  }
};
