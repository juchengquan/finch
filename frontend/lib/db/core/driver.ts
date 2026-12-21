// Cross-runtime SQLite driver. Picks the native engine for the current runtime
// and exposes a minimal shape both ship with. The `Exec` shim (`execFor` below)
// keeps the async query layer running unchanged through either engine.
//
// Engines:
//   - bun:sqlite (Bun, built-in) — used when bun test / bun dev runs the server.
//   - better-sqlite3 (Node, native binding) — production server runtime.
//
// Both expose synchronous `prepare → all/run`, `exec(sql)` for multi-statement
// strings, and a compatible enough `close()`. PRAGMA setting goes through
// the universal `exec('PRAGMA …')` rather than each engine's bespoke
// `pragma()` shape, so the same code drives both.
//
// See plans/FILE_BACKED_DB_PLAN.md §2.3 for the verified findings + §8.2 for
// why we settled on this two-engine pair instead of one.

import type { Exec, Row, SqlBind } from './repo';

/** The slice of either driver we depend on. Keep it tight — engine-specific
 *  features (pragma()/wal_checkpoint(...)) go through `exec(sql)`. */
export interface SqliteDriver {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

export interface SqliteStatement {
  all(...binds: unknown[]): Row[];
  run(...binds: unknown[]): unknown;
}

/** Open a file-backed (or `:memory:`) SQLite database. The returned driver
 *  is sync; callers wrap it with `execFor` to get the async `Exec` shape the
 *  query layer expects. */
export async function openDb(file: string, opts?: OpenOptions): Promise<SqliteDriver> {
  const bunVersion = (process as { versions?: { bun?: string } }).versions?.bun;
  if (bunVersion) {
    const { Database } = await import('bun:sqlite');
    if (!opts) return closesFully(new Database(file) as unknown as SqliteDriver);
    const db = closesFully(
      (opts.readonly
        ? new Database(file, { readonly: true })
        : new Database(file, { readwrite: true, create: false })) as unknown as SqliteDriver,
    );
    try {
      db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(opts.busyTimeoutMs))}`);
    } catch (err) {
      db.close();
      throw err;
    }
    return db;
  }
  const mod = (await import('better-sqlite3')) as unknown as {
    default: new (
      path: string,
      options?: { readonly?: boolean; fileMustExist?: boolean; timeout?: number },
    ) => SqliteDriver;
  };
  if (!opts) return new mod.default(file);
  return new mod.default(file, {
    readonly: opts.readonly,
    fileMustExist: true,
    timeout: Math.max(0, Math.floor(opts.busyTimeoutMs)),
  });
}

interface Finalizable {
  finalize?: () => void;
}

/** bun:sqlite's close() leaves the connection open, unseen, while any
 *  statement made by prepare() is unfinalized: the file and its -shm stay
 *  mapped, and once a swap has removed that -shm, the next open of the same
 *  file fails with SQLITE_IOERR_VNODE. better-sqlite3's close() finalizes
 *  every statement. So, on bun, close() finalizes every statement this
 *  connection made that execFor hasn't already (execFor finalizes its own,
 *  so a long-lived connection doesn't hold on to them). */
function closesFully(db: SqliteDriver): SqliteDriver {
  const open = new Set<Finalizable>();
  const prepare = db.prepare.bind(db);
  const close = db.close.bind(db);
  db.prepare = (sql: string) => {
    const stmt = prepare(sql);
    open.add(stmt as Finalizable);
    return stmt;
  };
  (db as SqliteDriver & { [UNTRACK]?: (s: unknown) => void })[UNTRACK] = (s) => open.delete(s as Finalizable);
  (db as SqliteDriver & { [OPEN]?: Set<Finalizable> })[OPEN] = open;
  db.close = () => {
    for (const stmt of open) {
      try {
        stmt.finalize?.();
      } catch {
        /* already finalized */
      }
    }
    open.clear();
    close();
  };
  return db;
}

const UNTRACK = Symbol('finch.driver.untrack');
const OPEN = Symbol('finch.driver.open');

/** Test-only: how many statements a bun connection holds unfinalized; -1 on
 *  better-sqlite3, which has nothing to finalize. */
export function _openStatementCountForTests(db: SqliteDriver): number {
  return (db as SqliteDriver & { [OPEN]?: Set<Finalizable> })[OPEN]?.size ?? -1;
}

/** Prepare, run once and finalize a statement made outside execFor (a
 *  `VACUUM INTO`), so a long-lived connection doesn't hold it until close. */
export function runOnce(db: SqliteDriver, sql: string, ...binds: unknown[]): void {
  const stmt = db.prepare(sql);
  try {
    stmt.run(...binds);
  } finally {
    done(db, stmt);
  }
}

/** `runOnce` for a statement that returns rows. */
export function allOnce(db: SqliteDriver, sql: string, ...binds: unknown[]): Row[] {
  const stmt = db.prepare(sql);
  try {
    return stmt.all(...binds);
  } finally {
    done(db, stmt);
  }
}

/** `allOnce` with every integer read as a `bigint`, never rounded through a
 *  double (bun:sqlite and better-sqlite3 both offer `safeIntegers`): the
 *  contract dump writes 64-bit integers exactly (contract design §5.3). */
export function allOnceLossless(db: SqliteDriver, sql: string, ...binds: unknown[]): Row[] {
  const stmt = db.prepare(sql) as SqliteStatement & { safeIntegers?: (on: boolean) => unknown };
  try {
    if (typeof stmt.safeIntegers !== 'function') throw new Error('this SQLite driver cannot read integers losslessly');
    stmt.safeIntegers(true);
    return stmt.all(...binds);
  } finally {
    done(db, stmt);
  }
}

/** Finalize a statement execFor is done with (bun only; better-sqlite3
 *  statements have no finalize and need none). */
function done(db: SqliteDriver, stmt: unknown): void {
  const f = stmt as Finalizable;
  if (typeof f.finalize !== 'function') return;
  f.finalize();
  (db as SqliteDriver & { [UNTRACK]?: (s: unknown) => void })[UNTRACK]?.(stmt);
}

/** An open of an EXISTING file, for the version probe
 *  (plans/2026-12-15-contract-and-versions-design.md §2.1): never creates it,
 *  waits `busyTimeoutMs` on a lock, and sets nothing else, so it writes no
 *  pragma to the file. Without options, `openDb` is the ordinary open. */
export interface OpenOptions {
  readonly: boolean;
  busyTimeoutMs: number;
}

/** Return the name of the SQLite engine actually loaded, for diagnostics. */
export function driverName(): 'bun:sqlite' | 'better-sqlite3' {
  return (process as { versions?: { bun?: string } }).versions?.bun
    ? 'bun:sqlite'
    : 'better-sqlite3';
}

/** Strip string literals, quoted identifiers and comments in a single pass so
 *  semicolons inside them are ignored. A scanner (not separate regex passes)
 *  gets mixed quotes right — `"it's"` followed by `'a; b'`, or an apostrophe in
 *  a comment — where one regex can consume the other region's delimiter. */
function stripSqlLiteralsAndComments(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "'" || c === '"' || c === '`') {
      // Quoted string/identifier; a doubled quote is an escaped quote.
      i++;
      while (i < sql.length) {
        if (sql[i] === c) {
          if (sql[i + 1] === c) {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      out += ' ';
      continue;
    }
    if (c === '[') {
      // Bracket-quoted identifier: ends at the first ']'.
      i++;
      while (i < sql.length && sql[i] !== ']') i++;
      if (i < sql.length) i++;
      out += ' ';
      continue;
    }
    if (c === '-' && next === '-') {
      // Line comment: to the end of the line.
      i += 2;
      while (i < sql.length && sql[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (c === '/' && next === '*') {
      // Block comment: to the closing */ (or end).
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      if (i < sql.length) i += 2;
      out += ' ';
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function looksMultiStatement(sql: string): boolean {
  // A real terminator followed by more non-whitespace content = multi-statement.
  return /;\s*\S/.test(stripSqlLiteralsAndComments(sql));
}

/** Wrap the sync driver in the async `Exec` shape the existing query layer
 *  uses. Routes single-statement SQL through `prepare` (query → `.all()`,
 *  write → `.run()`); multi-statement schema strings (only the canonical
 *  `SCHEMA` string and the PRAGMA bootstrap qualify) take the engine's
 *  `db.exec(sql)` batch path. */
export function execFor(db: SqliteDriver): Exec {
  return async (sql: string, bind?: SqlBind) => {
    if ((!bind || bind.length === 0) && looksMultiStatement(sql)) {
      db.exec(sql);
      return [];
    }
    const stmt = db.prepare(sql);
    try {
      return runStatement(stmt, sql, bind);
    } finally {
      done(db, stmt);
    }
  };
}

function runStatement(stmt: SqliteStatement, sql: string, bind?: SqlBind): Row[] {
  const args = (bind ?? []) as unknown[];
  // Ask the engine whether the prepared statement returns data. better-sqlite3
  // exposes a `reader` flag (true for SELECT / PRAGMA-getter / EXPLAIN /
  // RETURNING-bearing writes, false for INSERT / UPDATE / DELETE / DDL /
  // PRAGMA-setter); the engine's own answer is the ground truth, so the
  // PRAGMA-setter pitfall (`.all()` throws "This statement does not return
  // data. Use run() instead") can't trip us up. bun:sqlite doesn't expose
  // `reader`, so fall through to the prefix heuristic for that engine.
  const reader = (stmt as { reader?: boolean }).reader;
  if (reader === true) {
    return stmt.all(...args) as Row[];
  }
  if (reader === false) {
    stmt.run(...args);
    return [];
  }
  // Fallback heuristic for engines without `reader` (bun:sqlite).
  // PRAGMA *setters* (`PRAGMA foreign_keys = OFF`) MUST go through `.run()`:
  // whether `.all()` also executes a setter is engine-BUILD-specific —
  // macOS bun:sqlite does, the Linux build does not, which silently
  // no-opped the cutover dances' FK toggles in CI (FK-constrained DROPs and
  // RENAMEs then failed mid-dance). `.run()` executes on every build.
  if (/^\s*PRAGMA\b/i.test(sql) && sql.includes('=')) {
    stmt.run(...args);
    return [];
  }
  // Anything starting with SELECT / EXPLAIN / WITH returns rows, as does a
  // PRAGMA *getter* (`PRAGMA foreign_keys`, `PRAGMA table_info(…)`); the
  // remaining statements are writes.
  if (/^\s*(SELECT|PRAGMA|EXPLAIN|WITH)\b/i.test(sql)) {
    return stmt.all(...args) as Row[];
  }
  stmt.run(...args);
  return [];
}

/** The PRAGMA bootstrap from FILE_BACKED_DB_PLAN §3.1. Idempotent;
 *  re-asserted on every connection because foreign_keys / journal_mode are
 *  per-connection in SQLite. */
export function applyPragmaBootstrap(db: SqliteDriver): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous  = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA legacy_alter_table = OFF;
    PRAGMA temp_store   = MEMORY;
    PRAGMA cache_size   = -8000;
  `);
  // legacy_alter_table is pinned OFF (modern ALTER semantics: RENAME re-parses
  // every trigger/view) because the DEFAULT differs by bun:sqlite BUILD —
  // macOS ships ON, Linux ships OFF — which made the cutover's rebuild dances
  // pass locally and fail in CI. Pinning it here makes every environment run
  // the strict semantics; the dances explicitly toggle it ON around their
  // RENAMEs (see CATEGORIES_UPGRADE).
}
