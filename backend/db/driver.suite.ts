// Behaviour pins for the cross-runtime SQLite shim (backend/db/core/driver.ts),
// shared by the Bun runner (driver.test.ts, over bun:sqlite) and the Node
// runner (scripts/run-driver-node-tests.ts, over better-sqlite3 — what
// production runs). The Exec shim has to decide — without asking the SQL
// parser — whether a statement is a query (route to .all()) or a write (route
// to .run()). Getting it wrong throws on better-sqlite3 ("This statement
// does not return data. Use run() instead") and silently returns [] on
// bun:sqlite, which is a test-green-but-prod-red trap. Assertions are about
// *behaviour* (no throw, return value shape) and use node:assert/strict, so
// the same cases run under either test runner and either engine.
//
// Keep this file free of `bun:test` and of test-utils (which imports it): the
// Node runner loads it without Bun.

import assert from 'node:assert/strict';
import { openDb, execFor, applyPragmaBootstrap } from './core/driver';
import { applySchema } from './core/schema';
import type { SqliteDriver } from './core/driver';

export interface DriverCase {
  name: string;
  fn: () => Promise<void> | void;
}

/** A fresh in-memory DB with the PRAGMA bootstrap and the canonical schema.
 *  Local rather than `core/test-utils` because that module registers a
 *  bun:test afterEach hook and cannot be loaded under Node. */
async function freshDb(): Promise<{ exec: ReturnType<typeof execFor>; close: () => void }> {
  const driver: SqliteDriver = await openDb(':memory:');
  applyPragmaBootstrap(driver);
  const exec = execFor(driver);
  await applySchema(exec);
  return { exec, close: () => driver.close() };
}

