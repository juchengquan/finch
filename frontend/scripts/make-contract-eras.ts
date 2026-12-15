// frontend/scripts/make-contract-eras.ts — write the web eras of the contract's
// era corpus, each from that era's own code
// (plans/2026-12-15-contract-and-versions-design.md §6.7 item 1, §5.3).
//
// One ledger per SCHEMA_VERSION the web shipped since the double-entry cutover.
// For each, the era commit's `frontend/` is checked out of git into a temp dir,
// borrows this checkout's node_modules, and runs: open (which creates and seeds
// a fresh file), then scripted writes through that era's own connection:
//   - every pending row is re-dated before 2000 ("due") or after 2090
//     ("upcoming"), so its pending_kind is the same whatever day a test runs
//     and whether "today" comes from `now` or a trigger's date('now') (§5.3);
//   - the values that broke a JSON or host-number dump (§12.7, §12.11):
//     0.1 + 0.2 as a rate, a '/' path and non-ASCII text in a note, and
//     2^53 + 1 as a sort order.
// The result is written as one self-contained file under contract/fixtures/eras/.
//
// Run rarely: only to add an era. The committed files are the fixtures; their
// timestamps differ on every run, so nothing compares a fresh run with them.
// After it, regenerate what is derived from them:
//   cd ios && swift run contract-eras            (the iOS post-frozen files)
//   cd frontend && bun scripts/write-contract-fixtures.ts
//
// Run from frontend/:  bun scripts/make-contract-eras.ts [era …]
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { openDb } from '@/lib/db/core/driver';
import { ERAS_DIR, eraFile, writeSelfContained } from '@/lib/db/core/contract-eras';

const REPO_ROOT = path.join(import.meta.dir, '..', '..');

/** Each era: the last commit whose SCHEMA_VERSION is that version (the parent of the next bump). */
export const WEB_ERAS: { era: string; version: string; commit: string }[] = [
  { era: 'web-2026-06-14', version: '2026-06-14T00:00:00Z', commit: '95a6fe529e20ec7bfbd20ae08e652428c85a3473' },
  { era: 'web-2026-07-17', version: '2026-07-17T00:00:00Z', commit: '0510283a14cdee2625142751fb1499ff94af053a' },
  { era: 'web-2026-07-20', version: '2026-07-20T00:00:00Z', commit: '1460b8a90ea75f1259819b112925f664d97a8f54' },
  { era: 'web-2026-07-21', version: '2026-07-21T00:00:00Z', commit: 'eba6d7f04e93c4f8025815bd26bca7927fff9efd' },
  { era: 'web-2026-07-22', version: '2026-07-22T00:00:00Z', commit: '960c543eff3d85410584b9a4f12e7b0c4f1e3fd7' },
  { era: 'web-2026-07-23', version: '2026-07-23T00:00:00Z', commit: 'bcd05f9aa20c91243d4dfecf6b6a451d698426a0' },
  { era: 'web-2026-08-12T00', version: '2026-08-12T00:00:00Z', commit: '86aaaedbfaa2c7efd5eeadb6e22c8e6cb6825638' },
  { era: 'web-2026-08-12T01', version: '2026-08-12T01:00:00Z', commit: 'c326f0fe679ba58ac602eb0ef88e77b3ce2c6509' },
  { era: 'web-2026-10-19', version: '2026-10-19T00:00:00Z', commit: '6ee34f3a5dc414325e0bf21b7360707a7a34a3a3' },
];

const RUNNER = `
const out = process.argv[2];
process.env.FINCH_DB_DIR = out;
process.env.FINCH_DB_FILE = 'finch.sqlite3';
const { getServerDb, withWrite } = await import('./lib/db/core/server.ts');
await getServerDb();
await withWrite(async (exec) => {
  const pending = await exec("SELECT id FROM entries WHERE status = 'pending' ORDER BY id");
  for (const [i, row] of pending.entries()) {
    const day = String((i % 9) + 1).padStart(2, '0');
    await exec('UPDATE entries SET date = ? WHERE id = ?', [i % 2 ? '2091-03-' + day : '1999-11-' + day, row.id]);
  }
  await exec("INSERT OR REPLACE INTO exchange_rates (date, currency, rate, source) VALUES ('1999-01-01', 'XTS', ?, 'era')", [0.1 + 0.2]);
  const [entry] = await exec("SELECT id FROM entries WHERE status = 'confirmed' ORDER BY id LIMIT 1");
  await exec('UPDATE entries SET notes = ? WHERE id = ?', ['attachments/2026/a.jpg — Café 東京 ☕', entry.id]);
  const [cat] = await exec('SELECT id FROM categories WHERE system IS NULL ORDER BY id LIMIT 1');
  await exec('UPDATE categories SET sort_order = 9007199254740993 WHERE id = ?', [cat.id]);
});
const db = await getServerDb();
db.driver.exec('PRAGMA wal_checkpoint(TRUNCATE)');
db.driver.close();
`;

async function makeEra(e: (typeof WEB_ERAS)[number]): Promise<void> {
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-contract-era-'));
  try {
    const tree = path.join(work, 'tree');
    await fs.mkdir(tree);
    const archive = spawnSync('git', ['archive', e.commit, 'frontend'], { cwd: REPO_ROOT, maxBuffer: 1 << 30 });
    if (archive.status !== 0) throw new Error(`git archive ${e.commit}: ${archive.stderr.toString()}`);
    const untar = spawnSync('tar', ['-x', '-C', tree], { input: archive.stdout });
    if (untar.status !== 0) throw new Error(`tar: ${untar.stderr.toString()}`);
    const era = path.join(tree, 'frontend');
    const declared = /export const SCHEMA_VERSION = '([^']+)'/.exec(await fs.readFile(path.join(era, 'lib/db/core/schema.ts'), 'utf8'))?.[1];
    if (declared !== e.version) throw new Error(`${e.era}: ${e.commit.slice(0, 8)} declares ${declared}, not ${e.version}`);
    await fs.symlink(path.join(REPO_ROOT, 'frontend', 'node_modules'), path.join(era, 'node_modules'));
    await fs.writeFile(path.join(era, 'make-era.ts'), RUNNER);

    const out = path.join(work, 'out');
    await fs.mkdir(out);
    const run = spawnSync(process.execPath, ['make-era.ts', out], { cwd: era, stdio: 'inherit' });
    if (run.status !== 0) throw new Error(`${e.era}: the era code exited ${run.status}`);

    const made = path.join(out, 'finch.sqlite3');
    const db = await openDb(made);
    try {
      const [{ v }] = db.prepare('SELECT schema_version AS v FROM db_metadata').all() as { v: string }[];
      if (v !== e.version) throw new Error(`${e.era}: the file says ${v}`);
      await writeSelfContained(db, eraFile(e.era));
    } finally {
      db.close();
    }
    console.log(`make-contract-eras: wrote ${path.relative(REPO_ROOT, eraFile(e.era))} from ${e.commit.slice(0, 8)}`);
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const only = process.argv.slice(2);
  await fs.mkdir(ERAS_DIR, { recursive: true });
  for (const e of WEB_ERAS) if (only.length === 0 || only.includes(e.era)) await makeEra(e);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
