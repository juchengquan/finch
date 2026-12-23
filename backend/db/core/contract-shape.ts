// A ledger's shape, compared the way the contract compares it
// (plans/2026-12-15-contract-and-versions-design.md §6.5, §2.6.2): the
// fingerprint, the shape check against an expected shape, and `buildShape`,
// which makes the shape a file has after a given contract step on an empty
// in-memory database. FinchCore's ContractShape.swift is the same code; the
// serialised fingerprint must be byte-equal on both engines, which
// CONTRACT_SHAPE_SHA256 (contract/tools/generate.ts) pins.
//
// Imports nothing generated: the generator uses it.

import { createHash } from 'node:crypto';
import { allOnce, openDb, type SqliteDriver } from './driver';
import { checkClauses, columnCollations, deferredForeignKeyColumns, hexUtf8, normaliseSql } from './contract-sql';
import { runContractSteps, type ContractStep, type PairedStep } from './contract-runner';

export interface ColumnShape {
  name: string;
  type: string;
  notnull: number;
  dflt: string | null;
  pk: number;
  /** pragma_table_xinfo's `hidden`: 0 ordinary, 1 a virtual table's hidden column, 2/3 generated. */
  hidden: number;
  /** The declared COLLATE, ASCII-uppercased; BINARY when none is declared. */
  collation: string;
}

export interface TableShape {
  virtual: boolean;
  columns: Map<string, ColumnShape>;
  /** Serialised foreign keys (from, table, to, on update, on delete, match, deferred). */
  foreignKeys: Map<string, string>; // serialised fk -> its `from` column
  checks: Set<string>;
  /** Serialised automatic indexes: the UNIQUE and PRIMARY KEY constraints, which have
   *  no SQL of their own (origin, unique, partial, then each key column with its
   *  collation and order). Named by content, not by their sqlite_autoindex_* name. */
  autoIndexes: Set<string>;
}

export interface Fingerprint {
  tables: Map<string, TableShape>;
  indexes: Map<string, { table: string; sql: string }>;
  triggers: Map<string, { table: string; sql: string }>;
  views: Map<string, { table: string; sql: string }>;
}

export interface KnownExtras {
  tables: readonly string[];
  indexes: readonly string[];
  triggers: readonly string[];
}

/** The two tables a baseline rebuild copies column by column: no unknown column is allowed there (§6.4). */
export const REBUILT_TABLES: readonly string[] = ['entries', 'categories'];

type Row = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? '' : String(v));

/** Read a file's shape. `sqlite_%` objects, and the shadow tables of every
 *  virtual table, are not part of it. */
