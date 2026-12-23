// frontend/scripts/upgrade-copy.ts — run the web's upgrade on a COPY of a backup and
// report what it did (plans/2026-12-15-contract-and-versions-design.md §6.6, §6.7
// item 2; CLAUDE.md's review extra for migrations).
//
//   cd frontend && bun scripts/upgrade-copy.ts <file> [<file> …]
//
// Each <file> is a ledger (.sqlite3, a legacy .sqlite3.bak) or a pack (.finch,
// .finch.bak). It is copied into a new temporary folder and never opened in
// place: the original is only read. For each file it prints the §6.6 counts
// as the file is, after the frozen list, and after the contract steps (the
// baseline upgrade first), then the checks: integrity, foreign keys, the shape
// against shapeAt(SCHEMA_VERSION), the audit, and how long the steps took. The
// temporary folder is removed afterwards. Exit code 1 if any file fails.
//
// A count that changes in the frozen list can be a known repair (the 2026-07-23
// merchant merge, for one); a count that changes in the contract steps is a
// failure, except `entries_fts`, which the baseline upgrade rebuilds.
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDb, execFor, applyPragmaBootstrap, allOnce, type SqliteDriver } from '@/backend/db/core/driver';
import { probe, admit } from '@/backend/db/core/version-probe';
import { migrate } from '@/backend/db/core/schema';
import { runContractSteps } from '@/backend/db/core/contract-runner';
import { contractCounts, fingerprint, shapeCheck } from '@/backend/db/core/contract-shape';
import { CONTRACT_KNOWN_EXTRAS, CONTRACT_SOURCE, shapeAt } from '@/backend/db/core/contract';
import { SCHEMA_VERSION } from '@/backend/db/core/contract.generated';
import { detectFileKind, parsePack, extractPack } from '@/backend/db/core/pack';
import { auditLedger } from '@/backend/db/core/entries';

async function stage(src: string, dir: string): Promise<string> {
  const bytes = new Uint8Array(await fs.readFile(src));
  const kind = detectFileKind(bytes.subarray(0, 16));
  if (kind === 'zip') return (await extractPack(await parsePack(bytes), path.join(dir, 'pack'))).dbPath;
  if (kind === 'sqlite') {
    const file = path.join(dir, 'finch.sqlite3');
    await fs.writeFile(file, bytes);
    return file;
  }
  throw new Error('not a ledger or a pack');
}

function table(rows: Record<string, Record<string, number>>): string {
  const keys = Object.keys(Object.values(rows)[0]);
  const cols = Object.keys(rows);
  const w = Math.max(...keys.map((k) => k.length));
  const lines = [`${''.padEnd(w)}  ${cols.map((c) => c.padStart(14)).join('')}`];
  for (const k of keys) {
    const vals = cols.map((c) => rows[c][k]);
    const mark = vals.every((v) => v === vals[0]) ? '' : '   <- changed';
    lines.push(`${k.padEnd(w)}  ${vals.map((v) => String(v).padStart(14)).join('')}${mark}`);
  }
  return lines.join('\n');
}

async function one(src: string): Promise<boolean> {
  console.log(`\n== ${src}`);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-upgrade-copy-'));
  let db: SqliteDriver | null = null;
  try {
    const file = await stage(src, dir);
    const found = await probe(file, 'import');
    const admission = admit(found);
    console.log(`probe: ${JSON.stringify(found)}  admit: ${JSON.stringify(admission)}`);
    if ('refuse' in admission) return false;
    db = await openDb(file);
    const asIs = contractCounts(db);
    applyPragmaBootstrap(db);
    const exec = execFor(db);
    await migrate(exec, { fresh: false });
    const frozen = contractCounts(db);
    const t0 = performance.now();
    const applied = await runContractSteps(db, CONTRACT_SOURCE.steps, {
      now: new Date().toISOString(),
      instanceId: 'upgrade-copy',
      appVersion: 'upgrade-copy',
      paired: CONTRACT_SOURCE.paired,
      contract: { baselineDdl: CONTRACT_SOURCE.baselineDdl, knownExtras: CONTRACT_SOURCE.knownExtras },
    });
    const ms = performance.now() - t0;
    const after = contractCounts(db);
    console.log(table({ 'as it is': asIs, 'frozen list': frozen, 'contract': after }));
    console.log(`contract steps applied: ${applied.join(', ') || 'none'} in ${ms.toFixed(0)} ms`);

    let ok = true;
    const stepChanged = Object.keys(after).filter((k) => k !== 'entries_fts' && after[k] !== frozen[k]);
    if (stepChanged.length) {
      console.log(`FAIL: the contract steps changed ${stepChanged.join(', ')}`);
      ok = false;
    }
    const integrity = String(Object.values(allOnce(db, 'PRAGMA integrity_check')[0])[0]);
    const fk = allOnce(db, 'PRAGMA foreign_key_check').length;
    const shape = shapeCheck(fingerprint(db), await shapeAt(SCHEMA_VERSION), CONTRACT_KNOWN_EXTRAS);
    const problems = await auditLedger(exec);
    console.log(`integrity_check: ${integrity}`);
    console.log(`foreign_key_check: ${fk} row(s)`);
    console.log(`shape vs shapeAt(${SCHEMA_VERSION}): ${shape.differences.length ? shape.differences.join('; ') : 'same'}` +
      (shape.extras.length ? `  (allowed extras: ${shape.extras.join(', ')})` : ''));
    console.log(`audit: ${problems.length} problem(s)${problems.length ? ': ' + problems.slice(0, 10).map((p) => `${p.code}${p.entryId ? ':' + p.entryId : ''}`).join(', ') : ''}`);
    if (integrity !== 'ok' || shape.differences.length) ok = false;
    console.log(ok ? 'OK' : 'FAILED');
    return ok;
  } catch (e) {
    console.log(`FAILED: ${(e as Error).message}`);
    return false;
  } finally {
    db?.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('usage: bun scripts/upgrade-copy.ts <ledger or pack> [...]');
  process.exit(2);
}
let allOk = true;
for (const f of files) allOk = (await one(path.resolve(f))) && allOk;
process.exit(allOk ? 0 : 1);