export const driverCases: readonly DriverCase[] = [
  {
    name: 'execFor: PRAGMA setter goes through .run() (no "use run() instead" error)',
    fn: async () => {
      // The repro for the 500s in /api/state, /api/mutate, /api/db-info. The
      // 2026-06-06 migration step `PRAGMA foreign_keys = OFF` was being routed
      // to .all() by the prefix heuristic, which better-sqlite3 rejects. The
      // fix consults stmt.reader first; this test pins the no-throw contract
      // that the migration relies on.
      const { exec, close } = await freshDb();
      try {
        // Setter form: `PRAGMA name = value` does not return rows.
        assert.deepEqual(await exec('PRAGMA foreign_keys = OFF'), []);
        // Restore for the rest of the suite / future opens.
        assert.deepEqual(await exec('PRAGMA foreign_keys = ON'), []);
      } finally {
        close();
      }
    },
  },
  {
    name: 'execFor: PRAGMA getter (table_info) still returns rows through .all()',
    fn: async () => {
      // The getter form `PRAGMA name` (no `=`) returns rows. Make sure the
      // reader-based routing didn't accidentally turn every PRAGMA into a no-op.
      const { exec, close } = await freshDb();
      try {
        const rows = await exec("PRAGMA table_info('entries')");
        assert.ok(Array.isArray(rows));
        assert.ok(rows.length > 0);
        assert.ok(rows.some((r) => String(r.name) === 'id'));
      } finally {
        close();
      }
    },
  },
  {
    name: 'execFor: SELECT still returns rows',
    fn: async () => {
      const { exec, close } = await freshDb();
      try {
        assert.deepEqual(await exec('SELECT 1 AS n'), [{ n: 1 }]);
      } finally {
        close();
      }
    },
  },
  {
    name: 'execFor: write statements (INSERT/UPDATE/DELETE/ALTER) return []',
    fn: async () => {
      // Each write must go through .run() and produce an empty result rowset,
      // regardless of whether better-sqlite3's reader flag or the prefix
      // heuristic made the routing decision. A regression to the prefix-only
      // path would re-break this for PRAGMA setters.
      const { exec, close } = await freshDb();
      try {
        // ALTER is the simplest write that doesn't need a seed row.
        assert.deepEqual(await exec('ALTER TABLE categories RENAME TO categories_tmp'), []);
        assert.deepEqual(await exec('ALTER TABLE categories_tmp RENAME TO categories'), []);
      } finally {
        close();
      }
    },
  },
  {
    name: 'execFor: multi-statement batch is routed through db.exec() (not prepared)',
    fn: async () => {
      // The canonical SCHEMA string and the PRAGMA bootstrap qualify. They
      // shouldn't go through the per-statement prepare path because each
      // statement is independent — e.g. a `; ` in the middle would otherwise
      // confuse the prepared statement.
      const driver = await openDb(':memory:');
      const exec = execFor(driver);
      try {
        await exec('CREATE TABLE t (id INTEGER PRIMARY KEY); CREATE INDEX i_t ON t(id);');
        const rows = await exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 't'");
        assert.deepEqual(rows, [{ name: 't' }]);
      } finally {
        driver.close();
      }
    },
  },
  {
    name: 'execFor: applyPragmaBootstrap + applySchema together produce a usable DB',
    fn: async () => {
      // Sanity end-to-end: bootstrap → schema → the tables exist. If the
      // shim mishandles the PRAGMA setters in the bootstrap, the subsequent
      // FK-using CREATE TABLE statements will fail.
      const driver = await openDb(':memory:');
      const exec = execFor(driver);
      try {
        applyPragmaBootstrap(driver);
        await applySchema(exec);
        const tables = await exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
        const names = tables.map((r) => String(r.name));
        // Spot-check the core tables the queries/ layer depends on.
        assert.ok(names.includes('entries'));
        assert.ok(names.includes('postings'));
        assert.ok(names.includes('accounts'));
        assert.ok(names.includes('categories'));
      } finally {
        driver.close();
      }
    },
  },
  {
    name: 'execFor: a single-statement PRAGMA setter actually executes (every engine build)',
    fn: async () => {
      // Regression pin for the CI-only cutover failures: the bun:sqlite fallback
      // used to route PRAGMA setters through `.all()`, which executes them on the
      // macOS build but NOT on the Linux build — the migration dances' FK toggles
      // silently no-opped there. Setters must go through `.run()`.
      const driver = await openDb(':memory:');
      const exec = execFor(driver);
      try {
        applyPragmaBootstrap(driver); // foreign_keys = ON
        assert.deepEqual(await exec('PRAGMA foreign_keys'), [{ foreign_keys: 1 }]);
        await exec('PRAGMA foreign_keys = OFF'); // single statement → prepare path
        assert.deepEqual(await exec('PRAGMA foreign_keys'), [{ foreign_keys: 0 }]);
        await exec('PRAGMA foreign_keys = ON');
        assert.deepEqual(await exec('PRAGMA foreign_keys'), [{ foreign_keys: 1 }]);
      } finally {
        driver.close();
      }
    },
  },
  {
    name: 'applyPragmaBootstrap pins modern ALTER semantics on every engine build',
    fn: async () => {
      // The bun:sqlite DEFAULT for legacy_alter_table differs by BUILD (macOS ON,
      // Linux OFF), which made the cutover's rebuild dances pass locally and fail
      // in CI. The bootstrap pins it OFF so every environment — including this
      // test suite — runs the strict re-parse semantics; the dances opt into
      // legacy mode around their RENAMEs explicitly.
      const driver = await openDb(':memory:');
      const exec = execFor(driver);
      try {
        applyPragmaBootstrap(driver);
        assert.deepEqual(await exec('PRAGMA legacy_alter_table'), [{ legacy_alter_table: 0 }]);
      } finally {
        driver.close();
      }
    },
  },
  {
    name: 'execFor: looksMultiStatement ignores semicolons inside quoted identifiers',
    fn: async () => {
      const driver = await openDb(':memory:');
      const exec = execFor(driver);
      try {
        // A semicolon inside "..." / `...` / [...] is part of the identifier, not a
        // statement terminator: the query must be prepared (rows returned), not
        // sent to db.exec() (which returns []).
        assert.deepEqual(await exec('SELECT 1 AS "a; b"'), [{ 'a; b': 1 }]);
        assert.deepEqual(await exec('SELECT 1 AS `a; b`'), [{ 'a; b': 1 }]);
        assert.deepEqual(await exec('SELECT 1 AS [a; b]'), [{ 'a; b': 1 }]);
      } finally {
        driver.close();
      }
    },
  },
  {
    name: 'execFor: looksMultiStatement handles mixed quotes, escaped quotes and comment apostrophes',
    fn: async () => {
      const driver = await openDb(':memory:');
      const exec = execFor(driver);
      try {
        // A double-quoted identifier (an alias here — better-sqlite3 rejects a
        // double-quoted string where a column is expected) containing an
        // apostrophe must not start a single-quoted string, and the string
        // after it keeps its semicolon.
        assert.deepEqual(await exec(`SELECT 1 AS "it's", 'a; b' AS sq`), [{ "it's": 1, sq: 'a; b' }]);
        // Doubled quotes are escapes inside strings and identifiers.
        assert.deepEqual(await exec(`SELECT 'it''s; ok' AS a, 1 AS "say ""hi; there"""`), [
          { a: "it's; ok", 'say "hi; there"': 1 },
        ]);
        // Block and line comments with apostrophes/semicolons don't trip the check.
        assert.deepEqual(await exec('SELECT 1 AS n /* ; */'), [{ n: 1 }]);
        assert.deepEqual(await exec("SELECT 1 AS n /* don't; */ -- won't; \n"), [{ n: 1 }]);
        // An apostrophe in a block comment must not swallow a terminator after it.
        await exec("CREATE TABLE bc_t (id INTEGER) /* don't */; INSERT INTO bc_t VALUES (1)");
        assert.deepEqual(await exec('SELECT id FROM bc_t'), [{ id: 1 }]);
        // A real multi-statement batch whose comments contain apostrophes is still
        // batched (the comment's ' must not swallow the terminator).
        await exec(
          "CREATE TABLE lms_t (id INTEGER); -- don't\nINSERT INTO lms_t VALUES (1); -- won't\nINSERT INTO lms_t VALUES (2)",
        );
        assert.deepEqual(await exec('SELECT id FROM lms_t ORDER BY id'), [{ id: 1 }, { id: 2 }]);
        // Two line comments' apostrophes must not pair up and hide the terminator
        // between them.
        await exec('CREATE TABLE lc_t (id INTEGER)');
        await exec("INSERT INTO lc_t VALUES (1) -- don't\n; INSERT INTO lc_t VALUES (2) -- won't\n");
        assert.deepEqual(await exec('SELECT id FROM lc_t ORDER BY id'), [{ id: 1 }, { id: 2 }]);
      } finally {
        driver.close();
      }
    },
  },
];
