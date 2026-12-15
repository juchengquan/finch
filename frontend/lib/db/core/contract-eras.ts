// The era corpus and the per-step shape harness
// (plans/2026-12-15-contract-and-versions-design.md §5.1.1, §5.3, §6.7).
//
// contract/fixtures/eras/ holds, per era:
//   <era>.sqlite3                      a ledger as that era's own code made it
//                                      (frontend/scripts/make-contract-eras.ts);
//   <era>.web-post-frozen.sqlite3      R: the web's frozen list run on it
//                                      (frontend/scripts/write-contract-fixtures.ts);
//   <era>.ios-post-frozen.sqlite3      R: FinchCore's frozen GRDB list run on it
//                                      (`swift run contract-eras`, macOS only);
//   <era>.<post-frozen>.after.dump     the §5.3 dump after every contract step;
// and manifest.json: for each (era, post-frozen state, version) the sha256 of
// the dump after that step and after the re-derive. The FROZEN_VERSION entry
// is the post-frozen state itself, before any step.
//
// Both engines run `runEraHarness` on both post-frozen states of every era
// and compare with the manifest, so the steps, the dump and the re-derive
// are proved equal across the engines, transitively. FinchCore's
// ContractEras.swift is the same harness.

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { applyPragmaBootstrap, execFor, openDb, runOnce, allOnce, type SqliteDriver } from './driver';
import { migrate } from './schema';
import { contractDump, rederive, sha256 } from './contract-dump';
import { applyContractPragmas, buildShape, contractCounts, fingerprint, HARNESS_INSTANCE_ID, HARNESS_NOW, shapeCheck, type Fingerprint, type ShapeSource } from './contract-shape';
import { runContractSteps } from './contract-runner';
import { CONTRACT_KNOWN_EXTRAS, CONTRACT_SOURCE, shapeAt } from './contract';
import { FROZEN_VERSION } from './contract.generated';

export const CONTRACT_DIR = path.join(import.meta.dir, '../../../../contract');
export const ERAS_DIR = path.join(CONTRACT_DIR, 'fixtures/eras');
export const MANIFEST_FILE = path.join(ERAS_DIR, 'manifest.json');
export const POST_FROZEN = ['web-post-frozen', 'ios-post-frozen'] as const;
export type PostFrozen = (typeof POST_FROZEN)[number];

export const eraFile = (era: string) => path.join(ERAS_DIR, `${era}.sqlite3`);
export const postFrozenFile = (era: string, kind: PostFrozen) => path.join(ERAS_DIR, `${era}.${kind}.sqlite3`);
export const afterDumpFile = (era: string, kind: PostFrozen) => path.join(ERAS_DIR, `${era}.${kind}.after.dump`);

/** Every committed era: `<era>.sqlite3` with no further dot in its name. */
export async function eraNames(): Promise<string[]> {
  return (await fs.readdir(ERAS_DIR))
    .filter((f) => /^[^.]+\.sqlite3$/.test(f))
    .map((f) => f.replace(/\.sqlite3$/, ''))
    .sort();
}

export interface VersionHashes {
  dump: string;
  rederive: string;
}

export interface Manifest {
  comment: string;
  now: string;
  instance_id: string;
  eras: Record<string, Record<PostFrozen, Record<string, VersionHashes>>>;
}

export async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-contract-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function withCopy<T>(src: string, dir: string, name: string, fn: (db: SqliteDriver, file: string) => Promise<T>): Promise<T> {
  const file = path.join(dir, name);
  await fs.copyFile(src, file);
  const db = await openDb(file);
  try {
    applyContractPragmas(db);
    return await fn(db, file);
  } finally {
    db.close();
  }
}

/** Write a self-contained copy of an open database: one file, rollback journal, no sidecars. */
export async function writeSelfContained(db: SqliteDriver, out: string): Promise<void> {
  await fs.rm(out, { force: true });
  runOnce(db, 'VACUUM INTO ?', out);
  const copy = await openDb(out);
  try {
    copy.exec('PRAGMA journal_mode = DELETE');
  } finally {
    copy.close();
  }
}

/** The web's raw post-frozen state R of an era (§5.1.1): its open path up to and including the frozen list. */
export async function makeWebPostFrozen(era: string, out: string): Promise<void> {
  await withTempDir(async (dir) => {
    const file = path.join(dir, 'era.sqlite3');
    await fs.copyFile(eraFile(era), file);
    const db = await openDb(file);
    try {
      applyPragmaBootstrap(db);
      await migrate(execFor(db), { fresh: false });
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      await writeSelfContained(db, out);
    } finally {
      db.close();
    }
  });
}

