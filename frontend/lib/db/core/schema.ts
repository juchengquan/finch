// The full relational schema from plans/database_design_en.md, adapted for the
// browser sqlite-wasm runtime. Deliberate, documented deviations from the doc:
//   - Primary keys reuse the app's existing string ids (e.g. 'food', 'cc') as
//     TEXT PKs rather than UUIDs, so the migration can keep the current UI
//     lookups (catById/acctById) working slice by slice. New rows get generated
//     ids. (Doc §3.1 prefers UUIDs; not required for a single-device file.)
//   - `date` columns are ISO `YYYY-MM-DD` (the app's existing format), not the
//     doc's `YYYY/MM/DD`. strftime('%Y-%m', date) still works for summaries.
//
// One file holds ALL ledgers; every per-ledger table carries `ledger_id`.

import { ENTRIES_SCHEMA, CATEGORIES_UPGRADE } from './entries-schema';
import { repairQuarterlyStartDays } from './repair-quarterly-start-day';
import { nowIso } from '../domain/_shared/clock';
import { SCHEMA_VERSION, FROZEN_VERSION, MIN_READER_VERSION, CONTRACT_SCHEMA_DDL, BASELINE_DDL } from './contract.generated';
import { readContractVersion } from './contract-runner';
import { randomUUID } from 'node:crypto';

// Receipt attachments for the double-entry entries layer (PR B). Same
// pointer-only design as transaction_attachments (RECEIPT_PHOTOS_PLAN §2),
// which it replaces at cutover; rel_path stays server-internal.
// Also consumed by legacyFixtureDb() in cutover.test.ts.
export const ENTRY_ATTACHMENTS_DDL = `
CREATE TABLE IF NOT EXISTS entry_attachments (
  id                TEXT PRIMARY KEY,
  ledger_id         TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
  entry_id          TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  kind              TEXT NOT NULL CHECK(kind IN ('image','pdf')),
  rel_path          TEXT NOT NULL,
  mime_type         TEXT NOT NULL,
  byte_size         INTEGER NOT NULL,
  sha256            TEXT NOT NULL,
  original_filename TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_eattach_entry  ON entry_attachments(entry_id);
CREATE INDEX IF NOT EXISTS idx_eattach_ledger ON entry_attachments(ledger_id);`;

// FTS over entries.description + notes (replaces transactions_fts at cutover).
// Also consumed by legacyFixtureDb() in cutover.test.ts.
export const ENTRIES_FTS_DDL = `
CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(
  id UNINDEXED,
  description,
  notes,
  tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS tr_entry_fts_insert AFTER INSERT ON entries BEGIN
  INSERT INTO entries_fts (id, description, notes)
  VALUES (NEW.id, COALESCE(NEW.description, ''), COALESCE(NEW.notes, ''));
END;
CREATE TRIGGER IF NOT EXISTS tr_entry_fts_delete AFTER DELETE ON entries BEGIN
  DELETE FROM entries_fts WHERE id = OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS tr_entry_fts_update AFTER UPDATE OF description, notes ON entries BEGIN
  UPDATE entries_fts SET description = COALESCE(NEW.description, ''), notes = COALESCE(NEW.notes, '')
   WHERE id = NEW.id;
END;`;

// The DDL of a brand-new ledger is the contract's (contract/schema.sql, generated
// into contract.generated.ts), the same text FinchCore creates a new ledger from
// (plans/2026-12-15-contract-and-versions-design.md §4.4). It is used ONLY for
// fresh files: an existing ledger changes only through the frozen MIGRATIONS
// below and then the contract steps (core/upgrade.ts). The web's own canonical
// SCHEMA, as it stood at 2026-10-19, is kept for the record as the first part of
// contract/steps/20261216T000000Z/fixture/before.sql.
export const SCHEMA = CONTRACT_SCHEMA_DDL;

/** Create every object of a brand-new ledger. Fresh files only. */
export async function applySchema(exec: (sql: string, bind?: (string | number | null)[]) => Promise<unknown>): Promise<void> {
  await exec(SCHEMA);
}

type ExecFn = (sql: string, bind?: (string | number | null)[]) => Promise<Record<string, unknown>[]>;

// Versioning
// ----------
// Versions are ISO 8601 UTC datetimes (`YYYY-MM-DDTHH:MM:SSZ`) in db_metadata,
// compared byte-wise (plans/2026-12-15-contract-and-versions-design.md §1).
// No version is ever written lower: every stamp is a MAX(). What decides what
// runs is `contract_version`, the last contract step applied, which only this
// build and newer ones write; `schema_version` is a mirror of it kept for
// older builds, and nothing here decides anything from it. A ledger's floor
// (`min_reader_version` once it has a `contract_version`, else its
// `schema_version`) is the oldest build that can read it correctly.
// SCHEMA_VERSION is what this build stamps and the newest floor it reads:
// version-probe.ts checks the floor before open() or any import writes
// anything, and a ledger above it is refused, unchanged (server.ts).
//
// A fresh ledger is created from the contract's DDL and stamped (S2). An
// existing one goes through core/upgrade.ts: the frozen MIGRATIONS below run
// only while it has no `contract_version`, then stamp FROZEN_VERSION once;
// then the contract runner applies every step above its `contract_version`,
// the first being the baseline upgrade B (contract/steps/).
//
// SCHEMA_VERSION, FROZEN_VERSION and MIN_READER_VERSION (§1.3) are generated
// from contract/, like FinchCore's `Schema.version`, `Schema.frozenVersion`
// and `Schema.minReaderVersion`.
export { SCHEMA_VERSION, FROZEN_VERSION, MIN_READER_VERSION };
export const APP_NAME = 'finch';

