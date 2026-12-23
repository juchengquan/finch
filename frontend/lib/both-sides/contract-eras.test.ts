// The per-step shape harness on every committed era, web side
// (plans/2026-12-15-contract-and-versions-design.md §5.1.1, §5.3). FinchCore's
// ContractErasTests run the same harness and compare with the same manifest,
// which is how the two engines are held equal. Regenerate with
//   cd frontend && bun scripts/write-contract-fixtures.ts
import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import {
  afterDumpFile,
  DUMP_VECTOR_FILE,
  dumpFile,
  dumpVector,
  eraFile,
  eraNames,
  makeWebPostFrozen,
  pendingRowsInsideTestWindow,
  POST_FROZEN,
  postFrozenFile,
  readManifest,
  runEraHarness,
  withTempDir,
} from '@/backend/db/core/contract-eras';
import { openDb } from '@/backend/db/core/driver';
import { BASELINE_DDL, CONTRACT_STEPS, FROZEN_VERSION, KNOWN_EXTRAS } from '@/backend/db/core/contract.generated';
import type { ContractStep, PairedStep } from '@/backend/db/core/contract-runner';
import { CONTRACT_COUNT_KEYS, type ShapeSource } from '@/backend/db/core/contract-shape';
import { CANONICAL_TABLES } from '@/backend/db/queries/metadata';
import { HARNESS_INSTANCE_ID, HARNESS_NOW } from '@/backend/db/core/contract-shape';
import { WEB_ERAS } from '../../scripts/make-contract-eras';
import * as path from 'node:path';

const REGENERATE = 'cd frontend && bun scripts/write-contract-fixtures.ts';
const eras = await eraNames();
const manifest = await readManifest();

describe('the era corpus', () => {
  test('holds one web era per SCHEMA_VERSION shipped since the cutover, and the manifest lists exactly the committed eras', () => {
    for (const e of WEB_ERAS) expect(eras).toContain(e.era);
    expect(Object.keys(manifest.eras).sort()).toEqual(eras);
    expect(manifest.now).toBe(HARNESS_NOW);
    expect(manifest.instance_id).toBe(HARNESS_INSTANCE_ID);
  });

  test('every pending row is dated before 2000 or after 2090, in each era and both post-frozen states', async () => {
    for (const era of eras) {
      for (const file of [eraFile(era), ...POST_FROZEN.map((k) => postFrozenFile(era, k))]) {
        const db = await openDb(file, { readonly: true, busyTimeoutMs: 1000 });
        try {
          expect(`${path.basename(file)}: ${pendingRowsInsideTestWindow(db).join(', ')}`).toBe(`${path.basename(file)}: `);
        } finally {
          db.close();
        }
      }
    }
  });

  test('the dump vector matches contract/fixtures/dump-vector.dump', async () => {
    expect(await dumpVector()).toBe(fs.readFileSync(DUMP_VECTOR_FILE, 'utf8'));
  });
});

describe.each(eras.map((e) => [e]))('era %s', (era) => {
  test('the committed web post-frozen state is what the web frozen list makes of the era today', async () => {
    const fresh = await withTempDir(async (dir) => {
      const out = path.join(dir, 'R.sqlite3');
      await makeWebPostFrozen(era, out);
      return dumpFile(out);
    });
    const committed = await dumpFile(postFrozenFile(era, 'web-post-frozen'));
    if (fresh !== committed) throw new Error(`${era}.web-post-frozen.sqlite3 is stale: ${firstDifference(committed, fresh)}\n  ${REGENERATE}`);
  });

  for (const kind of POST_FROZEN) {
    test(`${kind}: every step keeps the §5.1.1 rules, and the hashes match the manifest`, async () => {
      const result = await runEraHarness(postFrozenFile(era, kind));
      expect(result.problems).toEqual([]);
      expect(Object.keys(result.versions)).toEqual([FROZEN_VERSION, ...CONTRACT_STEPS.map((s) => s.version)]);
      const committedDump = fs.readFileSync(afterDumpFile(era, kind), 'utf8');
      if (result.finalDump !== committedDump) {
        throw new Error(`${era}.${kind}.after.dump differs: ${firstDifference(committedDump, result.finalDump)}\n  ${REGENERATE}`);
      }
      expect(result.versions).toEqual(manifest.eras[era][kind]);
    });
  }
});

/** The first differing line of two dumps, for the failure message (§5.1.1). */
function firstDifference(want: string, got: string): string {
  const a = want.split('\n');
  const b = got.split('\n');
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) return `line ${i + 1}: committed ${JSON.stringify(a[i] ?? '<end>')}, now ${JSON.stringify(b[i] ?? '<end>')}`;
  }
  return 'no line differs';
}

