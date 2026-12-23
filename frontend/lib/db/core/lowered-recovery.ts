// What finch does when it gets back a ledger an older finch opened in the
// meantime (plans/2026-12-15-contract-and-versions-design.md §2.6.2, §2.6.3).
// FinchCore's LoweredRecovery.swift is the same algorithm.
//
// A ledger is `lowered` when an older build has re-stamped its schema_version
// below its contract_version (a fresh visit), or when a recovery from one isn't
// finished (db_metadata.lowered_pending = 1). For a live ledger:
//   0. a fresh visit is acknowledged once: the timeline is ended (§7.1), the
//      mirror restored and lowered_pending set;
//   1. re-converge to shapeAt(contract_version): drop triggers and indexes the
//      shape doesn't have (known extras aside), recreate the ones whose SQL
//      differs, create what's missing, never drop a table (a non-empty one the
//      shape doesn't have is a `brought-back-table` problem);
//   2. re-derive balances, the full-text index and pending_kind;
//   3. audit, from the full problem list;
//   4. compare with db_metadata.last_audit: a problem is new when its key isn't there;
//   5. steps waiting and new problems: HOLD (nothing more is written); otherwise
//      run the waiting steps, record the audit and set lowered_pending = 0.
// A ledger whose contract_version is above this build's is held with nothing
// written at all (the skip case): only a finch that knows its shape recovers it.
// An import runs steps 1–2 on its staged copy instead, then the waiting steps
// and its own audit gate, and goes live with the mirror restored.

import { allOnce, execFor, type SqliteDriver } from './driver';
import type { Exec } from './repo';
import { buildShape, buildShapeObjects, fingerprint, shapeCheck, type Fingerprint, type ShapeObject, type ShapeSource } from './contract-shape';
import { runContractSteps, type RunContext } from './contract-runner';
import { canonicalJson, rederive } from './contract-dump';
import { fromMetadata } from './version-probe';
import { CONTRACT_SOURCE, shapeAt, shapeObjectsAt } from './contract';
import { auditLedger } from './entries';
import type { AuditProblem } from '@/shared/types/audit';
import { endTimeline, startImportedTimeline, type Vec } from './timeline';

/** One problem as the recovery counts it: the full audit's, which includes the
 *  tables an older build brought back (brought-back.ts). */
export type RecoveryProblem = AuditProblem;

/** `code + ":" + (entryId ?? detail)` (§2.6.2 step 4). */
export const problemKey = (p: RecoveryProblem): string => `${p.code}:${p.entryId ?? p.detail}`;

export type LiveRecovery =
  /** Not lowered: nothing to recover. */
  | { kind: 'none' }
  /** Its contract_version is above this build's: held, nothing written (Q12 d). */
  | { kind: 'tooNew'; contractVersion: string }
  /** New problems with steps waiting: held, not shown, until Upgrade anyway (Q12 c). */
  | { kind: 'held'; newProblems: RecoveryProblem[]; problemCount: number }
  /** Recovered: lowered_pending is back to 0, and the user is told once (Q12 a, b). */
  | { kind: 'recovered'; problemCount: number; applied: string[] };

export interface RecoveryOptions {
  /** The steps this build has; the contract's own by default (tests pass others). */
  source?: ShapeSource;
  /** This build's SCHEMA_VERSION: the newest step of `source`. */
  schemaVersion?: string;
  now: string;
  instanceId: string;
  appVersion: string;
}

type Row = Record<string, unknown>;

const versionOf = (src: ShapeSource, fallback: string) => (src.steps.length ? src.steps[src.steps.length - 1].version : fallback);

function shapeFor(src: ShapeSource, v: string): Promise<Fingerprint> {
  return src === CONTRACT_SOURCE ? shapeAt(v) : buildShape(src, v);
}
function objectsFor(src: ShapeSource, v: string): Promise<ShapeObject[]> {
  return src === CONTRACT_SOURCE ? shapeObjectsAt(v) : buildShapeObjects(src, v);
}