/** The §5.3 dump of a database file, read on a scratch copy so nothing touches the original. */
export async function dumpFile(file: string): Promise<string> {
  return withTempDir((dir) => withCopy(file, dir, 'dump.sqlite3', async (db) => contractDump(db)));
}

export interface HarnessResult {
  versions: Record<string, VersionHashes>;
  /** The dump of R after the last step. */
  finalDump: string;
  /** What broke a §5.1.1 rule, each naming the version; empty when all held. */
  problems: string[];
}

/**
 * The per-step shape harness (§5.1.1) on one post-frozen state R:
 *   - D = R + the re-derive, taken once, before any step;
 *   - every step runs on R and on D;
 *   - after each step v: R's shape is shapeAt(v), with the known extras
 *     allowed, and every §6.6 count the step doesn't declare is unchanged
 *     (check 1); a copy of R re-derives without error, and both dumps
 *     are recorded (check 2); D still has shapeAt(v), and re-deriving it
 *     changes nothing (check 3).
 * The FROZEN_VERSION entry records R and its re-derive before any step.
 */
export async function runEraHarness(postFrozen: string, src: ShapeSource = CONTRACT_SOURCE): Promise<HarnessResult> {
  return withTempDir(async (dir) => {
    const problems: string[] = [];
    const versions: Record<string, VersionHashes> = {};
    const ctx = {
      now: HARNESS_NOW,
      instanceId: HARNESS_INSTANCE_ID,
      appVersion: 'contract-harness',
      paired: src.paired,
      contract: { baselineDdl: src.baselineDdl, knownExtras: src.knownExtras },
    };
    const R = path.join(dir, 'R.sqlite3');
    const D = path.join(dir, 'D.sqlite3');
    await fs.copyFile(postFrozen, R);
    await withCopy(R, dir, 'D.sqlite3', (db) => rederive(db, HARNESS_NOW));

    const record = async (v: string, rDb: SqliteDriver) => {
      const dump = contractDump(rDb);
      const derived = await withCopy(R, dir, 'R-rederive.sqlite3', async (copy) => {
        await rederive(copy, HARNESS_NOW);
        return contractDump(copy);
      }).catch((e) => {
        problems.push(`${v}: the re-derive failed on R: ${(e as Error).message}`);
        return '';
      });
      versions[v] = { dump: sha256(dump), rederive: sha256(derived) };
      return dump;
    };
    const recoveryIsNoOp = async (v: string) => {
      await withCopy(D, dir, 'D-check.sqlite3', async (copy) => {
        const before = contractDump(copy);
        await rederive(copy, HARNESS_NOW);
        if (contractDump(copy) !== before) problems.push(`${v}: re-deriving D changed it (a step left drift a recovery would correct)`);
      });
    };

    // shapeAt(v) of the steps being run: the process-wide cache for the contract's own
    // steps, a fresh build for any other list (the harness's own tests).
    const expectedShape = (v: string): Promise<Fingerprint> => (src === CONTRACT_SOURCE ? shapeAt(v) : buildShape(src, v));
    const rDb = await openDb(R);
    let finalDump: string;
    try {
      applyContractPragmas(rDb);
      finalDump = await record(FROZEN_VERSION, rDb);
      await recoveryIsNoOp(FROZEN_VERSION);
      const steps = [...src.steps].sort((a, b) => (a.version < b.version ? -1 : 1));
      for (const step of steps) {
        const before = contractCounts(rDb);
        await runContractSteps(rDb, steps, { ...ctx, upTo: step.version });
        // §6.6, after every step (§5.1.1): only the counts the step declares may move.
        const after = contractCounts(rDb);
        for (const [key, n] of Object.entries(after)) {
          if (n !== before[key] && !(step.changesCounts ?? []).includes(key)) {
            problems.push(`${step.version}: R: count ${key} went from ${before[key]} to ${n}, and step.json doesn't declare it in changes_counts`);
          }
        }
        const dDb = await openDb(D);
        try {
          applyContractPragmas(dDb);
          await runContractSteps(dDb, steps, { ...ctx, upTo: step.version });
          const dShape = shapeCheck(fingerprint(dDb), await expectedShape(step.version), CONTRACT_KNOWN_EXTRAS);
          for (const d of dShape.differences) problems.push(`${step.version}: D: ${d}`);
        } finally {
          dDb.close();
        }
        const rShape = shapeCheck(fingerprint(rDb), await expectedShape(step.version), CONTRACT_KNOWN_EXTRAS);
        for (const d of rShape.differences) problems.push(`${step.version}: R: ${d}`);
        finalDump = await record(step.version, rDb);
        await recoveryIsNoOp(step.version);
      }
    } finally {
      rDb.close();
    }
    return { versions, finalDump, problems };
  });
}

