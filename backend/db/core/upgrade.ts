// Bring an admitted ledger up to this build (plans/2026-12-15-contract-and-versions-design.md
// §3.2, §4.4, §5.4, §2.6): the one upgrade path for the live ledger (server.ts open())
// and for every import's staged copy (staged-import.ts). FinchCore's
// `Migrations.runAll` is the same order.
//
//   fresh:     the contract's DDL, the seed, the S2 stamp (contract_version set,
//              so the frozen list never runs on it);
//   existing:  the frozen MIGRATIONS, only while contract_version is NULL, with
//              their one FROZEN_VERSION stamp; then, for a ledger an older finch
//              has opened (`lowered`), the recovery (lowered-recovery.ts); then
//              the contract runner, every step above contract_version.
//
// The caller has already probed and admitted the file, and holds the only
// connection to it, outside any transaction (the runner sets foreign_keys
// before BEGIN).

import { randomUUID } from 'node:crypto';
import { execFor, type SqliteDriver } from './driver';
import { applySchema, migrate } from './schema';
import { seedDatabase } from './seed';
import { runContractSteps, type RunContext } from './contract-runner';
import { CONTRACT_SOURCE, contractSource, buildVersion, _setContractSourceForTests } from './contract';
import { SCHEMA_VERSION } from './contract.generated';
import { recoverImported, recoverLiveLedger, type LiveRecovery } from './lowered-recovery';

function appVersion(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pkg = require('@/backend/package.json') as { version?: string };
    return String(pkg.version ?? '0.0.0');
  } catch {
    return '0.0.0';
  }
}

// The step list this build runs lives in contract.ts (with its test seam), so
// the audit can read it too; re-exported for the paths that upgrade.
export { contractSource, buildVersion, _setContractSourceForTests };

export interface UpgradeOptions {
  /** A brand-new file: created from the contract's DDL and seeded. */
  fresh?: boolean;
  /** The live ledger runs the full recovery when lowered (it may hold); an
   *  import's staged copy runs its variant (§2.6.3). Live by default. */
  purpose?: 'live' | 'import';
  /** The steps to run; the contract's own by default (tests pass others). */
  source?: typeof CONTRACT_SOURCE;
  /** ISO-8601 UTC; defaults to the clock. The steps' only source of "today". */
  now?: string;
}

export interface UpgradeResult {
  /** The contract steps applied. */
  applied: string[];
  /** For the live ledger: what the recovery did (`none` when it wasn't lowered). */
  recovery: LiveRecovery;
}

export async function upgradeLedger(db: SqliteDriver, opts: UpgradeOptions = {}): Promise<UpgradeResult> {
  const exec = execFor(db);
  const none: LiveRecovery = { kind: 'none' };
  if (opts.fresh) {
    await applySchema(exec);
    await seedDatabase(exec);
    await migrate(exec, { fresh: true });
    return { applied: [], recovery: none };
  }
  await migrate(exec, { fresh: false });
  const src = opts.source ?? contractSource();
  const now = opts.now ?? nowIsoSeconds();
  const ctx: RunContext = {
    now,
    instanceId: randomUUID(),
    appVersion: appVersion(),
    paired: src.paired,
    contract: { baselineDdl: src.baselineDdl, knownExtras: src.knownExtras },
  };
  if (opts.purpose === 'import') {
    await recoverImported(db, now, src);
    return { applied: await runContractSteps(db, src.steps, ctx), recovery: none };
  }
  const recovery = await recoverLiveLedger(db, {
    source: src,
    schemaVersion: src.steps.length ? src.steps[src.steps.length - 1].version : SCHEMA_VERSION,
    now,
    instanceId: ctx.instanceId,
    appVersion: ctx.appVersion,
  });
  if (recovery.kind === 'recovered') return { applied: recovery.applied, recovery };
  if (recovery.kind !== 'none') return { applied: [], recovery };
  return { applied: await runContractSteps(db, src.steps, ctx), recovery };
}

/** Now, as ISO-8601 UTC in whole seconds, as FinchCore's `Migrations.nowISO`. */
export function nowIsoSeconds(): string {
  return new Date().toISOString().replace(/\.\d+Z$/, 'Z');
}
