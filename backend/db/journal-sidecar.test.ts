import { test, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getServerDb,
  exportDbBytes,
  exportPackBytes,
  importDbBytes,
  importPackBytes,
  restoreBackup,
  _resetServerDbForTests,
} from './core/server';

// A stale `-journal` beside a swapped-in file may be taken for a hot journal
// of the new file, and nothing ties a rollback journal to the database it came
// from; the swap removes it with the other sidecars
// (plans/2026-12-15-contract-and-versions-design.md §2.2.2).

let dir: string;
let originalDir: string | undefined;
let originalInterval: string | undefined;
beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  originalInterval = process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-journal-sidecar-'));
  process.env.FINCH_DB_DIR = dir;
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  _resetServerDbForTests();
});
afterEach(async () => {
  _resetServerDbForTests();
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  if (originalInterval === undefined) delete process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  else process.env.FINCH_BACKUP_MIN_INTERVAL_MS = originalInterval;
  await fs.rm(dir, { recursive: true, force: true });
});

const journal = () => path.join(dir, 'finch.sqlite3-journal');

test('a database import removes a stale -journal beside the live file', async () => {
  await getServerDb();
  const { bytes } = await exportDbBytes();
  await fs.writeFile(journal(), 'a rollback journal from some other file');
  await importDbBytes(bytes);
  expect(existsSync(journal())).toBe(false);
});

test('a pack import removes it too', async () => {
  await getServerDb();
  const { bytes } = await exportPackBytes();
  await fs.writeFile(journal(), 'a rollback journal from some other file');
  await importPackBytes(bytes);
  expect(existsSync(journal())).toBe(false);
});

test('a restore removes it too, and the restored ledger opens with only committed rows', async () => {
  await getServerDb();
  const { bytes } = await exportPackBytes();
  const name = 'finch-2026-12-01T00-00-00Z.finch.bak';
  await fs.writeFile(path.join(dir, name), bytes);
  await fs.writeFile(journal(), 'a rollback journal from some other file');
  await restoreBackup(name);
  expect(existsSync(journal())).toBe(false);
  const db = await getServerDb();
  const [check] = await db.exec('PRAGMA integrity_check');
  expect(Object.values(check)[0]).toBe('ok');
});
