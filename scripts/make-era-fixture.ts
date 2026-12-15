// frontend/scripts/make-era-fixture.ts — write the 2026-06-14-era web ledger
// with per-ledger merchants, from that era's own code.
//
// The file is the round-9 fixture of the version-checks design
// (plans/2026-12-15-contract-and-versions-design.md §3.2, §6.7, §11 item 2):
// a web ledger created before 2026-07-20 still has the per-ledger
// `counterparties` table, and today's engines fail to open it.
//
// It checks the era commit's `frontend/` out of git into a temp dir, borrows
// this checkout's node_modules, and runs that code: open (which creates and
// seeds a fresh file), then a second ledger with a merchant of its own whose
// name matches one in the first ledger, written through the era's own
// mutation handlers. The result is checkpointed into one self-contained file.
//
// Not part of export-fixtures.ts: that exports from TODAY's engine, and this
// file must come from the old one. The committed copy is the fixture; its
// timestamps differ on every run, so nothing compares a fresh run with it.
//
// Run from frontend/:  bun scripts/make-era-fixture.ts
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';

/** The last commit whose SCHEMA_VERSION is 2026-06-14T00:00:00Z: the parent of
 *  94cebd8c, which bumped it to 2026-07-17. */
export const ERA_COMMIT = '95a6fe529e20ec7bfbd20ae08e652428c85a3473';

const REPO_ROOT = path.join(import.meta.dir, '..', '..');
export const ERA_FIXTURE = path.join(
  REPO_ROOT,
  'ios/FinchCore/Tests/FinchCoreTests/Eras/web-2026-06-14-per-ledger-merchants.sqlite3',
);

const RUNNER = `
const out = process.argv[2];
process.env.FINCH_DB_DIR = out;
process.env.FINCH_DB_FILE = 'finch.sqlite3';
const { getServerDb, withWrite } = await import('./lib/db/core/server.ts');
const { applyMutation } = await import('./lib/db/mutate.ts');
await getServerDb();
await withWrite(async (exec) => {
  await applyMutation(exec, 'createLedger', { id: 'era-second', name: 'Travel', base: 'EUR' });
  // The same name as a merchant of the seeded ledger, in another case: two rows
  // that only became one list with the 2026-07-23 migration.
  const [first] = await exec("SELECT name FROM counterparties ORDER BY name LIMIT 1");
  await applyMutation(exec, 'createCounterparty', {
    id: 'cp-era-second', ledgerId: 'era-second', name: String(first.name).toUpperCase(),
  });
});
const db = await getServerDb();
db.driver.exec('PRAGMA wal_checkpoint(TRUNCATE)');
db.driver.close();
`;

async function main(): Promise<void> {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-era-fixture-'));
  try {
    const tree = path.join(work, 'tree');
    await fs.mkdir(tree);
    const archive = spawnSync('git', ['archive', ERA_COMMIT, 'frontend'], {
      cwd: REPO_ROOT, maxBuffer: 1 << 30,
    });
    if (archive.status !== 0) throw new Error(`git archive: ${archive.stderr.toString()}`);
    const untar = spawnSync('tar', ['-x', '-C', tree], { input: archive.stdout });
    if (untar.status !== 0) throw new Error(`tar: ${untar.stderr.toString()}`);
    const era = path.join(tree, 'frontend');
    await fs.symlink(path.join(REPO_ROOT, 'frontend', 'node_modules'), path.join(era, 'node_modules'));
    await fs.writeFile(path.join(era, 'make-era.ts'), RUNNER);

    const out = path.join(work, 'out');
    await fs.mkdir(out);
    const run = spawnSync(process.execPath, ['make-era.ts', out], { cwd: era, stdio: 'inherit' });
    if (run.status !== 0) throw new Error(`the era code exited ${run.status}`);

    const made = path.join(out, 'finch.sqlite3');
    for (const sfx of ['-wal', '-journal']) {
      const st = await fs.stat(made + sfx).catch(() => null);
      if (st && st.size > 0) throw new Error(`the era file still has a non-empty ${sfx}`);
    }
    await fs.mkdir(path.dirname(ERA_FIXTURE), { recursive: true });
    await fs.copyFile(made, ERA_FIXTURE);
    console.log(`make-era-fixture: wrote ${path.relative(REPO_ROOT, ERA_FIXTURE)} from ${ERA_COMMIT.slice(0, 8)}`);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
