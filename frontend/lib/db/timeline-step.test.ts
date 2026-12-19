// The contract step that gives every ledger its timeline
// (plans/2026-12-15-contract-and-versions-design.md §7.1, §7.6): instance_id, a
// never-reset change_count, lineage, and the one-time history_unknown flag on a
// ledger that existed before it. FinchCore's TimelineStepTests run the same cases.
import { describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import { openDb, allOnce, type SqliteDriver } from './core/driver';
import { runContractSteps } from './core/contract-runner';
import { applyContractPragmas, HARNESS_INSTANCE_ID, HARNESS_NOW } from './core/contract-shape';
import { CONTRACT_SOURCE } from './core/contract';
import { stepFixtureDump, stepFixtureFile } from './core/contract-eras';
import { BASELINE_VERSION, MIN_READER_VERSION, SCHEMA_VERSION } from './core/contract.generated';
import { upgradeLedger } from './core/upgrade';
import { VERSION as TIMELINE } from './contract-steps/20261217T000000Z';

const B = BASELINE_VERSION!;
const REGENERATE = 'cd frontend && bun scripts/write-contract-fixtures.ts';
const one = (db: SqliteDriver, sql: string) => allOnce(db, sql)[0] as Record<string, unknown>;

async function before(): Promise<SqliteDriver> {
  const db = await openDb(':memory:');
  db.exec(await fs.readFile(stepFixtureFile(TIMELINE, 'before.sql'), 'utf8'));
  applyContractPragmas(db);
  return db;
}

const run = (db: SqliteDriver) =>
  runContractSteps(db, CONTRACT_SOURCE.steps, {
    now: HARNESS_NOW,
    instanceId: HARNESS_INSTANCE_ID,
    appVersion: 'test',
    paired: CONTRACT_SOURCE.paired,
    contract: { baselineDdl: CONTRACT_SOURCE.baselineDdl, knownExtras: CONTRACT_SOURCE.knownExtras },
    // This file tests the timeline step; later steps have their own.
    upTo: TIMELINE,
  });

describe('the timeline step', () => {
  test('raises the floor to itself (§7.6)', () => {
    expect(TIMELINE > B).toBe(true);
    // A later step may raise the build's floor further; never below this one.
    expect(SCHEMA_VERSION >= TIMELINE).toBe(true);
    expect(MIN_READER_VERSION >= TIMELINE).toBe(true);
    const step = CONTRACT_SOURCE.steps.find((s) => s.version === TIMELINE)!;
    expect(step.minReaderVersion).toBe(TIMELINE);
  });

  test('gives fixture/after.dump, byte for byte (FinchCore compares against the same file)', async () => {
    const got = await stepFixtureDump(TIMELINE);
    const want = await fs.readFile(stepFixtureFile(TIMELINE, 'after.dump'), 'utf8');
    if (got !== want) throw new Error(`fixture/after.dump is stale or the step changed:\n  ${REGENERATE}`);
  });

  test('a ledger from before it gets a new timeline, at 0, with nothing in its lineage, and warns once', async () => {
    const db = await before();
    try {
      expect(one(db, 'SELECT contract_version FROM db_metadata WHERE id = 1').contract_version).toBe(B);
      expect(await run(db)).toEqual([TIMELINE]);
      const m = one(db, 'SELECT * FROM db_metadata WHERE id = 1');
      expect(m.instance_id).toBe(HARNESS_INSTANCE_ID);
      expect(Number(m.change_count)).toBe(0);
      expect(m.lineage).toBe('{}');
      expect(Number(m.history_unknown)).toBe(1);
      expect(m.contract_version).toBe(TIMELINE);
      expect(m.min_reader_version).toBe(TIMELINE);
    } finally {
      db.close();
    }
  });

  test('a brand-new ledger gets its own timeline, with no history to warn about', async () => {
    const db = await openDb(':memory:');
    try {
      await upgradeLedger(db, { fresh: true });
      const m = one(db, 'SELECT * FROM db_metadata WHERE id = 1');
      expect(String(m.instance_id)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      expect(Number(m.change_count)).toBe(0);
      expect(m.lineage).toBe('{}');
      expect(Number(m.history_unknown)).toBe(0);
      const other = await openDb(':memory:');
      await upgradeLedger(other, { fresh: true });
      expect(one(other, 'SELECT instance_id FROM db_metadata').instance_id).not.toBe(m.instance_id);
      other.close();
    } finally {
      db.close();
    }
  });
});