export function fingerprint(db: SqliteDriver): Fingerprint {
  const master = allOnce(
    db,
    `SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`,
  ) as Row[];
  const virtuals = master
    .filter((r) => r.type === 'table' && /^CREATE VIRTUAL TABLE/i.test(str(r.sql)))
    .map((r) => str(r.name));
  const isShadow = (name: string) => virtuals.some((v) => name.startsWith(v + '_'));
  const fp: Fingerprint = { tables: new Map(), indexes: new Map(), triggers: new Map(), views: new Map() };
  for (const r of master) {
    const name = str(r.name);
    const sql = r.sql == null ? null : str(r.sql);
    if (r.type === 'table') {
      if (isShadow(name)) continue;
      const virtual = virtuals.includes(name);
      const t: TableShape = { virtual, columns: new Map(), foreignKeys: new Map(), checks: new Set(), autoIndexes: new Set() };
      if (!virtual) {
        const collations = columnCollations(sql ?? '');
        const deferred = deferredForeignKeyColumns(sql ?? '');
        for (const c of allOnce(db, `SELECT name, type, "notnull" AS nn, dflt_value, pk, hidden FROM pragma_table_xinfo(?)`, name) as Row[]) {
          t.columns.set(str(c.name), {
            name: str(c.name),
            type: str(c.type),
            notnull: Number(c.nn),
            dflt: c.dflt_value == null ? null : str(c.dflt_value),
            pk: Number(c.pk),
            hidden: Number(c.hidden),
            collation: collations.get(lowerAscii(str(c.name))) ?? 'BINARY',
          });
        }
        for (const f of allOnce(db, `SELECT * FROM pragma_foreign_key_list(?)`, name) as Row[]) {
          t.foreignKeys.set(
            fields([
              S(str(f.from)), S(str(f.table)), f.to == null ? 'N' : S(str(f.to)),
              S(str(f.on_update)), S(str(f.on_delete)), S(str(f.match)),
              I(deferred.has(lowerAscii(str(f.from))) ? 1 : 0),
            ]),
            str(f.from),
          );
        }
        for (const k of checkClauses(sql ?? '')) t.checks.add(k);
        for (const ix of allOnce(db, `SELECT name, "unique" AS u, origin, partial FROM pragma_index_list(?) WHERE origin <> 'c'`, name) as Row[]) {
          const cols = (allOnce(db, `SELECT name, coll, "desc" AS d FROM pragma_index_xinfo(?) WHERE key = 1 ORDER BY seqno`, str(ix.name)) as Row[])
            .map((c) => fields([S(str(c.name)), S(str(c.coll)), I(Number(c.d))]));
          t.autoIndexes.add(fields([S(str(ix.origin)), I(Number(ix.u)), I(Number(ix.partial)), I(cols.length), ...cols]));
        }
      }
      fp.tables.set(name, t);
    } else if (r.type === 'index') {
      if (sql == null) continue; // an automatic index: part of its table's definition
      fp.indexes.set(name, { table: str(r.tbl_name), sql: normaliseSql(sql) });
    } else if (r.type === 'trigger') {
      fp.triggers.set(name, { table: str(r.tbl_name), sql: normaliseSql(sql ?? '') });
    } else if (r.type === 'view') {
      fp.views.set(name, { table: str(r.tbl_name), sql: normaliseSql(sql ?? '') });
    }
  }
  return fp;
}

const S = (s: string) => 'S' + hexUtf8(s);
const lowerAscii = (s: string) => s.replace(/[A-Z]/g, (ch) => ch.toLowerCase());
const I = (n: number) => 'I' + String(n);
const fields = (xs: string[]) => xs.join(' ');

/** The fingerprint as sorted lines, every string hex-encoded as in the §5.3 dump. */
export function fingerprintLines(fp: Fingerprint): string[] {
  const lines: string[] = [];
  for (const [name, t] of fp.tables) {
    lines.push(fields([t.virtual ? 'V' : 'T', S(name)]));
    for (const c of t.columns.values()) {
      lines.push(fields(['C', S(name), S(c.name), S(c.type), I(c.notnull), c.dflt == null ? 'N' : S(c.dflt), I(c.pk), I(c.hidden), S(c.collation)]));
    }
    for (const a of t.autoIndexes) lines.push(fields(['A', S(name), a]));
    for (const f of t.foreignKeys.keys()) lines.push(fields(['F', S(name), f]));
    for (const k of t.checks) lines.push(fields(['K', S(name), S(k)]));
  }
  for (const [name, o] of fp.indexes) lines.push(fields(['I', S(name), S(o.table), S(o.sql)]));
  for (const [name, o] of fp.triggers) lines.push(fields(['R', S(name), S(o.table), S(o.sql)]));
  for (const [name, o] of fp.views) lines.push(fields(['W', S(name), S(o.table), S(o.sql)]));
  return lines.sort();
}

export function fingerprintSha256(fp: Fingerprint): string {
  return createHash('sha256').update(fingerprintLines(fp).join('\n') + '\n').digest('hex');
}

export interface ShapeCheck {
  /** What makes the file differ from the expected shape; empty when it matches. Each names its object. */
  differences: string[];
  /** What the file has beyond the shape that the rules allow (§6.5): reported, never dropped. */
  extras: string[];
}

const describeColumn = (c: ColumnShape) =>
  `${c.type}${c.notnull ? ' NOT NULL' : ''}${c.dflt == null ? '' : ` DEFAULT ${c.dflt}`}${c.pk ? ` pk${c.pk}` : ''}` +
  `${c.hidden ? ` hidden${c.hidden}` : ''}${c.collation === 'BINARY' ? '' : ` COLLATE ${c.collation}`}`;

/**
 * Compare a file's fingerprint with an expected one (§6.5): every expected
 * object present and equal; beyond it only the known extras, and extra
 * columns that are nullable or defaulted and outside entries/categories.
 */