// Schema changes made after the baseline, keyed by the version they upgrade TO.
// Applied in lex (== chronological) order for versions strictly greater than a
// database's recorded schema_version.
const MIGRATIONS: Record<string, string[] | ((exec: ExecFn) => Promise<void>)> = {
  // Data only, no shape change: quarterly and yearly templates carry on from the day
  // they actually ran. #817 moved their recurrence onto the start date's day, which
  // strands the history of every template saved with day_of_month = 1 (all of iOS's)
  // — and generateDueScheduled, run on every load, would book those dates again.
  // See repair-quarterly-start-day.ts. FinchCore runs the same repair as its
  // "2026-10-19-quarterly-start-day" migration.
  '2026-10-19T00:00:00Z': (exec) => repairQuarterlyStartDays(exec),
  // entries.pending_kind — which kind of pending a row is. Additive and nullable;
  // the refresh backfills it from the date, so no data migration is needed. An
  // hour past the account-fields bump because both land the same day and versions
  // are compared as strings.
  '2026-08-12T01:00:00Z': [
    'ALTER TABLE entries ADD COLUMN pending_kind TEXT',
    // Backfilled immediately: without it every existing pending row sits at
    // "pending + NULL" until the first refresh, which is indistinguishable from a bug
    // and forces readers back onto the date. date('now') is UTC and may be a day off
    // for a distant user; the first refresh runs on the device's wall day and fixes it.
    "UPDATE entries SET pending_kind = CASE WHEN date > date('now') THEN 'upcoming' ELSE 'due' END WHERE status = 'pending'",
    // The triggers that keep it correct from here on. Additive — which is the whole
    // reason the rule is a trigger and not a CHECK: CREATE TRIGGER applies to an
    // existing table, ALTER ... CHECK does not.
    "CREATE TRIGGER IF NOT EXISTS tr_entry_pending_kind_insert AFTER INSERT ON entries\nFOR EACH ROW WHEN NEW.pending_kind IS NOT (\n  CASE WHEN NEW.status <> 'pending' THEN NULL\n       WHEN NEW.date > date('now')  THEN 'upcoming'\n       ELSE 'due' END)\nBEGIN\n  UPDATE entries SET pending_kind =\n    CASE WHEN NEW.status <> 'pending' THEN NULL\n         WHEN NEW.date > date('now')  THEN 'upcoming'\n         ELSE 'due' END\n   WHERE id = NEW.id;\nEND",
    "CREATE TRIGGER IF NOT EXISTS tr_entry_pending_kind_update AFTER UPDATE OF status, date ON entries\nFOR EACH ROW WHEN NEW.pending_kind IS NOT (\n  CASE WHEN NEW.status <> 'pending' THEN NULL\n       WHEN NEW.date > date('now')  THEN 'upcoming'\n       ELSE 'due' END)\nBEGIN\n  UPDATE entries SET pending_kind =\n    CASE WHEN NEW.status <> 'pending' THEN NULL\n         WHEN NEW.date > date('now')  THEN 'upcoming'\n         ELSE 'due' END\n   WHERE id = NEW.id;\nEND",
  ],
  // Account detail fields (icon / notes / credit-card cycle / credit limit), plus
  // budgets.notes — one version bump covering both tables rather than two.
  // Purely additive and all nullable, so existing rows read as "unset" and no
  // backfill is needed. Ordered after the baseline columns here because ALTER
  // appends; the CREATE TABLE above groups them logically instead, which is the
  // same split every earlier additive migration has (column order is never
  // relied on — every query names its columns).
  '2026-08-12T00:00:00Z': [
    'ALTER TABLE accounts ADD COLUMN icon TEXT',
    'ALTER TABLE accounts ADD COLUMN notes TEXT',
    'ALTER TABLE accounts ADD COLUMN statement_day INTEGER',
    'ALTER TABLE accounts ADD COLUMN due_day INTEGER',
    'ALTER TABLE accounts ADD COLUMN credit_limit REAL',
    'ALTER TABLE accounts ADD COLUMN institution TEXT',
    'ALTER TABLE accounts ADD COLUMN account_last4 TEXT',
    'ALTER TABLE budgets ADD COLUMN notes TEXT',
    'ALTER TABLE budgets ADD COLUMN icon TEXT',
    'ALTER TABLE budgets ADD COLUMN color TEXT',
  ],
  // accounts.opening_balance_base shipped in the unrealized-FX work (#66) but the
  // SCHEMA_VERSION wasn't bumped, so databases created in the window between the
  // baseline and #66 report the baseline version yet lack the column — and
  // nothing healed them (CREATE TABLE IF NOT EXISTS can't add a column, and this
  // runner only replays versions strictly greater than the recorded one). This
  // ALTER closes that gap; it's idempotent (see runMigrationStmt) so it's a
  // no-op on files that already carry the column.
  '2026-06-05T00:00:00Z': ['ALTER TABLE accounts ADD COLUMN opening_balance_base REAL NOT NULL DEFAULT 0'],
  // Schema audit follow-ups:
  //   - new composite index serves rateToHub's (currency, date) lookups on
  //     every transaction write; the single-column idx_rate_currency it
  //     supersedes is dropped.
  //   - new (account_id, status) index for recomputeAccount.
  //   - budgets.tag_ids was declared but never read by any selector — drop it.
  //   - scheduled_templates.category_id FK swaps from RESTRICT to SET NULL so a
  //     category can be deleted even when a schedule references it (mirrors
  //     transactions.category_id). SQLite has no ALTER for FK clauses, so the
  //     table is rebuilt via the standard recreation dance.
  '2026-06-06T00:00:00Z': [
    'DROP INDEX IF EXISTS idx_rate_currency',
    'CREATE INDEX IF NOT EXISTS idx_rate_currency_date ON exchange_rates(currency, date DESC)',
    'CREATE INDEX IF NOT EXISTS idx_txn_account_status ON transactions(account_id, status)',
    'ALTER TABLE budgets DROP COLUMN tag_ids',
    // Rebuild scheduled_templates with the new FK. Each step is re-runnable:
    // the staging table is dropped first, the canonical re-create uses the
    // same column order as the CREATE TABLE above, and RENAME is the last
    // step so a partial failure leaves the original table intact.
    'PRAGMA foreign_keys = OFF',
    'DROP TABLE IF EXISTS scheduled_templates_new',
    `CREATE TABLE scheduled_templates_new (
       id                   TEXT PRIMARY KEY,
       ledger_id            TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
       name                 TEXT,
       description          TEXT,
       kind                 TEXT NOT NULL CHECK(kind IN ('income','expense','transfer')),
       amount               REAL,
       amount_varies        INTEGER NOT NULL DEFAULT 0,
       splits_enabled       INTEGER NOT NULL DEFAULT 0,
       account_id           TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
       from_account_id      TEXT REFERENCES accounts(id) ON DELETE RESTRICT,
       category_id          TEXT REFERENCES categories(id) ON DELETE SET NULL,
       frequency            TEXT NOT NULL CHECK(frequency IN ('once','daily','weekly','biweekly','monthly','quarterly','yearly')),
       day_of_month         INTEGER,
       day_of_week          INTEGER,
       start_date           TEXT NOT NULL,
       end_date             TEXT,
       next_run             TEXT,
       last_run             TEXT,
       auto_post            INTEGER NOT NULL DEFAULT 1,
       is_active            INTEGER NOT NULL DEFAULT 1,
       max_executions       INTEGER,
       installment_total    INTEGER,
       color                TEXT,
       created_at           TEXT NOT NULL,
       updated_at           TEXT NOT NULL
     )`,
    `INSERT INTO scheduled_templates_new (
       id, ledger_id, name, description, kind, amount, amount_varies, splits_enabled,
       account_id, from_account_id, category_id, frequency, day_of_month, day_of_week,
       start_date, end_date, next_run, last_run, auto_post, is_active, max_executions,
       installment_total, color, created_at, updated_at
     ) SELECT
       id, ledger_id, name, description, kind, amount, amount_varies, splits_enabled,
       account_id, from_account_id, category_id, frequency, day_of_month, day_of_week,
       start_date, end_date, next_run, last_run, auto_post, is_active, max_executions,
       installment_total, color, created_at, updated_at
     FROM scheduled_templates`,
    'DROP TABLE scheduled_templates',
    'ALTER TABLE scheduled_templates_new RENAME TO scheduled_templates',
    'CREATE INDEX IF NOT EXISTS idx_scheduled_ledger_active ON scheduled_templates(ledger_id, is_active) WHERE is_active = 1',
    'PRAGMA foreign_keys = ON',
  ],
  // Reconcile-to-statement (RECONCILE_PLAN). Three additive columns:
  //   - transactions.cleared_at: ticked-off-against-a-statement flag.
  //   - accounts.last_reconciled_at/_balance: the verified-correct checkpoint.
  // All nullable, defaulted via the migration runner's "duplicate column"
  // swallow rule (see isAlreadyAppliedError); safe to re-run on a file that
  // already carries them.
  '2026-06-07T00:00:00Z': [
    'ALTER TABLE transactions ADD COLUMN cleared_at TEXT',
    'ALTER TABLE accounts ADD COLUMN last_reconciled_at TEXT',
    'ALTER TABLE accounts ADD COLUMN last_reconciled_balance REAL',
  ],
  // Conditional rules engine (RULES_ENGINE_PLAN). A new rules table + its
  // index, plus the applied_rule_ids observability column on transactions.
  // CREATE TABLE/INDEX IF NOT EXISTS and ADD COLUMN are all idempotent under
  // the isAlreadyAppliedError swallow rule, so re-runs are safe.
  '2026-06-08T00:00:00Z': [
    `CREATE TABLE IF NOT EXISTS rules (
       id           TEXT PRIMARY KEY,
       ledger_id    TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
       name         TEXT,
       priority     INTEGER NOT NULL DEFAULT 100,
       condition    TEXT NOT NULL,
       actions      TEXT NOT NULL,
       is_active    INTEGER NOT NULL DEFAULT 1,
       run_on_edit  INTEGER NOT NULL DEFAULT 0,
       last_applied_at TEXT,
       created_at   TEXT NOT NULL,
       updated_at   TEXT NOT NULL
     )`,
    'CREATE INDEX IF NOT EXISTS idx_rules_ledger_active ON rules(ledger_id, is_active)',
    'ALTER TABLE transactions ADD COLUMN applied_rule_ids TEXT',
  ],
  // Dedup UNIQUE backstops (#5). De-dupe first so the index build can't fail on
  // a pre-existing file that already holds duplicates: keep the lowest rowid of
  // each colliding group, drop the rest. Both DELETEs are no-ops on a clean DB.
  // Equality here uses IS so NULL keys (e.g. a NULL transaction time) group
  // together for the cleanup — stricter than the index itself, which is the
  // safe direction (it only removes rows the index would also reject).
  '2026-06-09T00:00:00Z': [
    `DELETE FROM transactions WHERE rowid NOT IN (
       SELECT MIN(rowid) FROM transactions
       GROUP BY account_id, date, time, amount, description
     )`,
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_txn_dedup ON transactions(account_id, date, time, amount, description)',
    `DELETE FROM budgets WHERE rowid NOT IN (
       SELECT MIN(rowid) FROM budgets
       GROUP BY ledger_id, name, frequency, start_date
     )`,
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_budget_unique ON budgets(ledger_id, name, frequency, start_date)',
  ],
  // Review triage flag (INSPIRATION_IDEAS section 5.1). One additive column;
  // idempotent ADD COLUMN under the isAlreadyAppliedError swallow rule.
  '2026-06-10T00:00:00Z': [
    'ALTER TABLE transactions ADD COLUMN reviewed_at TEXT',
  ],
  // Receipt attachments (RECEIPT_PHOTOS_PLAN §2). New pointer-only table +
  // two indexes. Bytes live on the server filesystem, not in the DB. All
  // three statements are CREATE ... IF NOT EXISTS — idempotent under the
  // isAlreadyAppliedError swallow rule, so re-runs are safe.
  '2026-06-11T00:00:00Z': [
    `CREATE TABLE IF NOT EXISTS transaction_attachments (
       id                TEXT PRIMARY KEY,
       ledger_id         TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
       transaction_id    TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
       kind              TEXT NOT NULL CHECK(kind IN ('image','pdf')),
       rel_path          TEXT NOT NULL,
       mime_type         TEXT NOT NULL,
       byte_size         INTEGER NOT NULL,
       sha256            TEXT NOT NULL,
       original_filename TEXT,
       created_at        TEXT NOT NULL,
       updated_at        TEXT NOT NULL
     )`,
    'CREATE INDEX IF NOT EXISTS idx_attach_txn ON transaction_attachments(transaction_id)',
    'CREATE INDEX IF NOT EXISTS idx_attach_ledger ON transaction_attachments(ledger_id)',
  ],
  // Ledger CRUD cosmetic fields (LEDGER_CRUD_PLAN §2). Two additive nullable
  // columns; idempotent ADD COLUMN under the isAlreadyAppliedError swallow.
  '2026-06-12T00:00:00Z': [
    'ALTER TABLE ledgers ADD COLUMN color TEXT',
    'ALTER TABLE ledgers ADD COLUMN tagline TEXT',
  ],
  // Double-entry cutover, phase 1 (PR B / DOUBLE_ENTRY_PLAN §12): the DE core
  // tables/triggers + the categories equity upgrade + entry_attachments +
  // entries_fts land on existing files. Every statement is idempotent under
  // the isAlreadyAppliedError rule.
  // NOTE: ENTRIES_SCHEMA is listed first — it creates the entries/postings/
  // entry_tags tables that CATEGORIES_UPGRADE and subsequent steps reference.
  // The CATEGORIES_UPGRADE dance is replay-safe by construction (see its comment in entries-schema.ts).
  //
  // PR-C-FOLLOWUPS NOTE: the '2026-06-14' cutover (data-move + accounts-dance
  // + legacy-table drops) is intentionally absent. The project is pre-release
  // with no legacy databases to preserve, so the upgrade path is dead code;
  // the canonical SCHEMA above already carries the post-cutover shape. If a
  // pre-DE database ever needs to be carried forward, the cutover code lives
  // in git history at the DE PR C merge commit and can be reinstated behind a
  // versioned MIGRATIONS entry.
  '2026-06-13T00:00:00Z': [
    ENTRIES_SCHEMA,
    ...CATEGORIES_UPGRADE,
    ENTRY_ATTACHMENTS_DDL,
    ENTRIES_FTS_DDL,
  ],
  // Group colors (iOS-first UI; engine parity): nullable, additive.
  '2026-07-17T00:00:00Z': [
    'ALTER TABLE budget_groups ADD COLUMN color TEXT',
    'ALTER TABLE account_groups ADD COLUMN color TEXT',
  ],
  // Income budgets (goals) now track progress from real transactions matched by
  // account/category/tag/merchant. Re-add tag_ids (dropped 2026-06-06) + add
  // counterparty_ids. Additive + nullable (NULL = unconstrained).
  '2026-07-21T00:00:00Z': [
    'ALTER TABLE budgets ADD COLUMN tag_ids TEXT',
    'ALTER TABLE budgets ADD COLUMN counterparty_ids TEXT',
  ],
  // Link a posted transaction to the scheduled occurrence it fulfils, so the
  // occurrence resolves even when the transaction carries a different date.
  '2026-07-22T00:00:00Z': [
    'ALTER TABLE entries ADD COLUMN occurrence_date TEXT',
  ],
  // #533 ("global merchants", schema 2026-07-20) dropped counterparties.ledger_id
  // from the baseline DDL but shipped NO migration — databases created before it
  // still carry the per-ledger table, and every NEW-merchant insert fails its
  // NOT NULL constraint ("SQLite error 19"). Existing merchants resolve by name
  // without inserting, which is how this hid. Guarded rebuild via the standard
  // recreation dance; a no-op on databases that are already global. Keyed AFTER
  // 07-22 because affected files were already re-stamped to 2026-07-22 by the
  // later entries, and this runner only replays versions strictly greater than
  // the recorded one.
  '2026-07-23T00:00:00Z': async (exec) => {
    const cols = await exec(`PRAGMA table_info(counterparties)`);
    if (!cols.some((r) => String(r.name) === 'ledger_id')) return;
    for (const sql of [
      'PRAGMA foreign_keys = OFF',
      'DROP TABLE IF EXISTS counterparties_new',
      `CREATE TABLE counterparties_new (
         id                TEXT PRIMARY KEY,
         name              TEXT NOT NULL COLLATE NOCASE,
         is_verified       INTEGER NOT NULL DEFAULT 0,
         created_at        TEXT NOT NULL,
         updated_at        TEXT NOT NULL
       )`,
      `INSERT INTO counterparties_new (id,name,is_verified,created_at,updated_at)
         SELECT id,name,is_verified,created_at,updated_at FROM counterparties`,
      'DROP TABLE counterparties',
      'ALTER TABLE counterparties_new RENAME TO counterparties',
      'CREATE INDEX IF NOT EXISTS idx_counterparty_name ON counterparties(name)',
      'PRAGMA foreign_keys = ON',
    ])
      await exec(sql);
  },
  // A budget cycle's turnover time. Additive + nullable: NULL means midnight,
  // which is exactly what every existing budget already does.
  '2026-08-01T00:00:00Z': [
    'ALTER TABLE budgets ADD COLUMN start_time TEXT',
    'ALTER TABLE budgets ADD COLUMN end_time TEXT',
  ],
  // A purchase paid from several accounts takes a single category. The rules
  // engine used to break that (its `split` action ignored the account leg count),
  // and the projection copies an entry's whole `splits` array onto every
  // account-leg row — so such an entry had its categories summed once per payment
  // leg, and a budget alerted at twice the real spend.
  //
  // The shape is now refused at write time, which strands any row already in it:
  // rebuildEntry rebuilds legs when legs are provided OR the date changes, and
  // validates the result, so changing the date carries the forbidden shape forward
  // and throws. Merge each such entry's plain category legs into the dominant one
  // (largest |amount_base|) — already the single category the projection displays
  // for it — preserving the total so the entry re-seals. Equity legs (the sys:fx
  // residue) are not part of the split and are left alone.
  '2026-08-03T00:00:00Z': async (exec) => {
    // Tolerate a partial database, the way the counterparties rebuild above does:
    // migrate() is exercised against minimal fixtures that carry only the tables a
    // given migration touches, so this must be a no-op when there is nothing to
    // scan rather than throwing "no such table".
    const present = await exec(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('entries','postings','categories')`,
      [],
    );
    if (present.length < 3) return;
    const bad = await exec(
      `SELECT e.id AS id FROM entries e
        WHERE (SELECT COUNT(*) FROM postings p
                WHERE p.entry_id = e.id AND p.account_id IS NOT NULL) > 1
          AND (SELECT COUNT(*) FROM postings p JOIN categories c ON c.id = p.category_id
                WHERE p.entry_id = e.id AND c.kind != 'equity') > 1`,
      [],
    );
    for (const row of bad) {
      const entryId = String(row.id);
      const legs = await exec(
        `SELECT p.id AS pid, p.amount_base AS ab FROM postings p JOIN categories c ON c.id = p.category_id
          WHERE p.entry_id = ? AND c.kind != 'equity'
          ORDER BY ABS(p.amount_base) DESC, p.sort_order`,
        [entryId],
      );
      if (legs.length === 0) continue;
      const total = legs.reduce((sum, l) => sum + Number(l.ab), 0);
      // Postings on a sealed entry are immutable, so unseal, merge, reseal. The
      // total is unchanged, so the seal's balance check still passes.
      await exec('UPDATE entries SET sealed = 0 WHERE id = ?', [entryId]);
      for (const l of legs.slice(1)) await exec('DELETE FROM postings WHERE id = ?', [String(l.pid)]);
      // A category leg is always in ledger base, so `amount` mirrors it.
      await exec('UPDATE postings SET amount = ?, amount_base = ? WHERE id = ?',
        [total, total, String(legs[0].pid)]);
      await exec('UPDATE entries SET sealed = 1 WHERE id = ?', [entryId]);
    }
  },
};

// Additive migrations (ALTER TABLE ADD COLUMN, CREATE ... IF NOT EXISTS) must be
// safe to replay on a database that already carries the change — the baseline
// shipped several shape changes without a version bump, so a file's recorded
// version no longer reliably distinguishes "needs this" from "already has it".
// Swallow only the SQLite errors that mean "the target already exists"; anything
// else is a real migration failure and propagates.
function isAlreadyAppliedError(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message ?? err);
  // NEVER swallow a trigger/view re-parse failure. Under modern ALTER
  // semantics a RENAME re-parses every trigger; a failure surfaces as
  // "error in trigger X: no such table/column …" — which the patterns below
  // would otherwise match, silently skipping the RENAME and leaving the
  // table MISSING (this is exactly how the cutover broke on Linux CI while
  // passing on macOS, whose bun:sqlite build defaulted to legacy ALTER
  // semantics). A re-parse failure is a real migration failure: abort.
  if (/error in (trigger|view)/i.test(msg)) return false;
  // - "duplicate column name" — ADD COLUMN re-run
  // - "already exists" — CREATE TABLE / INDEX / TRIGGER re-run
  // - "no such column" — DROP COLUMN re-run after the column is gone
  // - "no such table/index" — DROP / table-recreation step where the target
  //   was already cleaned up, or an ADD COLUMN on a table the file doesn't
  //   have yet: the baseline upgrade's convergence, after the frozen list
  //   (core/upgrade.ts), then creates that table whole, column included.
  return /duplicate column name|already exists|no such (column|table|index)/i.test(msg);
}

async function runMigrationStmt(exec: ExecFn, sql: string): Promise<void> {
  try {
    await exec(sql);
  } catch (err) {
    if (isAlreadyAppliedError(err)) return;
    throw err;
  }
}

// Read the package version once so the metadata row reports it on import.
function appVersion(): string {
  try {
    // The package.json is at the import root via the @/* alias.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pkg = require('@/package.json') as { version?: string };
    return String(pkg.version ?? '0.0.0');
  } catch {
    return '0.0.0';
  }
}

/** Insert the metadata row, stamped `schemaVersion`, when it is missing; on an
 *  existing row, record only which app last opened the file. It never writes
 *  a version there: a file a newer finch stamped keeps its stamp, and a
 *  version only ever goes up (S3, plans/2026-12-15-contract-and-versions-design.md §3.1). */
async function ensureMetadataRow(exec: ExecFn, schemaVersion: string): Promise<void> {
  const rows = await exec('SELECT id FROM db_metadata WHERE id = 1');
  const now = nowIso();
  if (rows.length === 0) {
    await exec(
      `INSERT INTO db_metadata (id, app_name, schema_version, app_version, created_at, updated_at)
       VALUES (1, ?, ?, ?, ?, ?)`,
      [APP_NAME, schemaVersion, appVersion(), now, now],
    );
  } else {
    await exec(`UPDATE db_metadata SET app_version = ?, updated_at = ? WHERE id = 1`, [appVersion(), now]);
  }
}

/** A version stamp that can only raise the column: `MAX(NULL, x)` is NULL, so
 *  the column is wrapped (design §1.2). */
const RAISE_SCHEMA_VERSION = `UPDATE db_metadata SET schema_version = MAX(COALESCE(schema_version, ''), ?) WHERE id = 1`;

/** S2 (design §3.1): a brand-new ledger is stamped with this build's versions,
 *  all three. Its `contract_version` keeps the frozen list off it for good. It
 *  starts its own timeline (§7.1): a new instance_id, nothing counted, and no
 *  history to warn about. */
async function stampFresh(exec: ExecFn): Promise<void> {
  const now = nowIso();
  await exec(
    `INSERT INTO db_metadata (id, app_name, schema_version, contract_version, min_reader_version, app_version, created_at, updated_at,
                              instance_id, change_count, lineage, history_unknown)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, 0, '{}', 0)
     ON CONFLICT(id) DO UPDATE SET
       schema_version     = MAX(COALESCE(schema_version, ''), excluded.schema_version),
       contract_version   = MAX(COALESCE(contract_version, ''), excluded.contract_version),
       min_reader_version = MAX(COALESCE(min_reader_version, ''), excluded.min_reader_version),
       instance_id        = CASE WHEN instance_id = '' THEN excluded.instance_id ELSE instance_id END,
       app_version = excluded.app_version, updated_at = excluded.updated_at`,
    [APP_NAME, SCHEMA_VERSION, SCHEMA_VERSION, MIN_READER_VERSION, appVersion(), now, now, randomUUID()],
  );
}

/** The baseline's `db_metadata` statement: what the frozen list's stamp creates
 *  the table from on a file that has none (the canonical SCHEMA used to, when it
 *  still ran on existing files). Without the contract's columns: those are the
 *  baseline upgrade's to add. */
function baselineMetadataDdl(): string {
  const head = 'CREATE TABLE IF NOT EXISTS db_metadata (';
  const start = BASELINE_DDL.indexOf(head);
  return BASELINE_DDL.slice(start, BASELINE_DDL.indexOf('\n);', start) + 3);
}

/**
 * The frozen list (design §3.2). A `fresh` file was just created from the
 * contract's DDL, so it is only stamped (S2). On an existing file the frozen
 * MIGRATIONS run, each newer than its recorded schema_version, **only while it
 * has no `contract_version`**: once a contract step has run, the frozen list
 * never runs again, however an older build has since re-stamped
 * `schema_version`. It then stamps FROZEN_VERSION once, as a MAX.
 *
 * Nothing else runs here: the contract steps take over after it
 * (core/upgrade.ts), and the canonical SCHEMA never runs on an existing file.
 * The baseline upgrade's convergence creates what the SCHEMA used to (design
 * §4.4). Each frozen entry runs against the file's own shape, as it did when
 * it was written: today's DDL ahead of them would give `entries` the two
 * pending_kind triggers before their column exists, and the 2026-07-23
 * rebuild's RENAME would fail re-parsing them (§3.2, the round-9 fix).
 */
export async function migrate(
  exec: ExecFn,
  opts: { fresh: boolean },
  migrations: typeof MIGRATIONS = MIGRATIONS,
): Promise<void> {
  if (opts.fresh) {
    await stampFresh(exec);
    return;
  }
  // The gate (§3.2 item 3): a file a contract step has run on never goes back
  // through the frozen list.
  if ((await readContractVersion(exec)) !== '') return;
  // A file from before db_metadata has none yet: every entry is due, and the
  // stamp below creates the table.
  const hasMetadata = async () =>
    (await exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'db_metadata'`)).length > 0;
  const stamps = await hasMetadata();
  const cur = stamps
    ? String((await exec('SELECT schema_version FROM db_metadata WHERE id = 1'))[0]?.schema_version ?? '')
    : '';
  for (const version of Object.keys(migrations).sort()) {
    if (version <= cur) continue;
    await applyMigration(exec, version, migrations[version], stamps);
  }
  if (!(await hasMetadata())) await exec(baselineMetadataDdl());
  // The frozen list's one stamp, at its end (design §3.2): FROZEN_VERSION, as
  // a MAX, so a file stamped later by a newer finch keeps its stamp.
  await ensureMetadataRow(exec, FROZEN_VERSION);
  await exec(RAISE_SCHEMA_VERSION, [FROZEN_VERSION]);
}

