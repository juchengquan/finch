import { test, expect } from 'bun:test';
import * as path from 'node:path';
import { openDb, execFor } from './core/driver';
import { migrate, SCHEMA_VERSION } from './core/schema';
import { readMetadata, rowCounts, stampExport, CANONICAL_TABLES } from '@/backend/db/queries/metadata';
import { computeChecksum, verifyChecksum, LEGACY_CHECKSUM_TABLES } from './core/checksum';
import { seededDb } from './core/test-utils';
import type { Exec } from './core/repo';

async function fresh(): Promise<Exec> {
  const { exec } = await seededDb();
  await migrate(exec, { fresh: true });
  return exec;
}

test('fresh DB carries a db_metadata row stamped with the schema version', async () => {
  const exec = await fresh();
  const meta = await readMetadata(exec);
  expect(meta).not.toBeNull();
  expect(meta!.appName).toBe('finch');
  expect(meta!.schemaVersion).toBe(SCHEMA_VERSION);
  expect(meta!.exportedAt).toBeNull();
  expect(meta!.checksum).toBeNull();
  // ISO 8601 — string is sortable and reversible.
  expect(meta!.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
});

test('rowCounts reports a count per canonical table; missing tables are 0', async () => {
  const exec = await fresh();
  const counts = await rowCounts(exec);
  // §2: CANONICAL_TABLES now uses entries/postings/entry_tags instead of
  // transactions/transaction_splits/transaction_tags (DOUBLE_ENTRY_PLAN §7).
  expect(counts.entries).toBeGreaterThan(0);    // entries replaces transactions
  expect(counts.postings).toBeGreaterThan(0);   // postings is new
  expect(counts.accounts).toBeGreaterThan(0);
  expect(counts.categories).toBeGreaterThan(0);
  // entry_tags replaces transaction_tags; 0 is fine (no seeded tags on entries).
  expect(counts.entry_tags).toBeGreaterThanOrEqual(0);
});

test('computeChecksum is deterministic and changes when a row changes', async () => {
  const exec = await fresh();
  const a = await computeChecksum(exec);
  const b = await computeChecksum(exec);
  expect(a).toBe(b);
  expect(a).toMatch(/^[a-f0-9]{64}$/); // SHA-256 hex

  // Mutating data flips the hash.
  await exec("UPDATE accounts SET name = 'Renamed' WHERE id = 'chk'");
  const c = await computeChecksum(exec);
  expect(c).not.toBe(a);
});

test('computeChecksum ignores db_metadata writes (otherwise it self-references)', async () => {
  const exec = await fresh();
  const before = await computeChecksum(exec);
  await stampExport(exec, {
    exportedAt: '2026-05-30T08:15:30Z',
    exportedFrom: 'host-a',
    rowCounts: { transactions: 1 },
    checksum: 'placeholder',
  });
  const after = await computeChecksum(exec);
  expect(after).toBe(before);
});

test('persist flow: stampExport writes provenance the next read can see', async () => {
  const exec = await fresh();
  const counts = await rowCounts(exec);
  const checksum = await computeChecksum(exec);
  await stampExport(exec, {
    exportedAt: '2026-05-30T08:15:30Z',
    exportedFrom: 'host-x',
    rowCounts: counts,
    checksum,
  });
  const meta = await readMetadata(exec);
  expect(meta!.exportedAt).toBe('2026-05-30T08:15:30Z');
  expect(meta!.exportedFrom).toBe('host-x');
  expect(meta!.checksum).toBe(checksum);
  // §2: 'entries' replaces 'transactions' in CANONICAL_TABLES.
  expect(meta!.rowCounts?.entries).toBe(counts.entries);
});

test('CANONICAL_TABLES covers all 18 tables, including holdings, rules and budget_groups', () => {
  expect(CANONICAL_TABLES).toHaveLength(18);
  for (const t of ['holdings', 'rules', 'budget_groups']) expect(CANONICAL_TABLES).toContain(t);
});

test('rowCounts reports holdings, rules and budget_groups', async () => {
  const exec = await fresh();
  const counts = await rowCounts(exec);
  expect(counts.holdings).toBeGreaterThan(0);
  expect(counts.rules).toBeGreaterThanOrEqual(0);
  expect(counts.budget_groups).toBeGreaterThanOrEqual(0);
});

test('computeChecksum covers holdings, rules and budget_groups', async () => {
  const exec = await fresh();
  let h = await computeChecksum(exec);
  await exec("UPDATE holdings SET shares = shares + 1 WHERE id = (SELECT id FROM holdings LIMIT 1)");
  expect(await computeChecksum(exec)).not.toBe(h);
  h = await computeChecksum(exec);
  await exec("INSERT INTO rules (id, ledger_id, name, priority, condition, actions, is_active, run_on_edit, created_at, updated_at) VALUES ('rule-chk','personal','r',100,'{}','[]',1,0,datetime('now'),datetime('now'))");
  expect(await computeChecksum(exec)).not.toBe(h);
  h = await computeChecksum(exec);
  await exec("INSERT INTO budget_groups (id, ledger_id, name, sort_order, created_at, updated_at) VALUES ('bg-chk','personal','g',0,datetime('now'),datetime('now'))");
  expect(await computeChecksum(exec)).not.toBe(h);
});

test('LEGACY_CHECKSUM_TABLES is the frozen pre-#1018 15-table list in its original order', () => {
  expect(LEGACY_CHECKSUM_TABLES).toEqual(CANONICAL_TABLES.slice(0, 15));
  expect(LEGACY_CHECKSUM_TABLES).toEqual([
    'ledgers', 'account_groups', 'accounts', 'categories', 'counterparties', 'entries', 'postings',
    'entry_tags', 'entry_attachments', 'budgets', 'tags', 'scheduled_templates', 'scheduled_splits',
    'exchange_rates', 'app_state',
  ]);
});

test('an old-format 15-table checksum matches the pinned known answer on a fixed fixture DB', async () => {
  // contract/fixtures/eras/web-2026-10-19.sqlite3 is committed and fixed. The
  // literal digest below was computed once over the pre-#1018 15-table list;
  // a typo in LEGACY_CHECKSUM_TABLES or its order changes it and fails here.
  const db = await openDb(
    path.join(import.meta.dir, '../../contract/fixtures/eras/web-2026-10-19.sqlite3'),
    { readonly: true, busyTimeoutMs: 1000 },
  );
  try {
    expect(await computeChecksum(execFor(db), LEGACY_CHECKSUM_TABLES))
      .toBe('60eb54aaa77ae7c808467ded1314f5bf80aa9b9b1b9ed334be6c26e2d9498944');
  } finally {
    db.close();
  }
});

test('verifyChecksum accepts the 18-table checksum and the old 15-table one, and nothing else', async () => {
  const exec = await fresh();
  const current = await computeChecksum(exec);
  const legacy = await computeChecksum(exec, LEGACY_CHECKSUM_TABLES);
  expect(current).not.toBe(legacy);
  expect(await verifyChecksum(exec, current)).toBe(true);
  expect(await verifyChecksum(exec, legacy)).toBe(true);
  expect(await verifyChecksum(exec, '0'.repeat(64))).toBe(false);
});
