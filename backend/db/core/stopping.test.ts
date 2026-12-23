// A program that is stopping: what runs finishes, what waits is refused, and the ledger
// is closed last (backend/server/main.ts).

import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _resetServerDbForTests, beginStopping, closeLedger, ownShutdown, withDb, withWrite } from './server';

let dir: string;
const env = process.env.FINCH_DB_DIR;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-stopping-'));
  process.env.FINCH_DB_DIR = dir;
  _resetServerDbForTests();
});
afterEach(async () => {
  _resetServerDbForTests();
  if (env === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = env;
  await fs.rm(dir, { recursive: true, force: true });
});

const codeOf = (err: unknown) => (err as { code?: string }).code;

test('what runs finishes; what waits, and what comes after, is refused', async () => {
  const order: string[] = [];
  const running = withDb(async () => {
    order.push('start');
    await Bun.sleep(300);
    order.push('end');
    return 'ran';
  });
  const waiting = withDb(async () => {
    order.push('waiting');
    return 'waited';
  });
  await Bun.sleep(50);
  beginStopping();
  const after = withDb(async () => 'after');

  expect(await running).toBe('ran');
  expect(await waiting.then(() => 'ran', codeOf)).toBe('error.shuttingDown');
  expect(await after.then(() => 'ran', codeOf)).toBe('error.shuttingDown');
  expect(order).toEqual(['start', 'end']);
});

test('the program closes the ledger itself, so a stop signal lets the write finish', async () => {
  let inJob!: () => void;
  const started = new Promise<void>((resolve) => (inJob = resolve));
  const running = withWrite(async () => {
    inJob();
    await Bun.sleep(300);
  });
  await started;
  ownShutdown();
  // What launchd sends, without the signal: the module's own checkpoint must stand aside.
  process.emit('SIGTERM');
  expect(await running.then(() => 'done', (err) => String(err))).toBe('done');
});

test('closing the ledger waits for the write in progress', async () => {
  let inJob!: () => void;
  const startedJob = new Promise<void>((resolve) => (inJob = resolve));
  const running = withWrite(async () => {
    inJob();
    await Bun.sleep(300);
  });
  await startedJob;
  const started = Date.now();
  beginStopping();
  await closeLedger();
  expect(Date.now() - started).toBeGreaterThanOrEqual(250);
  await running;
  // Closed: nothing is held any more.
  expect(await withDb(async () => 'no').then(() => 'opened', codeOf)).toBe('error.shuttingDown');
});