export function shapeCheck(actual: Fingerprint, expected: Fingerprint, known: KnownExtras): ShapeCheck {
  const differences: string[] = [];
  const extras: string[] = [];
  for (const [name, want] of expected.tables) {
    const got = actual.tables.get(name);
    if (!got) { differences.push(`missing table ${name}`); continue; }
    if (got.virtual !== want.virtual) { differences.push(`table ${name}: ${want.virtual ? 'expected' : 'unexpected'} virtual table`); continue; }
    const extraCols = new Set<string>();
    for (const [col, wc] of want.columns) {
      const gc = got.columns.get(col);
      if (!gc) differences.push(`missing column ${name}.${col}`);
      else if (describeColumn(gc) !== describeColumn(wc)) {
        differences.push(`column ${name}.${col} is ${describeColumn(gc)}, expected ${describeColumn(wc)}`);
      }
    }
    for (const [col, gc] of got.columns) {
      if (want.columns.has(col)) continue;
      extraCols.add(col);
      if (REBUILT_TABLES.includes(name)) differences.push(`unknown column ${name}.${col}`);
      else if (gc.notnull && gc.dflt == null) differences.push(`extra column ${name}.${col} is NOT NULL without a default`);
      else extras.push(`column ${name}.${col}`);
    }
    for (const fk of want.foreignKeys.keys()) {
      if (!got.foreignKeys.has(fk)) differences.push(`table ${name}: missing foreign key ${fk}`);
    }
    for (const [fk, from] of got.foreignKeys) {
      if (want.foreignKeys.has(fk)) continue;
      if (extraCols.has(from) && !REBUILT_TABLES.includes(name)) extras.push(`table ${name}: foreign key on ${from}`);
      else differences.push(`table ${name}: unexpected foreign key ${fk}`);
    }
    for (const a of want.autoIndexes) if (!got.autoIndexes.has(a)) differences.push(`table ${name}: missing automatic index ${a}`);
    for (const a of got.autoIndexes) if (!want.autoIndexes.has(a)) differences.push(`table ${name}: unexpected automatic index ${a}`);
    for (const k of want.checks) if (!got.checks.has(k)) differences.push(`table ${name}: missing ${k}`);
    for (const k of got.checks) {
      if (want.checks.has(k)) continue;
      if (REBUILT_TABLES.includes(name)) differences.push(`table ${name}: unexpected ${k}`);
      else extras.push(`table ${name}: ${k}`);
    }
  }
  for (const name of actual.tables.keys()) {
    if (expected.tables.has(name)) continue;
    if (known.tables.includes(name)) extras.push(`table ${name}`);
    else differences.push(`unknown table ${name}`);
  }
  const objects = (kind: string, want: Fingerprint['indexes'], got: Fingerprint['indexes'], knownNames: readonly string[]) => {
    for (const [name, w] of want) {
      const g = got.get(name);
      if (!g) differences.push(`missing ${kind} ${name}`);
      else if (g.sql !== w.sql || g.table !== w.table) differences.push(`${kind} ${name} differs`);
    }
    for (const name of got.keys()) {
      if (want.has(name)) continue;
      if (knownNames.includes(name)) extras.push(`${kind} ${name}`);
      else differences.push(`unknown ${kind} ${name}`);
    }
  };
  objects('index', expected.indexes, actual.indexes, known.indexes);
  objects('trigger', expected.triggers, actual.triggers, known.triggers);
  objects('view', expected.views, actual.views, []);
  return { differences, extras };
}

/**
 * The row counts a contract step must leave as they were (§6.6), unless its
 * step.json declares them in `changes_counts`: every CANONICAL_TABLES table,
 * the full-text index, and the references whose cascade or SET NULL a table
 * rebuild could trip. `<table>` counts rows, `<table>.<column>` non-null
 * values; a table or column the file doesn't have counts 0. FinchCore's
 * `ContractShape.countKeys` is the same list.
 */
export const CONTRACT_COUNT_KEYS: readonly string[] = [
  'ledgers', 'account_groups', 'accounts', 'categories', 'counterparties', 'entries', 'postings',
  'entry_tags', 'entry_attachments', 'budgets', 'tags', 'scheduled_templates', 'scheduled_splits',
  'exchange_rates', 'app_state', 'holdings', 'rules', 'budget_groups',
  'entries_fts',
  'entries.group_id', 'entries.interledger_link_id', 'entries.refunded_entry_id',
  'postings.category_id', 'categories.parent_id', 'scheduled_templates.category_id',
];

