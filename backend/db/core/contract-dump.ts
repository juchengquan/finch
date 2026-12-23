// The cross-engine dump (plans/2026-12-15-contract-and-versions-design.md §5.3),
// the re-derive statements (§2.6.2 step 2), and canonical JSON. FinchCore's
// ContractDump.swift writes the same bytes: the era harness compares the two
// engines through sha256s of these dumps (contract/fixtures/eras/manifest.json).
//
// The format is pinned in the host, not in SQL, because SQLite's own REAL-to-
// text differs between versions (§12.7):
//   "T <table>"            then one "R …" line per row, ordered by primary key
//                          (else by every column), columns in name order;
//   "A <table>"            a dumped table the file doesn't have;
//   cells: N (null), I<int64 decimal>, F<16 hex digits of the IEEE-754 bits>,
//          S<lowercase hex of the stored UTF-8>, B<lowercase hex>;
//   "FP <line>"            the shape fingerprint (§6.5), one line each.
// Only shared data is dumped: CANONICAL_TABLES, entries_fts through its own
// table, and the listed db_metadata columns. Never app_version, created_at,
// updated_at, the export stamps, grdb_migrations, legacy or sqlite_% tables.

import { createHash } from 'node:crypto';
import type { SqliteDriver } from './driver';
import { allOnceLossless, allOnce, execFor } from './driver';
import { CANONICAL_TABLES } from '../queries/metadata';
import { fingerprint, fingerprintLines } from './contract-shape';

/** The db_metadata columns that are shared data (§5.3); the later ones arrive with step 6. */
export const DUMP_METADATA_COLUMNS: readonly string[] = [
  'contract_version',
  'schema_version',
  'min_reader_version',
  'lowered_pending',
  'last_audit',
  'instance_id',
  'change_count',
  'lineage',
  'history_unknown',
];

type Row = Record<string, unknown>;

const tableExists = (db: SqliteDriver, name: string) =>
  allOnce(db, `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, name).length > 0;

const q = (ident: string) => `"${ident.replace(/"/g, '""')}"`;

function realBits(x: number): string {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  return view.getBigUint64(0).toString(16).padStart(16, '0');
}

function cell(type: unknown, value: unknown): string {
  switch (type) {
    case 'null':
      return 'N';
    case 'integer':
      if (typeof value !== 'bigint') throw new Error(`contract dump: an integer was not read losslessly (${typeof value})`);
      return 'I' + value.toString();
    case 'real':
      return 'F' + realBits(Number(value));
    case 'text':
      return 'S' + String(value);
    case 'blob':
      return 'B' + String(value);
    default:
      throw new Error(`contract dump: unexpected storage class ${String(type)}`);
  }
}

function dumpTable(db: SqliteDriver, table: string, columns: string[], orderBy: string[], from = q(table)): string[] {
  const cols = [...columns].sort();
  const select = cols
    .map((c, i) => `typeof(${q(c)}) AS t${i}, CASE WHEN typeof(${q(c)}) IN ('text','blob') THEN lower(hex(${q(c)})) ELSE ${q(c)} END AS v${i}`)
    .join(', ');
  const order = (orderBy.length ? orderBy : cols).map(q).join(', ');
  const rows = allOnceLossless(db, `SELECT ${select} FROM ${from} ORDER BY ${order}`) as Row[];
  return ['T ' + table, ...rows.map((r) => 'R ' + cols.map((_, i) => cell(r[`t${i}`], r[`v${i}`])).join(' '))];
}

function primaryKey(db: SqliteDriver, table: string): string[] {
  return (allOnce(db, `SELECT name, pk FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk`, table) as Row[]).map((r) =>
    String(r.name),
  );
}

const columnsOf = (db: SqliteDriver, table: string) =>
  (allOnce(db, `SELECT name FROM pragma_table_info(?)`, table) as Row[]).map((r) => String(r.name));

/** The §5.3 dump of a ledger. */
export function contractDump(db: SqliteDriver): string {
  const lines: string[] = [];
  const dumped = [...CANONICAL_TABLES, 'db_metadata', 'entries_fts'].sort();
  for (const table of dumped) {
    if (!tableExists(db, table)) {
      lines.push('A ' + table);
      continue;
    }
    if (table === 'entries_fts') {
      lines.push(...dumpTable(db, table, ['id', 'description', 'notes'], []));
    } else if (table === 'db_metadata') {
      const have = new Set(columnsOf(db, table));
      lines.push(...dumpTable(db, table, DUMP_METADATA_COLUMNS.filter((c) => have.has(c)), ['id']));
    } else {
      lines.push(...dumpTable(db, table, columnsOf(db, table), primaryKey(db, table)));
    }
  }
  for (const l of fingerprintLines(fingerprint(db))) lines.push('FP ' + l);
  return lines.join('\n') + '\n';
}

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/**
 * Re-derive what old code may have left wrong (§2.6.2 step 2): cached
 * balances, the full-text index, and `pending_kind` with `:today` from `now`.
 * One transaction.
 */
export const REDERIVE_SQL: readonly string[] = [
  // To the precision the cache keeps: 3 decimals for a 3-decimal currency, 2
  // otherwise (#926), so a recovered dinar balance keeps its fils. Written out,
  // not interpolated: FinchCore's ContractDumpTests compares this source text with
  // its own, splitting on backticks (so none in these comments). contract-dump.test.ts
  // pins it to balanceDigitsSql.
  `UPDATE accounts SET current_balance = ROUND(COALESCE((
     SELECT SUM(p.amount) FROM postings p JOIN entries e ON e.id = p.entry_id
      WHERE p.account_id = accounts.id AND e.status = 'confirmed'), 0), CASE WHEN accounts.currency IN ('BHD','IQD','JOD','KWD','LYD','OMR','TND') THEN 3 ELSE 2 END)`,
  `DELETE FROM entries_fts`,
  `INSERT INTO entries_fts (id, description, notes)
     SELECT id, COALESCE(description, ''), COALESCE(notes, '') FROM entries`,
  `UPDATE entries SET pending_kind = NULL WHERE status <> 'pending' AND pending_kind IS NOT NULL`,
  `UPDATE entries SET pending_kind = CASE WHEN date > ? THEN 'upcoming' ELSE 'due' END
    WHERE status = 'pending' AND pending_kind IS NULL`,
];

export async function rederive(db: SqliteDriver, now: string): Promise<void> {
  const exec = execFor(db);
  const today = now.slice(0, 10);
  await exec('BEGIN IMMEDIATE');
  try {
    for (const sql of REDERIVE_SQL) await exec(sql, sql.includes('?') ? [today] : []);
    await exec('COMMIT');
  } catch (e) {
    await exec('ROLLBACK');
    throw e;
  }
}

/**
 * Canonical JSON (§5.3), for every JSON value written into a shared column:
 * object keys sorted by UTF-16 code unit, no whitespace, integers only (no
 * exponent or fraction), `/` not escaped. FinchCore's CanonicalJSON matches it
 * on the shared vector in contract/fixtures/canonical-json.json.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') {
    // Up to 2^53 inclusive: every such integer is exact, and 2^53 is the lineage's
    // sentinel (§7.1). Above it two integers can share one number.
    if (!Number.isInteger(value) || Math.abs(value) > 2 ** 53) throw new Error(`canonical JSON holds integers up to 2^53 only, got ${value}`);
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort(); // default sort: UTF-16 code units
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(obj[k])).join(',') + '}';
  }
  throw new Error(`canonical JSON can't hold ${typeof value}`);
}
