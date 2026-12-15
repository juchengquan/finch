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
} from './contract-eras';
import { openDb } from './driver';
import { BASELINE_DDL, CONTRACT_STEPS, FROZEN_VERSION } from './contract.generated';
import type { ContractStep, PairedStep } from './contract-runner';
import type { ShapeSource } from './contract-shape';
import { HARNESS_INSTANCE_ID, HARNESS_NOW } from './contract-shape';
import { WEB_ERAS } from '../../../scripts/make-contract-eras';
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
  const src = (steps: ContractStep[], paired: ShapeSource['paired'] = {}): ShapeSource => ({ baselineDdl: BASELINE_DDL, steps, paired });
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

  test("before the baseline upgrade, the web's post-frozen state is not yet at the baseline shape", async () => {
    const r = await runEraHarness(postFrozenFile('web-2026-10-19', 'web-post-frozen'), src([sqlStep(V1, META)]));
    expect(r.problems).toContain(`${V1}: R: missing column entries.group_id`);
  });
});
