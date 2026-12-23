// The contract runner (plans/2026-12-15-contract-and-versions-design.md §5.4).
// It applies every contract step above a ledger's `contract_version`, each in
// its own transaction, and stamps the three version columns as the step's
// last statement (S1, §3.1). FinchCore's ContractRunner.swift runs the same
// algorithm.
//
// - Pragma needs are declared by the step, never inferred from its text.
//   `foreign_keys` is switched OFF before BEGIN (inside a transaction it is a
//   no-op), and both pragmas are put back to the values they had before the
//   step, not forced to a default.
// - No error is swallowed. A failed step rolls back, leaves the ledger at its
//   last completed step, and throws a ContractStepError naming its version.
//   (The frozen web list's `isAlreadyAppliedError` is never on this path.)
// - Only NEW foreign-key breakage fails a step that turns foreign keys off:
//   breakage already in the file is not the step's doing.
//
// Imports nothing generated: contract/tools/generate.ts runs it to compute the
// shape hashes.

import type { SqliteDriver } from './driver';
import { execFor } from './driver';
import type { Exec } from './repo';

export interface ContractStep {
  /** `YYYY-MM-DDTHH:MM:SSZ`; also the folder name under contract/steps/, without punctuation. */
  version: string;
  minReaderVersion: string;
  kind: 'sql' | 'paired';
  foreignKeysOff: boolean;
  legacyAlterTable: boolean;
  summary: string;
  /** The §6.6 counts this step may change (keys of CONTRACT_COUNT_KEYS); every other
   *  count must be the same after it as before (§5.1.1). step.json's `changes_counts`. */
  changesCounts?: readonly string[];
  /** kind "sql": up.sql, run as one multi-statement string. */
  sql?: string;
}

/** What the contract gives a paired step besides the clock: the frozen baseline
 *  DDL and the known extras (contract/baseline.sql, contract/known-extras.json).
 *  Passed in, so a step module imports nothing generated (the generator runs it). */
export interface StepContract {
  baselineDdl: string;
  knownExtras: { tables: readonly string[]; indexes: readonly string[]; triggers: readonly string[] };
}

/** A paired step's TypeScript half (§5.3): everything clock- or chance-dependent comes
 *  in, and so does the connection (a step that checks its own result reads the
 *  file's shape through it) and the contract it builds to. */
export type PairedStep = (
  exec: Exec,
  ctx: { now: string; instanceId: string; db: SqliteDriver; contract: StepContract | null },
) => Promise<void>;

export interface RunContext {
  /** ISO-8601 UTC; the stamp's `updated_at`, and a paired step's "today". */
  now: string;
  instanceId: string;
  appVersion: string;
  paired: Readonly<Record<string, PairedStep>>;
  /** Run steps up to and including this version only (shapeAt, §2.6.2). */
  upTo?: string;
  /** Handed to paired steps; a step that needs it fails loudly without it. */
  contract?: StepContract;
}

export class ContractStepError extends Error {
  constructor(
    readonly version: string,
    readonly sqliteCode: string | null,
    readonly detail: string,
  ) {
    super(`Contract step ${version} failed: ${detail}`);
    this.name = 'ContractStepError';
  }
}

/** The ledger's `contract_version`: '' when the column, the table or the row is absent. */
export async function readContractVersion(exec: Exec): Promise<string> {
  const cols = await exec(`SELECT name FROM pragma_table_info('db_metadata')`);
  if (!cols.some((c) => c.name === 'contract_version')) return '';
  const row = (await exec('SELECT contract_version FROM db_metadata WHERE id = 1'))[0];
  return row?.contract_version == null ? '' : String(row.contract_version);
}

/** S1: the last statement of a completed step. Every column is raised with MAX, never lowered. */
export const STAMP_SQL = `UPDATE db_metadata
   SET contract_version   = MAX(COALESCE(contract_version, ''), ?),
       schema_version     = MAX(COALESCE(schema_version, ''), ?),
       min_reader_version = MAX(COALESCE(min_reader_version, ''), ?),
       app_version = ?, updated_at = ?
 WHERE id = 1`;

const pragmaOn = async (exec: Exec, name: string): Promise<boolean> =>
  Number(Object.values((await exec(`PRAGMA ${name}`))[0] ?? {})[0] ?? 0) !== 0;

const errorCode = (e: unknown): string | null => {
  const code = (e as { code?: unknown })?.code;
  return typeof code === 'string' ? code : null;
};

const inTransaction = (db: SqliteDriver): boolean => Boolean((db as { inTransaction?: boolean }).inTransaction);

/** Apply every step above the ledger's contract_version, in version order. Returns the versions applied. */
export async function runContractSteps(
  db: SqliteDriver,
  steps: readonly ContractStep[],
  ctx: RunContext,
): Promise<string[]> {
  const exec = execFor(db);
  const applied: string[] = [];
  const current = await readContractVersion(exec);
  const due = [...steps]
    .filter((s) => s.version > current && (ctx.upTo === undefined || s.version <= ctx.upTo))
    .sort((a, b) => (a.version < b.version ? -1 : a.version > b.version ? 1 : 0));
  for (const step of due) {
    await runOne(db, exec, step, ctx);
    applied.push(step.version);
  }
  return applied;
}

async function runOne(db: SqliteDriver, exec: Exec, step: ContractStep, ctx: RunContext): Promise<void> {
  const priorFK = await pragmaOn(exec, 'foreign_keys');
  const priorLegacy = await pragmaOn(exec, 'legacy_alter_table');
  try {
    if (step.foreignKeysOff) {
      await exec('PRAGMA foreign_keys = OFF');
      if (await pragmaOn(exec, 'foreign_keys')) {
        throw new ContractStepError(step.version, null, 'foreign_keys is still ON: a transaction was already open');
      }
    }
    const brokenBefore = step.foreignKeysOff ? (await exec('PRAGMA foreign_key_check')).length : 0;
    await exec('BEGIN IMMEDIATE');
    try {
      if (step.legacyAlterTable) await exec('PRAGMA legacy_alter_table = ON');
      await runBody(db, exec, step, ctx);
      if (step.foreignKeysOff) {
        const broken = (await exec('PRAGMA foreign_key_check')).length;
        if (broken > brokenBefore) {
          throw new ContractStepError(step.version, null, `broke ${broken - brokenBefore} foreign key reference(s)`);
        }
      }
      await exec(STAMP_SQL, [step.version, step.version, step.minReaderVersion, ctx.appVersion, ctx.now]);
      await exec('COMMIT');
    } catch (e) {
      if (inTransaction(db)) await exec('ROLLBACK');
      if (e instanceof ContractStepError) throw e;
      throw new ContractStepError(step.version, errorCode(e), String((e as Error)?.message ?? e));
    }
  } finally {
    await exec(`PRAGMA legacy_alter_table = ${priorLegacy ? 'ON' : 'OFF'}`);
    await exec(`PRAGMA foreign_keys = ${priorFK ? 'ON' : 'OFF'}`);
  }
}

async function runBody(db: SqliteDriver, exec: Exec, step: ContractStep, ctx: RunContext): Promise<void> {
  if (step.kind === 'sql') {
    await exec(step.sql ?? '');
    return;
  }
  const impl = ctx.paired[step.version];
  if (!impl) throw new ContractStepError(step.version, null, 'no TypeScript implementation is registered for this paired step');
  await impl(exec, { now: ctx.now, instanceId: ctx.instanceId, db, contract: ctx.contract ?? null });
}
