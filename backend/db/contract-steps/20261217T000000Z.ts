// Contract step 6, the timeline (plans/2026-12-15-contract-and-versions-design.md
// §7.1, §7.6; contract/steps/20261217T000000Z/README.md is the spec both halves
// follow). FinchCore's Step20261217T000000Z.swift is the other half: the era
// harness proves the two give byte-equal dumps on every era.
//
// It gives db_metadata the four columns the overwrite warning reads, and starts
// the ledger on a new timeline whose history before this step can't be known:
// its own next import warns once (history_unknown = 1). A brand-new ledger never
// runs it; it is created with these columns and history_unknown = 0 (S2).

import type { PairedStep } from '../core/contract-runner';

export const VERSION = '2026-12-17T00:00:00Z';

/** The columns the step adds, in this order. */
export const ADDED_COLUMNS: readonly (readonly [column: string, decl: string])[] = [
  ['instance_id', "TEXT NOT NULL DEFAULT ''"],
  ['change_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['lineage', "TEXT NOT NULL DEFAULT '{}'"],
  ['history_unknown', 'INTEGER NOT NULL DEFAULT 0'],
];

export const step: PairedStep = async (exec, { instanceId }) => {
  // Each only where it is missing, as B adds its columns: a ledger made by this
  // build and then marked as from before the contract (tests do) already has them.
  const have = new Set((await exec(`SELECT name FROM pragma_table_info('db_metadata')`)).map((r) => String(r.name)));
  for (const [column, decl] of ADDED_COLUMNS) {
    if (!have.has(column)) await exec(`ALTER TABLE db_metadata ADD COLUMN ${column} ${decl}`);
  }
  await exec(
    `UPDATE db_metadata SET instance_id = ?, change_count = 0, lineage = '{}', history_unknown = 1 WHERE id = 1`,
    [instanceId],
  );
};