function metadata(db: SqliteDriver): Row {
  const has = allOnce(db, `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'db_metadata'`).length > 0;
  return has ? ((allOnce(db, 'SELECT * FROM db_metadata WHERE id = 1')[0] as Row | undefined) ?? {}) : {};
}

/** What the ledger's own row says: lowered or not, and at which contract version. */
export function loweredState(db: SqliteDriver): { lowered: boolean; freshVisit: boolean; contract: string | null } {
  const p = fromMetadata(metadata(db));
  if (p.kind !== 'file' || p.contract === null) return { lowered: false, freshVisit: false, contract: null };
  return { lowered: p.lowered, freshVisit: p.freshVisit, contract: p.contract };
}

const pragmaOn = (db: SqliteDriver, name: string): boolean =>
  Number(Object.values((allOnce(db, `PRAGMA ${name}`)[0] as Row | undefined) ?? {})[0] ?? 0) !== 0;

/** Run `body` in one transaction with foreign keys off before BEGIN, putting both
 *  pragmas back as they were (the runner's rule, §5.4). */
async function inRunnerTransaction<T>(db: SqliteDriver, body: (exec: Exec) => Promise<T>): Promise<T> {
  const exec = execFor(db);
  const priorFK = pragmaOn(db, 'foreign_keys');
  const priorLegacy = pragmaOn(db, 'legacy_alter_table');
  try {
    db.exec('PRAGMA foreign_keys = OFF');
    await exec('BEGIN IMMEDIATE');
    try {
      const out = await body(exec);
      await exec('COMMIT');
      return out;
    } catch (e) {
      await exec('ROLLBACK').catch(() => {});
      throw e;
    }
  } finally {
    db.exec(`PRAGMA legacy_alter_table = ${priorLegacy ? 'ON' : 'OFF'}`);
    db.exec(`PRAGMA foreign_keys = ${priorFK ? 'ON' : 'OFF'}`);
  }
}

export interface Reconverged {
  /** Triggers and indexes the shape doesn't have, dropped. */
  dropped: string[];
  /** Triggers and indexes whose SQL differed from the shape's, dropped and made again. */
  recreated: string[];
  /** Objects of the shape the file lacked, made. */
  created: string[];
  /** Tables neither in the shape nor known extras, with their row counts. Never dropped. */
  broughtBack: { name: string; rows: number }[];
}

/** A file whose shape the recovery couldn't restore: what's left can only be in a
 *  table, and a table is never changed here. The open stops, as a failed step does. */
export class RecoveryError extends Error {
  constructor(readonly differences: string[]) {
    super(`The ledger's structure can't be restored to its version's: ${differences.join('; ')}`);
    this.name = 'RecoveryError';
  }
}

