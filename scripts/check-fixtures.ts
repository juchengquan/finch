// frontend/scripts/check-fixtures.ts — fail when the committed parity fixtures
// don't match a fresh export.
//
// Exports into a temp dir and compares it with the committed copies by content
// (see fixture-freshness.ts). Exit 0 when they match; exit 1 with the stale
// files and the regenerate command when they don't.
//
// Run from frontend/:  bun scripts/check-fixtures.ts
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { exportFixtures } from './export-fixtures';
import { staleFixtures, staleReport } from './fixture-freshness';

const REPO_ROOT = path.join(import.meta.dir, '..', '..');

async function main(): Promise<number> {
  const fresh = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-fixtures-fresh-'));
  try {
    const { uncoveredAuditCodes } = await exportFixtures(fresh, () => {});
    if (uncoveredAuditCodes.length) {
      console.error(`export-fixtures: UNCOVERED audit codes: ${uncoveredAuditCodes.join(', ')}`);
      return 2;
    }
    const stale = await staleFixtures(REPO_ROOT, fresh);
    if (stale.length) {
      console.error(staleReport(stale));
      return 1;
    }
    console.log('check-fixtures: the committed parity fixtures match a fresh export.');
    return 0;
  } finally {
    await fs.rm(fresh, { recursive: true, force: true });
  }
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