// A table rebuild (create new, copy, drop old, rename) needs foreign keys OFF,
// or dropping the old table fires its ON DELETE actions. The pragma is a no-op
// inside a transaction, so it is switched here, before the savepoint.
const turnsForeignKeysOff = (entry: (typeof MIGRATIONS)[string]) =>
  /PRAGMA foreign_keys\s*=\s*OFF/i.test(typeof entry === 'function' ? entry.toString() : (entry ?? []).join('\n'));

const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** Every row PRAGMA foreign_key_check reports, as a canonical key: table,
 *  rowid, parent, fkid and the offending FK column value(s). rowid is NULL on
 *  WITHOUT ROWID tables (and not unique there), so the FK values are what keeps
 *  two different violations from collapsing into one key. */
async function fkViolationKeys(exec: ExecFn): Promise<string[]> {
  const rows = await exec('PRAGMA foreign_key_check');
  if (rows.length === 0) return [];

  type FkCol = { from: string; to: string | null };
  const fkDefs = new Map<string, FkCol[]>();
  const fkDef = async (table: string, fkid: number): Promise<FkCol[]> => {
    const cacheKey = `${table}\u0000${fkid}`;
    const hit = fkDefs.get(cacheKey);
    if (hit) return hit;
    const list = await exec(`PRAGMA foreign_key_list(${quoteIdent(table)})`);
    const cols = list
      .filter((r) => Number(r.id) === fkid)
      .sort((a, b) => Number(a.seq) - Number(b.seq))
      .map((r) => ({ from: String(r.from), to: r.to == null ? null : String(r.to) }));
    fkDefs.set(cacheKey, cols);
    return cols;
  };

  /** The parent columns an FK points at; when `to` is omitted those are the
   *  parent table's primary-key columns, in pk order. */
  const parentCols = async (parent: string, cols: FkCol[]): Promise<string[]> => {
    if (cols.every((c) => c.to != null)) return cols.map((c) => c.to as string);
    const info = await exec(`PRAGMA table_info(${quoteIdent(parent)})`);
    return info
      .filter((r) => Number(r.pk) > 0)
      .sort((a, b) => Number(a.pk) - Number(b.pk))
      .map((r) => String(r.name));
  };

  // WITHOUT ROWID violations: the offending FK tuples per (table, parent, fkid),
  // handed out one each as PRAGMA reports the rows.
  const orphanTuples = new Map<string, string[]>();
  const keys: string[] = [];

  for (const r of rows) {
    const table = String(r.table);
    const parent = String(r.parent);
    const fkid = Number(r.fkid);
    const cols = await fkDef(table, fkid);
    let values: string;

    if (r.rowid != null) {
      const sel = cols.map((c, i) => `${quoteIdent(c.from)} AS v${i}`).join(', ');
      const found = await exec(
        `SELECT ${sel} FROM ${quoteIdent(table)} WHERE rowid = ?`,
        [Number(r.rowid)],
      );
      values = found.length ? JSON.stringify(cols.map((_, i) => found[0][`v${i}`] ?? null)) : '[]';
    } else {
      const group = `${table}\u0000${parent}\u0000${fkid}`;
      let tuples = orphanTuples.get(group);
      if (!tuples) {
        const pcols = await parentCols(parent, cols);
        const sel = cols.map((c, i) => `c.${quoteIdent(c.from)} AS v${i}`).join(', ');
        const notNull = cols.map((c) => `c.${quoteIdent(c.from)} IS NOT NULL`).join(' AND ');
        const match = cols
          .map((c, i) => `p.${quoteIdent(pcols[i] ?? c.from)} = c.${quoteIdent(c.from)}`)
          .join(' AND ');
        const orphans = await exec(
          `SELECT ${sel} FROM ${quoteIdent(table)} AS c
            WHERE ${notNull}
              AND NOT EXISTS (SELECT 1 FROM ${quoteIdent(parent)} AS p WHERE ${match})`,
        );
        tuples = orphans
          .map((o) => JSON.stringify(cols.map((_, i) => o[`v${i}`] ?? null)))
          .sort();
        orphanTuples.set(group, tuples);
      }
      values = tuples.shift() ?? '[]';
    }
    keys.push(`${table}|${String(r.rowid)}|${parent}|${fkid}|${values}`);
  }
  return keys;
}

