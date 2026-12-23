import { test, expect, beforeEach, afterEach } from 'bun:test';
import { Database } from 'bun:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDb } from './driver';
import { sealStagedFile } from './staged-import';

// Before the staged copy is swapped in, its main file must hold every row
// (plans/2026-12-15-contract-and-versions-design.md §2.2.1 item 3): with a
// connection still open, the rows can live only in the -wal, and a copy of the
// main file alone lacks them.

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-staged-import-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

test('sealing checkpoints the -wal into the main file and closes the connection', async () => {
  const file = path.join(dir, 'finch.sqlite3');
  const db = await openDb(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('in the wal')");
  await sealStagedFile(file, [db]);
  const alone = path.join(dir, 'alone.sqlite3');
  await fs.copyFile(file, alone);
  const check = new Database(alone);
  try {
    expect(check.prepare('SELECT v FROM t').all()).toEqual([{ v: 'in the wal' }]);
  } finally {
    check.close();
  }
  expect(() => db.prepare('SELECT 1').all()).toThrow();
});

test('a connection it was not given, still reading, leaves rows in the -wal: sealing refuses', async () => {
  const file = path.join(dir, 'finch.sqlite3');
  const db = await openDb(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA wal_autocheckpoint = 0');
  db.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('in the wal')");
  const reader = new Database(file);
  reader.exec('BEGIN');
  reader.prepare('SELECT * FROM t').all();
  try {
    await expect(sealStagedFile(file, [db])).rejects.toThrow(/-wal/);
  } finally {
    reader.exec('COMMIT');
    reader.close();
  }
});

test('a -journal beside the staged file: sealing refuses', async () => {
  const file = path.join(dir, 'finch.sqlite3');
  const db = await openDb(file);
  db.exec('CREATE TABLE t (v TEXT)');
  await fs.writeFile(`${file}-journal`, 'a journal');
  await expect(sealStagedFile(file, [db])).rejects.toThrow(/-journal/);
});