/** §2.6.2 step 1: re-converge the file to shapeAt(v), in one transaction. */
export async function reconverge(db: SqliteDriver, v: string, src: ShapeSource = CONTRACT_SOURCE): Promise<Reconverged> {
  const expected = await shapeFor(src, v);
  const objects = await objectsFor(src, v);
  const known = src.knownExtras;
  const out: Reconverged = { dropped: [], recreated: [], created: [], broughtBack: [] };
  return inRunnerTransaction(db, async (exec) => {
    const actual = fingerprint(db);
    for (const [kind, want, got, knownNames] of [
      ['INDEX', expected.indexes, actual.indexes, known.indexes],
      ['TRIGGER', expected.triggers, actual.triggers, known.triggers],
    ] as const) {
      for (const [name, g] of got) {
        const w = want.get(name);
        if (!w) {
          if (knownNames.includes(name)) continue;
          await exec(`DROP ${kind} "${name.replace(/"/g, '""')}"`);
          out.dropped.push(name);
        } else if (w.sql !== g.sql || w.table !== g.table) {
          await exec(`DROP ${kind} "${name.replace(/"/g, '""')}"`);
          out.recreated.push(name);
        }
      }
    }
    for (const name of actual.tables.keys()) {
      if (expected.tables.has(name) || known.tables.includes(name)) continue;
      const rows = Number((allOnce(db, `SELECT COUNT(*) AS n FROM "${name.replace(/"/g, '""')}"`)[0] as Row).n);
      out.broughtBack.push({ name, rows });
    }
    // Everything the shape has and the file now lacks, tables first: the
    // recreated objects come back here too, from the shape's own statements.
    const present = new Set((allOnce(db, 'SELECT name FROM sqlite_master') as Row[]).map((r) => String(r.name)));
    const rank = { table: 0, index: 1, trigger: 2, view: 3 } as const;
    for (const o of [...objects].sort((a, b) => rank[a.type] - rank[b.type] || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (present.has(o.name)) continue;
      await exec(o.sql);
      if (!out.recreated.includes(o.name)) out.created.push(o.name);
    }
    const left = shapeCheck(fingerprint(db), expected, known).differences.filter(
      (d) => !out.broughtBack.some((t) => d === `unknown table ${t.name}`),
    );
    if (left.length) throw new RecoveryError(left);
    return out;
  });
}

/** The full audit, never the 50 the web's display keeps. It lists the tables an
 *  older build brought back with rows (brought-back.ts), so they go on record. */
async function fullAudit(db: SqliteDriver): Promise<RecoveryProblem[]> {
  return auditLedger(execFor(db));
}

/** The keys recorded at the last full audit, or null when the ledger has none on record. */
export function readLastAuditKeys(db: SqliteDriver): string[] | null {
  const raw = metadata(db).last_audit;
  if (typeof raw !== 'string') return null;
  try {
    const keys = (JSON.parse(raw) as { keys?: unknown }).keys;
    return Array.isArray(keys) ? keys.map(String) : null;
  } catch {
    return null;
  }
}

/** `last_audit` as canonical JSON (§2.6.2 step 4, §5.3). `at` in whole seconds,
 *  as FinchCore writes it. */
export function lastAuditJson(now: string, contractVersion: string, problems: RecoveryProblem[]): string {
  const keys = [...new Set(problems.map(problemKey))].sort();
  return canonicalJson({ at: now.replace(/\.\d+Z$/, 'Z'), contract_version: contractVersion, keys });
}

/** Record an audit as the ledger's last one. A ledger without the column (from
 *  before the baseline upgrade) has nowhere to record it. */
export async function recordAudit(exec: Exec, now: string, problems: RecoveryProblem[]): Promise<void> {
  const cols = (await exec(`SELECT name FROM pragma_table_info('db_metadata')`)).map((r) => String(r.name));
  if (!cols.includes('last_audit')) return;
  const [row] = await exec('SELECT contract_version FROM db_metadata WHERE id = 1');
  await exec('UPDATE db_metadata SET last_audit = ? WHERE id = 1', [
    lastAuditJson(now, String(row?.contract_version ?? ''), problems),
  ]);
}

const runCtx = (src: ShapeSource, o: RecoveryOptions): RunContext => ({
  now: o.now,
  instanceId: o.instanceId,
  appVersion: o.appVersion,
  paired: src.paired,
  contract: { baselineDdl: src.baselineDdl, knownExtras: src.knownExtras },
});

/** The last write of a recovery: the audit on record, the mirror back at
 *  contract_version, and lowered_pending back to 0, in one statement. An
 *  import's staged copy also starts its new timeline here (§2.6.3, §7.1). */
async function finish(
  exec: Exec,
  now: string,
  problems: RecoveryProblem[],
  renew?: { instanceId: string; packVec: Vec },
): Promise<void> {
  await exec('BEGIN IMMEDIATE');
  try {
    await recordAudit(exec, now, problems);
    if (renew) await startImportedTimeline(exec, renew.instanceId, renew.packVec);
    await exec(
      `UPDATE db_metadata SET schema_version = MAX(COALESCE(schema_version, ''), contract_version), lowered_pending = 0
        WHERE id = 1 AND contract_version IS NOT NULL`,
    );
    await exec('COMMIT');
  } catch (e) {
    await exec('ROLLBACK').catch(() => {});
    throw e;
  }
}

/** §2.6.2, for the live ledger, before first paint. */
export async function recoverLiveLedger(db: SqliteDriver, o: RecoveryOptions): Promise<LiveRecovery> {
  const src = o.source ?? CONTRACT_SOURCE;
  const buildVersion = o.schemaVersion ?? versionOf(src, '');
  const state = loweredState(db);
  if (!state.lowered) return { kind: 'none' };
  const cv = state.contract!;
  // The skip case: this build can't build that shape. Write nothing.
  if (cv > buildVersion) return { kind: 'tooNew', contractVersion: cv };
  const exec = execFor(db);

  // 0. Acknowledge a fresh visit, once: from here on freshVisit is false, so a
  //    later launch never repeats it; a new visit lowers the mirror again. The
  //    older build's edits weren't counted, so the timeline ends (§7.1): only a
  //    pack made from this file after its return holds it.
  if (state.freshVisit) {
    await exec('BEGIN IMMEDIATE');
    try {
      await endTimeline(exec, o.instanceId);
      await exec('UPDATE db_metadata SET schema_version = contract_version, lowered_pending = 1 WHERE id = 1');
      await exec('COMMIT');
    } catch (e) {
      await exec('ROLLBACK').catch(() => {});
      throw e;
    }
  }
  // 1–2. Re-converge, then re-derive.
  await reconverge(db, cv, src);
  await rederive(db, o.now);
  // 3–4. The full audit, against the one on record.
  const problems = await fullAudit(db);
  const onRecord = readLastAuditKeys(db);
  const newProblems = onRecord === null ? [] : problems.filter((p) => !onRecord.includes(problemKey(p)));
  // 5. Hold only on new problems with a step waiting.
  const waiting = src.steps.filter((s) => s.version > cv);
  if (waiting.length && newProblems.length) return { kind: 'held', newProblems, problemCount: problems.length };
  const applied = await runContractSteps(db, src.steps, runCtx(src, o));
  await finish(exec, o.now, problems);
  return { kind: 'recovered', problemCount: problems.length, applied };
}

/** "Upgrade anyway" (§2.6.2 step 5), on a held ledger, after the caller kept a copy:
 *  the re-converge and re-derive again (they change nothing a second time), the
 *  current audit recorded so its problems are no longer new, the waiting steps,
 *  then lowered_pending back to 0. A failed step leaves the ledger at its last
 *  completed step, with the audit on record. */
export async function upgradeAnyway(db: SqliteDriver, o: RecoveryOptions): Promise<{ problemCount: number; applied: string[] }> {
  const src = o.source ?? CONTRACT_SOURCE;
  const state = loweredState(db);
  if (!state.lowered || state.contract === null) throw new Error('This ledger is not waiting for an upgrade.');
  const exec = execFor(db);
  await reconverge(db, state.contract, src);
  await rederive(db, o.now);
  const problems = await fullAudit(db);
  await recordAudit(exec, o.now, problems);
  const applied = await runContractSteps(db, src.steps, runCtx(src, o));
  await finish(exec, o.now, problems);
  return { problemCount: problems.length, applied };
}

/** §2.6.3 step 1: the staged copy of a lowered import is re-converged and
 *  re-derived before its waiting steps. A table an older build brought back
 *  is kept, and the import's audit lists it like any other problem. The skip
 *  case is the caller's: such an import is refused before this runs. */
export async function recoverImported(db: SqliteDriver, now: string, src: ShapeSource = CONTRACT_SOURCE): Promise<void> {
  const state = loweredState(db);
  if (!state.lowered || state.contract === null) return;
  await reconverge(db, state.contract, src);
  await rederive(db, now);
}

/** The staged copy's last write before the swap (§2.6.2 step 4, §2.6.3): its
 *  audit on record, the mirror restored, lowered_pending 0, and its new
 *  timeline holding the pack's (§7.1). Every import does it. */
export async function finishImport(
  db: SqliteDriver,
  now: string,
  problems: RecoveryProblem[],
  renew: { instanceId: string; packVec: Vec },
): Promise<void> {
  await finish(execFor(db), now, problems, renew);
}
