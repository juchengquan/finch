// /api/health's ledger state (backend/api/health): what the program has, said without
// opening anything, and without ledger data.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDb } from './driver';
import { _resetServerDbForTests, _setProbeBusyTimeoutForTests, getServerDb, ledgerStatus } from './server';

let dir: string;
const env = process.env.FINCH_DB_DIR;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-health-'));
  process.env.FINCH_DB_DIR = dir;
  await _resetServerDbForTests();
});
afterEach(async () => {
  await _resetServerDbForTests();
  if (env === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = env;
  await fs.rm(dir, { recursive: true, force: true });
});

test('not opened yet: it says so, and opens nothing', async () => {
  expect(await ledgerStatus()).toEqual({ state: 'notOpen' });
  expect(await fs.readdir(dir)).toEqual([]);
});

test('open, once a request has opened it', async () => {
  await getServerDb();
  expect(await ledgerStatus()).toEqual({ state: 'open' });
  // The reason is gone for good once an open works.
  await _resetServerDbForTests();
  expect(await ledgerStatus()).toEqual({ state: 'notOpen' });
});

test('busy: the reason stays after the request, until an open succeeds', async () => {
  await getServerDb();
  await _resetServerDbForTests();
  const holder = await openDb(path.join(dir, 'finch.sqlite3'));
  // As the program itself holds it: exclusive locking, kept after the write.
  holder.exec('PRAGMA locking_mode = EXCLUSIVE');
  holder.exec('BEGIN IMMEDIATE');
  holder.exec("UPDATE db_metadata SET app_version = 'held'");
  holder.exec('COMMIT');
  const restore = _setProbeBusyTimeoutForTests(50);
  try {
    const err = await getServerDb().then(() => null, (e: unknown) => e as Error);
    expect((err as { code?: string }).code).toBe('error.ledgerBusy');
    expect(await ledgerStatus()).toMatchObject({ state: 'busy', code: 'error.ledgerBusy' });
  } finally {
    restore();
    holder.close();
  }
  await getServerDb();
  expect(await ledgerStatus()).toEqual({ state: 'open' });
  // The reason is gone for good once an open works.
  await _resetServerDbForTests();
  expect(await ledgerStatus()).toEqual({ state: 'notOpen' });
});

test('refused: the ledger finch won’t open, with why', async () => {
  await getServerDb();
  await _resetServerDbForTests();
  const db = await openDb(path.join(dir, 'finch.sqlite3'));
  db.prepare("UPDATE db_metadata SET min_reader_version = '9999-01-01T00:00:00Z'").run();
  db.close();
  await expect(getServerDb()).rejects.toBeDefined();
  const status = await ledgerStatus();
  expect(status).toMatchObject({ state: 'refused', code: expect.stringMatching(/^error\.ledgerRefused\./) });
  expect(status).not.toHaveProperty('transactions'); // no ledger data
});
