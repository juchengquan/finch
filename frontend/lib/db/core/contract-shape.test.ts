// The shape check (plans/2026-12-15-contract-and-versions-design.md §6.5): what
// counts as a difference from the expected shape, and what is an allowed extra.
import { describe, expect, test } from 'bun:test';
import { openDb } from './driver';
import { applyContractPragmas, fingerprint, shapeCheck, type Fingerprint } from './contract-shape';
import { BASELINE_DDL, FROZEN_VERSION } from './contract.generated';
import { CONTRACT_KNOWN_EXTRAS, shapeAt } from './contract';

async function baselineWith(sql: string): Promise<Fingerprint> {
  const db = await openDb(':memory:');
  try {
    applyContractPragmas(db);
    db.exec(BASELINE_DDL);
    if (sql.trim()) db.exec(sql);
    return fingerprint(db);
  } finally {
    db.close();
  }
}

const check = async (sql: string) => shapeCheck(await baselineWith(sql), await shapeAt(FROZEN_VERSION), CONTRACT_KNOWN_EXTRAS);

describe('the shape check', () => {
  test('a fresh baseline file matches shapeAt(FROZEN_VERSION) with nothing extra', async () => {
    expect(await check('')).toEqual({ differences: [], extras: [] });
  });

  test('comments and spacing in an object never count', async () => {
    const r = await check(`DROP INDEX idx_tags_ledger;
      CREATE INDEX idx_tags_ledger   ON tags( ledger_id ) -- a different comment
      ;`);
    expect(r.differences).toEqual([]);
  });

  test('names each missing, changed or unknown object', async () => {
    const r = await check(`
      DROP TRIGGER tr_entry_pending_kind_insert;
      DROP INDEX idx_rules_ledger_active; CREATE INDEX idx_rules_ledger_active ON rules(ledger_id);
      CREATE INDEX idx_mystery ON tags(name);
      CREATE TABLE mystery (x);`);
    expect(r.differences.sort()).toEqual([
      'index idx_rules_ledger_active differs',
      'missing trigger tr_entry_pending_kind_insert',
      'unknown index idx_mystery',
      'unknown table mystery',
    ]);
  });

  test('refuses any unknown column in entries and categories, and a NOT NULL one without a default anywhere', async () => {
    const r = await check(`
      ALTER TABLE entries ADD COLUMN foo TEXT;
      ALTER TABLE categories ADD COLUMN bar INTEGER DEFAULT 0;
      ALTER TABLE accounts ADD COLUMN opening_balance_base REAL NOT NULL DEFAULT 0;
      ALTER TABLE budgets ADD COLUMN note2 TEXT;`);
    expect(r.differences.sort()).toEqual(['unknown column categories.bar', 'unknown column entries.foo']);
    expect(r.extras.sort()).toEqual(['column accounts.opening_balance_base', 'column budgets.note2']);
  });

  test('a narrower CHECK is a difference', async () => {
    const narrow = (await baselineWith('')).tables.get('categories')!;
    expect([...narrow.checks].some((k) => k.includes("'interledger'"))).toBe(true);
    const fp = await baselineWith('');
    const t = fp.tables.get('categories')!;
    t.checks = new Set([...t.checks].map((k) => k.replace(",'interledger'", '')));
    const r = shapeCheck(fp, await shapeAt(FROZEN_VERSION), CONTRACT_KNOWN_EXTRAS);
    expect(r.differences.sort()).toEqual([
      "table categories: missing CHECK(system IN('opening','adjustment','fx','interledger'))",
      "table categories: unexpected CHECK(system IN('opening','adjustment','fx'))",
    ]);
  });

  test('allows the known extras, by name only', async () => {
    const r = await check(`
      CREATE TABLE grdb_migrations (identifier TEXT NOT NULL PRIMARY KEY);
      CREATE TABLE transactions (id TEXT PRIMARY KEY, account_id TEXT, date TEXT);
      CREATE INDEX idx_txn_account_date ON transactions(account_id, date);
      CREATE INDEX idx_txn_not_listed ON transactions(date);
      CREATE VIRTUAL TABLE transactions_fts USING fts5(id UNINDEXED, description);`);
    expect(r.differences).toEqual(['unknown index idx_txn_not_listed']);
    expect(r.extras.sort()).toEqual([
      'index idx_txn_account_date',
      'table grdb_migrations',
      'table transactions',
      'table transactions_fts',
    ]);
  });
});
