import { test, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDb, execFor, runOnce, _openStatementCountForTests } from './driver';

// A closed connection must really be closed. On bun:sqlite, close() leaves it
// open, unseen, while a prepare()d statement is unfinalized, holding the
// file's -shm; once a swap has removed that -shm, the next open of the same
// file fails with SQLITE_IOERR_VNODE (a swap rolled back after removing the
// live sidecars reopens the same file).

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-driver-close-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

test('after close, removing the sidecars leaves the file openable, whichever way statements were made', async () => {
  const file = path.join(dir, 'x.sqlite3');
  const db = await openDb(file);
  const exec = execFor(db);
  db.exec('PRAGMA journal_mode = WAL');
  await exec('CREATE TABLE t (v TEXT)');
  await exec('INSERT INTO t VALUES (?)', ['a']);
  expect(await exec('SELECT v FROM t')).toEqual([{ v: 'a' }]);
  db.prepare('SELECT count(*) AS n FROM t').all();
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  for (const sfx of ['-wal', '-shm']) await fs.rm(file + sfx, { force: true });

  const again = await openDb(file, { readonly: false, busyTimeoutMs: 100 });
  try {
    expect(again.prepare('SELECT v FROM t').all()).toEqual([{ v: 'a' }]);
  } finally {
    again.close();
  }
});

test('execFor and runOnce leave no statement open on a long-lived connection', async () => {
  const file = path.join(dir, 'y.sqlite3');
  const db = await openDb(file);
  try {
    const exec = execFor(db);
    await exec('CREATE TABLE t (v TEXT)');
    await exec('INSERT INTO t VALUES (?)', ['a']);
    await exec('SELECT v FROM t');
    runOnce(db, 'VACUUM INTO ?', path.join(dir, 'copy.sqlite3'));
    // better-sqlite3 has nothing to finalize: -1.
    expect([0, -1]).toContain(_openStatementCountForTests(db));
    if (typeof Bun !== 'undefined') expect(_openStatementCountForTests(db)).toBe(0);
  } finally {
    db.close();
  }
});
