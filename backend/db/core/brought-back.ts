// The audit's one file-wide check that isn't about the books: a table an older
// finch brought back (plans/2026-12-15-contract-and-versions-design.md §2.6.2
// step 1, "reported as an audit problem"). A table that is neither in the shape
// of the ledger's own contract version nor a known extra, and holds rows, is data
// an older build wrote that this build will never read. The recovery never drops
// it; the audit lists it, so it shows in Settings and goes on record in
// last_audit like any other problem. FinchCore's `Audit.broughtBackTables` is the
// same check, with the same detail text.

import type { Exec } from './repo';
import type { AuditProblem } from '@/shared/types/audit';
import { buildVersion, contractSource, shapeOfBuildAt } from './contract';

/** `goals: 1 row`, `goals: 3 rows`: both apps word it the same. */
export const broughtBackDetail = (table: string, rows: number): string => `${table}: ${rows} row${rows === 1 ? '' : 's'}`;

export async function broughtBackTables(exec: Exec): Promise<AuditProblem[]> {
  const cols = await exec(`SELECT name FROM pragma_table_info('db_metadata')`);
  if (!cols.some((c) => c.name === 'contract_version')) return []; // from before the contract
  const cv = String((await exec('SELECT contract_version FROM db_metadata WHERE id = 1'))[0]?.contract_version ?? '');
  // No version, or a shape a newer finch made: this build can't tell what belongs.
  if (!cv || cv > buildVersion()) return [];
  const shape = await shapeOfBuildAt(cv);
  const known = contractSource().knownExtras.tables;
  const tables = await exec(
    `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`,
  );
  const virtuals = tables.filter((t) => /^CREATE VIRTUAL TABLE/i.test(String(t.sql))).map((t) => String(t.name));
  const problems: AuditProblem[] = [];
  for (const t of tables) {
    const name = String(t.name);
    if (shape.tables.has(name) || known.includes(name) || virtuals.some((v) => name.startsWith(v + '_'))) continue;
    const rows = Number((await exec(`SELECT COUNT(*) AS n FROM "${name.replace(/"/g, '""')}"`))[0].n);
    if (rows > 0) problems.push({ code: 'brought-back-table', detail: broughtBackDetail(name, rows) });
  }
  return problems;
}
