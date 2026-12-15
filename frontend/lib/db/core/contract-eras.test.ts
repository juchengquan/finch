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
import { CONTRACT_STEPS, FROZEN_VERSION } from './contract.generated';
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
