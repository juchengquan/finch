import { test, expect, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { vacuumPrivateCopy } from './as-is-copy';

// The as-is export's fallback for a ledger it can't read in place (a WAL
// ledger in a read-only folder, better-sqlite3's 1544): read a private copy
// of its files. The copy is taken with no lock, so it can be torn; a copy
// that fails PRAGMA quick_check is never exported.

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-as-is-copy-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

/** A WAL ledger with a table only in its -wal, as a stopped server leaves it. */
async function walLedger(): Promise<string> {
  const src = path.join(dir, 'src.sqlite3');
  const w = new Database(src);
  w.exec('PRAGMA page_size = 1024');
  w.exec('PRAGMA journal_mode = WAL');
  w.exec('CREATE TABLE base (v TEXT)');
  const ins = w.prepare('INSERT INTO base VALUES (?)');
  for (let i = 0; i < 400; i++) ins.run(`row-${i}-${'x'.repeat(60)}`);
  ins.finalize();
  w.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  w.exec('PRAGMA wal_autocheckpoint = 0');
  w.exec("CREATE TABLE only_in_wal (v TEXT); INSERT INTO only_in_wal VALUES ('newest')");
  const live = path.join(dir, 'live.sqlite3');
  for (const sfx of ['', '-wal']) await fs.copyFile(src + sfx, live + sfx);
  w.close();
  return live;
}

test('a sound copy is vacuumed with its -wal rows', async () => {
  const live = await walLedger();
  const work = await fs.mkdtemp(path.join(dir, 'work-'));
  const out = path.join(dir, 'out.sqlite3');
  await vacuumPrivateCopy(live, work, out);
  const db = new Database(out);
  try {
    expect(db.prepare('SELECT v FROM only_in_wal').all()).toEqual([{ v: 'newest' }]);
    expect(db.prepare('SELECT count(*) AS n FROM base').get()).toEqual({ n: 400 });
  } finally {
    db.close();
  }
});

test('a torn copy fails quick_check and nothing is written', async () => {
  const live = await walLedger();
  // Pages of `base` overwritten mid-file, as a copy taken during a write can be.
  const fh = await fs.open(live, 'r+');
  try {
    await fh.write(Buffer.alloc(3 * 1024, 0x5a), 0, 3 * 1024, 4 * 1024);
  } finally {
    await fh.close();
  }
  const work = await fs.mkdtemp(path.join(dir, 'work-'));
  const out = path.join(dir, 'out.sqlite3');
  await expect(vacuumPrivateCopy(live, work, out)).rejects.toThrow(/quick_check/);
  expect(await fs.stat(out).catch(() => null)).toBeNull();
});