export function contractCounts(db: SqliteDriver): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of CONTRACT_COUNT_KEYS) {
    const [table, column] = key.split('.');
    const cols = (allOnce(db, `SELECT name FROM pragma_table_info(?)`, table) as Row[]).map((r) => str(r.name));
    const exists = allOnce(db, `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, table).length > 0;
    if (!exists || (column && !cols.includes(column))) {
      out[key] = 0;
      continue;
    }
    const sql = column ? `SELECT COUNT("${column}") AS n FROM "${table}"` : `SELECT COUNT(*) AS n FROM "${table}"`;
    out[key] = Number((allOnce(db, sql) as Row[])[0].n);
  }
  return out;
}

export interface ShapeSource {
  baselineDdl: string;
  steps: readonly ContractStep[];
  paired: Readonly<Record<string, PairedStep>>;
  knownExtras: KnownExtras;
}

/** The fixed values every shape build and harness run uses (§5.3). */
export const HARNESS_NOW = '2027-01-01T00:00:00Z';
export const HARNESS_INSTANCE_ID = '00000000-0000-4000-8000-000000000001';

/** The connection pragmas both apps run ledgers under. */
export function applyContractPragmas(db: SqliteDriver): void {
  db.exec('PRAGMA foreign_keys = ON; PRAGMA legacy_alter_table = OFF;');
}

/**
 * `shapeAt(v)` without the cache (§2.6.2): the baseline, then every step
 * with version ≤ v, run by the contract runner on an empty in-memory
 * database, read back as a fingerprint.
 */
export async function buildShape(src: ShapeSource, upTo: string): Promise<Fingerprint> {
  const db = await openDb(':memory:');
  try {
    applyContractPragmas(db);
    db.exec(src.baselineDdl);
    await runContractSteps(db, src.steps, {
      now: HARNESS_NOW,
      instanceId: HARNESS_INSTANCE_ID,
      appVersion: 'contract',
      paired: src.paired,
      contract: { baselineDdl: src.baselineDdl, knownExtras: src.knownExtras },
      upTo,
    });
    return fingerprint(db);
  } finally {
    db.close();
  }
}

/** One object of a shape, with the statement that creates it, as SQLite stored it. */
export interface ShapeObject {
  type: 'table' | 'index' | 'trigger' | 'view';
  name: string;
  table: string;
  sql: string;
}

/**
 * `buildShape`, plus every object's own CREATE statement (§2.6.2 step 1: a
 * re-converge creates what the shape has and the file lacks from these). The
 * shadow tables of a virtual table, `sqlite_%` objects and automatic indexes
 * (no SQL) are left out: creating their owner creates them.
 */
export async function buildShapeObjects(src: ShapeSource, upTo: string): Promise<ShapeObject[]> {
  const db = await openDb(':memory:');
  try {
    applyContractPragmas(db);
    db.exec(src.baselineDdl);
    await runContractSteps(db, src.steps, {
      now: HARNESS_NOW,
      instanceId: HARNESS_INSTANCE_ID,
      appVersion: 'contract',
      paired: src.paired,
      contract: { baselineDdl: src.baselineDdl, knownExtras: src.knownExtras },
      upTo,
    });
    const rows = allOnce(
      db,
      `SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND sql IS NOT NULL`,
    ) as Row[];
    const virtuals = rows.filter((r) => r.type === 'table' && /^CREATE VIRTUAL TABLE/i.test(str(r.sql))).map((r) => str(r.name));
    return rows
      .filter((r) => !virtuals.some((v) => str(r.name).startsWith(v + '_')))
      .map((r) => ({ type: str(r.type) as ShapeObject['type'], name: str(r.name), table: str(r.tbl_name), sql: str(r.sql) }));
  } finally {
    db.close();
  }
}

/** A fresh database from one DDL text, fingerprinted. */
export async function fingerprintOfDdl(ddl: string): Promise<Fingerprint> {
  const db = await openDb(':memory:');
  try {
    applyContractPragmas(db);
    db.exec(ddl);
    return fingerprint(db);
  } finally {
    db.close();
  }
}
