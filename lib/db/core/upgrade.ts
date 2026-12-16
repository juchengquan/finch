// Bring an admitted ledger up to this build (plans/2026-12-15-contract-and-versions-design.md
// §3.2, §4.4, §5.4): the one upgrade path for the live ledger (server.ts open())
// and for every import's staged copy (staged-import.ts). FinchCore's
// `Migrations.runAll` is the same order.
//
//   fresh:     the contract's DDL, the seed, the S2 stamp (contract_version set,
//              so the frozen list never runs on it);
//   existing:  the frozen MIGRATIONS, only while contract_version is NULL, with
//              their one FROZEN_VERSION stamp; then the contract runner, every
//              step above contract_version (the first is the baseline upgrade B).
//
// The caller has already probed and admitted the file, and holds the only
// connection to it, outside any transaction (the runner sets foreign_keys
// before BEGIN).

import { randomUUID } from 'node:crypto';
import { execFor, type SqliteDriver } from './driver';
import { applySchema, migrate } from './schema';
import { seedDatabase } from './seed';
import { runContractSteps, type RunContext } from './contract-runner';
import { CONTRACT_SOURCE } from './contract';

function appVersion(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pkg = require('@/package.json') as { version?: string };
    return String(pkg.version ?? '0.0.0');
  } catch {
    return '0.0.0';
  }
}

export interface UpgradeOptions {
  /** A brand-new file: created from the contract's DDL and seeded. */
  fresh?: boolean;
  /** The steps to run; the contract's own by default (tests pass others). */
  source?: typeof CONTRACT_SOURCE;
  /** ISO-8601 UTC; defaults to the clock. The steps' only source of "today". */
  now?: string;
}

/** Returns the contract steps applied (none on a fresh file). */
export async function upgradeLedger(db: SqliteDriver, opts: UpgradeOptions = {}): Promise<string[]> {
  const exec = execFor(db);
  if (opts.fresh) {
    await applySchema(exec);
    await seedDatabase(exec);
    await migrate(exec, { fresh: true });
    return [];
  }
  await migrate(exec, { fresh: false });
  const src = opts.source ?? CONTRACT_SOURCE;
  const ctx: RunContext = {
    now: opts.now ?? new Date().toISOString(),
    instanceId: randomUUID(),
    appVersion: appVersion(),
    paired: src.paired,
    contract: { baselineDdl: src.baselineDdl, knownExtras: src.knownExtras },
  };
  return runContractSteps(db, src.steps, ctx);
}