// The harness itself, on hand-made steps: the contract has none yet, so without these the
// per-step half of runEraHarness would never run. FinchCore's ContractErasTests run the
// same cases.
describe('the per-step harness, on hand-made steps', () => {
  const V1 = '2027-01-10T00:00:00Z';
  const V2 = '2027-02-01T00:00:00Z';
  /** A first step must give db_metadata the columns the stamp writes, as `B` will. */
  const META = 'ALTER TABLE db_metadata ADD COLUMN contract_version TEXT; ALTER TABLE db_metadata ADD COLUMN min_reader_version TEXT;';
  const sqlStep = (version: string, sql: string): ContractStep => ({
    version, minReaderVersion: version, kind: 'sql', foreignKeysOff: false, legacyAlterTable: false, summary: 'test', sql,
  });
  const src = (steps: ContractStep[], paired: ShapeSource['paired'] = {}): ShapeSource => ({ baselineDdl: BASELINE_DDL, steps, paired, knownExtras: KNOWN_EXTRAS });
  const iosR = () => postFrozenFile('web-2026-10-19', 'ios-post-frozen');

  test('steps that keep the rules pass, with a hash per step', async () => {
    const r = await runEraHarness(iosR(), src([
      sqlStep(V1, `${META} ALTER TABLE budgets ADD COLUMN contract_test TEXT;`),
      sqlStep(V2, 'CREATE INDEX idx_contract_test ON budgets(contract_test)'),
    ]));
    expect(r.problems).toEqual([]);
    expect(Object.keys(r.versions)).toEqual([FROZEN_VERSION, V1, V2]);
    expect(r.versions[V1].dump).not.toBe(r.versions[FROZEN_VERSION].dump);
    expect(r.finalDump).toContain('FP I ');
  });

  test('a step that leaves drift a recovery would correct fails check 3', async () => {
    const r = await runEraHarness(iosR(), src([sqlStep(V1, `${META} UPDATE accounts SET current_balance = current_balance + 1;`)]));
    expect(r.problems).toEqual([`${V1}: re-deriving D changed it (a step left drift a recovery would correct)`]);
  });

  test('a step whose shape depends on the data fails check 1, on R and on D', async () => {
    const branchy: PairedStep = async (exec) => {
      await exec(META);
      const [{ n }] = await exec('SELECT COUNT(*) AS n FROM entries');
      if (Number(n) > 0) await exec('CREATE INDEX idx_contract_test ON tags(name)');
    };
    const step = { ...sqlStep(V1, ''), kind: 'paired' as const, sql: undefined };
    const r = await runEraHarness(iosR(), src([step], { [V1]: branchy }));
    expect(r.problems.sort()).toEqual([`${V1}: D: unknown index idx_contract_test`, `${V1}: R: unknown index idx_contract_test`]);
  });

  test('a step that changes a §6.6 count it does not declare fails, and passes once declared', async () => {
    const drop = sqlStep(V1, `${META} DELETE FROM exchange_rates WHERE currency = 'XTS';`);
    const r = await runEraHarness(iosR(), src([drop]));
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toMatch(new RegExp(`^${V1}: R: count exchange_rates went from (\\d+) to (\\d+), and step.json doesn't declare it in changes_counts$`));
    const declared = await runEraHarness(iosR(), src([{ ...drop, changesCounts: ['exchange_rates'] }]));
    expect(declared.problems).toEqual([]);
  });

  test('the count keys are CANONICAL_TABLES plus the full-text index and the §6.6 references', () => {
    expect(CONTRACT_COUNT_KEYS.slice(0, CANONICAL_TABLES.length)).toEqual(CANONICAL_TABLES);
    expect(CONTRACT_COUNT_KEYS.slice(CANONICAL_TABLES.length)).toEqual([
      'entries_fts', 'entries.group_id', 'entries.interledger_link_id', 'entries.refunded_entry_id',
      'postings.category_id', 'categories.parent_id', 'scheduled_templates.category_id',
    ]);
  });

  test('the committed count-keys fixture is CONTRACT_COUNT_KEYS', () => {
    // FinchCore's ContractShapeTests compares its own list to this file: finch-ios
    // has no web source to read CONTRACT_COUNT_KEYS from.
    const file = path.join(import.meta.dir, '..', '..', '..', 'contract/fixtures/count-keys.json');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(CONTRACT_COUNT_KEYS);
  });

  test("before the baseline upgrade, the web's post-frozen state is not yet at the baseline shape", async () => {
    const r = await runEraHarness(postFrozenFile('web-2026-10-19', 'web-post-frozen'), src([sqlStep(V1, META)]));
    expect(r.problems).toContain(`${V1}: R: missing column entries.group_id`);
  });
});