/** Every pending row of a ledger dated inside 2000–2090, which would make its pending_kind depend on the test day (§5.3). */
export function pendingRowsInsideTestWindow(db: SqliteDriver): string[] {
  return (
    allOnce(db, `SELECT id, date FROM entries WHERE status = 'pending' AND date >= '2000-01-01' AND date <= '2090-12-31' ORDER BY id`) as {
      id: string;
      date: string;
    }[]
  ).map((r) => `${r.id} ${r.date}`);
}

export async function readManifest(): Promise<Manifest> {
  return JSON.parse(await fs.readFile(MANIFEST_FILE, 'utf8')) as Manifest;
}

export const MANIFEST_COMMENT =
  'Written by frontend/scripts/write-contract-fixtures.ts. For each era and post-frozen state, per version (FROZEN_VERSION = before any contract step): the sha256 of the §5.3 dump after the step, and after the re-derive (plans/2026-12-15-contract-and-versions-design.md §5.1.1). Both apps recompute and compare.';

/** A paired step's own fixture (contract/steps/<folder>/fixture/before.sql) and the
 *  dump both halves must give after it (fixture/after.dump, §5.1, §5.3). */
export const stepFixtureFile = (version: string, name: 'before.sql' | 'after.dump') =>
  path.join(CONTRACT_DIR, 'steps', version.replace(/[-:]/g, ''), 'fixture', name);

/** Run the steps up to and including `version` on the step's before.sql, in memory,
 *  with the harness's fixed now and instance id, and dump the result. */
export async function stepFixtureDump(version: string, src: ShapeSource = CONTRACT_SOURCE): Promise<string> {
  const db = await openDb(':memory:');
  try {
    db.exec(await fs.readFile(stepFixtureFile(version, 'before.sql'), 'utf8'));
    applyContractPragmas(db);
    await runContractSteps(db, src.steps, {
      now: HARNESS_NOW,
      instanceId: HARNESS_INSTANCE_ID,
      appVersion: 'contract-harness',
      paired: src.paired,
      contract: { baselineDdl: src.baselineDdl, knownExtras: src.knownExtras },
      upTo: version,
    });
    return contractDump(db);
  } finally {
    db.close();
  }
}

/** The cross-engine fixture of the lowered recovery (§2.6.2): B's own fixture, then an
 *  older build's visit (contract/fixtures/lowered/visit.sql), then the live recovery,
 *  with the harness's fixed now. */
export const LOWERED_VISIT_SQL = path.join(CONTRACT_DIR, 'fixtures/lowered/visit.sql');
export const LOWERED_VISIT_DUMP = path.join(CONTRACT_DIR, 'fixtures/lowered/visit.after.dump');

export async function loweredVisitDump(): Promise<string> {
  const { recoverLiveLedger } = await import('./lowered-recovery');
  const db = await openDb(':memory:');
  try {
    const B = CONTRACT_SOURCE.steps[0].version;
    db.exec(await fs.readFile(stepFixtureFile(B, 'before.sql'), 'utf8'));
    applyContractPragmas(db);
    const ctx = { now: HARNESS_NOW, instanceId: HARNESS_INSTANCE_ID, appVersion: 'contract-harness' };
    await runContractSteps(db, CONTRACT_SOURCE.steps, {
      ...ctx,
      paired: CONTRACT_SOURCE.paired,
      contract: { baselineDdl: CONTRACT_SOURCE.baselineDdl, knownExtras: CONTRACT_SOURCE.knownExtras },
      upTo: B,
    });
    db.exec(await fs.readFile(LOWERED_VISIT_SQL, 'utf8'));
    const outcome = await recoverLiveLedger(db, { ...ctx, source: CONTRACT_SOURCE, schemaVersion: B });
    if (outcome.kind !== 'recovered') throw new Error(`the visit fixture wasn't recovered: ${outcome.kind}`);
    return contractDump(db);
  } finally {
    db.close();
  }
}

/** The dump-vector database (contract/fixtures/dump-vector.sql), dumped. */
export async function dumpVector(): Promise<string> {
  const db = await openDb(':memory:');
  try {
    db.exec(await fs.readFile(path.join(CONTRACT_DIR, 'fixtures/dump-vector.sql'), 'utf8'));
    return contractDump(db);
  } finally {
    db.close();
  }
}
export const DUMP_VECTOR_FILE = path.join(CONTRACT_DIR, 'fixtures/dump-vector.dump');
