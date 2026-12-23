// frontend/scripts/write-contract-fixtures.ts — write what the web derives from
// the contract's committed fixtures (plans/2026-12-15-contract-and-versions-design.md
// §5.1.1, §5.3):
//   contract/fixtures/dump-vector.dump                the dump of dump-vector.sql;
//   contract/fixtures/rederive-sql.json               the web's REDERIVE_SQL, for FinchCore;
//   contract/fixtures/count-keys.json                 the web's CONTRACT_COUNT_KEYS, for FinchCore;
//   contract/fixtures/eras/<era>.web-post-frozen.sqlite3
//                                                     R from the web's frozen list;
//   contract/fixtures/eras/<era>.<post-frozen>.after.dump
//   contract/fixtures/eras/manifest.json              the per-step harness hashes;
//   contract/steps/<step>/fixture/after.dump          each paired step's own fixture, run;
//   contract/fixtures/lowered/visit.after.dump        the lowered recovery's cross-engine fixture.
// The harness runs on both post-frozen states, so the iOS ones must be current
// first (in finch-ios: swift run contract-eras).
//
// Run from frontend/:  bun scripts/write-contract-fixtures.ts
// contract-eras.test.ts fails when any of these is stale.
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  afterDumpFile,
  DUMP_VECTOR_FILE,
  dumpFile,
  dumpVector,
  eraNames,
  makeWebPostFrozen,
  MANIFEST_COMMENT,
  MANIFEST_FILE,
  POST_FROZEN,
  postFrozenFile,
  runEraHarness,
  loweredVisitDump,
  LOWERED_VISIT_DUMP,
  stepFixtureDump,
  stepFixtureFile,
  withTempDir,
  type Manifest,
} from '@/backend/db/core/contract-eras';
import { CONTRACT_STEPS } from '@/backend/db/core/contract.generated';
import { REDERIVE_SQL } from '@/backend/db/core/contract-dump';
import { CONTRACT_COUNT_KEYS } from '@/backend/db/core/contract-shape';
import { HARNESS_INSTANCE_ID, HARNESS_NOW } from '@/backend/db/core/contract-shape';

const REPO_ROOT = path.join(import.meta.dir, '..', '..');
const REDERIVE_SQL_FILE = path.join(REPO_ROOT, 'contract/fixtures/rederive-sql.json');
const COUNT_KEYS_FILE = path.join(REPO_ROOT, 'contract/fixtures/count-keys.json');
const rel = (f: string) => path.relative(REPO_ROOT, f);

async function main(): Promise<void> {
  await fs.writeFile(DUMP_VECTOR_FILE, await dumpVector());
  console.log(`write-contract-fixtures: wrote ${rel(DUMP_VECTOR_FILE)}`);
  // The re-derive's statements, for FinchCore's ContractDumpTests: it compares
  // them to its own, and finch-ios has no web source to read them from.
  await fs.writeFile(REDERIVE_SQL_FILE, JSON.stringify(REDERIVE_SQL, null, 2) + '\n');
  console.log(`write-contract-fixtures: wrote ${rel(REDERIVE_SQL_FILE)}`);
  // The count keys, for FinchCore's ContractShapeTests (see REDERIVE_SQL above).
  await fs.writeFile(COUNT_KEYS_FILE, JSON.stringify(CONTRACT_COUNT_KEYS, null, 2) + '\n');
  console.log(`write-contract-fixtures: wrote ${rel(COUNT_KEYS_FILE)}`);
  const manifest: Manifest = { comment: MANIFEST_COMMENT, now: HARNESS_NOW, instance_id: HARNESS_INSTANCE_ID, eras: {} };
  for (const era of await eraNames()) {
    // Rewritten only when its content changed: the same rows give different bytes on
    // every run, and the file is committed.
    const committed = postFrozenFile(era, 'web-post-frozen');
    await withTempDir(async (dir) => {
      const fresh = path.join(dir, 'R.sqlite3');
      await makeWebPostFrozen(era, fresh);
      const same = await fs.access(committed).then(async () => (await dumpFile(committed)) === (await dumpFile(fresh)), () => false);
      if (!same) await fs.copyFile(fresh, committed);
    });
    const entry = {} as Manifest['eras'][string];
    for (const kind of POST_FROZEN) {
      const file = postFrozenFile(era, kind);
      await fs.access(file).catch(() => {
        throw new Error(`${rel(file)} is missing: run  swift run contract-eras  in finch-ios first`);
      });
      const result = await runEraHarness(file);
      if (result.problems.length) throw new Error(`${era} ${kind}:\n  ${result.problems.join('\n  ')}`);
      entry[kind] = result.versions;
      await fs.writeFile(afterDumpFile(era, kind), result.finalDump);
    }
    manifest.eras[era] = entry;
    console.log(`write-contract-fixtures: ${era}`);
  }
  await fs.writeFile(MANIFEST_FILE, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`write-contract-fixtures: wrote ${rel(MANIFEST_FILE)}`);
  await fs.writeFile(LOWERED_VISIT_DUMP, await loweredVisitDump());
  console.log(`write-contract-fixtures: wrote ${rel(LOWERED_VISIT_DUMP)}`);
  for (const step of CONTRACT_STEPS.filter((st) => st.kind === 'paired')) {
    const out = stepFixtureFile(step.version, 'after.dump');
    await fs.writeFile(out, await stepFixtureDump(step.version));
    console.log(`write-contract-fixtures: wrote ${rel(out)}`);
  }
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