/** One version, all or nothing. It used to run statement by statement with no
 *  transaction and stamp the version only after the last one, so a failure
 *  half-way left a half-migrated file that claimed the old version. Now each
 *  version runs in a savepoint and records itself inside it: a failure rolls
 *  back that version alone and the file stays at the last complete one.
 *  (SQLite's documented procedure for a schema change that needs foreign keys
 *  off: off, begin, change, foreign_key_check, commit, on.) */
async function applyMigration(
  exec: ExecFn,
  version: string,
  entry: (typeof MIGRATIONS)[string],
  stamps = true,
): Promise<void> {
  const fkOff = turnsForeignKeysOff(entry);
  if (fkOff) await exec('PRAGMA foreign_keys = OFF');
  // Breakage already in the file is not this step's doing and must not stop the
  // file from opening; only new breakage fails the step. Compare the violations
  // themselves, not just their count: a step that fixes one old violation and
  // breaks another has the same count.
  const brokenBefore = new Map<string, number>();
  if (fkOff) {
    for (const key of await fkViolationKeys(exec)) {
      brokenBefore.set(key, (brokenBefore.get(key) ?? 0) + 1);
    }
  }
  const sp = 'migrate_step';
  await exec(`SAVEPOINT ${sp}`);
  try {
    if (typeof entry === 'function') await entry(exec);
    else for (const sql of entry ?? []) await runMigrationStmt(exec, sql);
    if (fkOff) {
      let added = 0;
      for (const key of await fkViolationKeys(exec)) {
        const left = brokenBefore.get(key) ?? 0;
        if (left > 0) brokenBefore.set(key, left - 1);
        else added++;
      }
      if (added > 0) {
        throw new Error(`Migration ${version} broke ${added} foreign key reference(s)`);
      }
    }
    // A file from before db_metadata has nowhere to record it yet; the stamp
    // after the list does.
    if (stamps) await exec(RAISE_SCHEMA_VERSION, [version]); // S5: never lowers
    await exec(`RELEASE ${sp}`);
  } catch (err) {
    await exec(`ROLLBACK TO ${sp}`);
    await exec(`RELEASE ${sp}`);
    throw err;
  } finally {
    if (fkOff) await exec('PRAGMA foreign_keys = ON');
  }
}
