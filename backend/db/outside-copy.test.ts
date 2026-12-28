// The daily copy to iCloud Drive that a job outside finch makes: it reports, and
// GET /api/backups tells.

import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GET } from '@/backend/api/backups/route';
import { POST } from '@/backend/api/outside-copy/route';
import { _resetServerDbForTests } from './core/server';

const env = process.env.FINCH_DB_DIR;
let dir: string;
let note: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-outside-copy-'));
  note = path.join(dir, 'finch.sqlite3.outside-copy.json');
  process.env.FINCH_DB_DIR = dir;
  _resetServerDbForTests();
});
afterEach(async () => {
  setSystemTime();
  _resetServerDbForTests();
  if (env === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = env;
  await fs.rm(dir, { recursive: true, force: true });
});

const send = (body: string) => POST(new Request('http://localhost/api/outside-copy', { method: 'POST', body }));
const report = async (ok: boolean, at: string) => {
  setSystemTime(new Date(at));
  const res = await send(JSON.stringify({ ok }));
  expect(res.status).toBe(200);
  return res.json();
};
const told = async () => {
  const res = await GET();
  expect(res.status).toBe(200);
  return (await res.json() as { outsideCopy: unknown }).outsideCopy;
};
const [MON, TUE, WED] = ['2026-12-21T06:20:00.000Z', '2026-12-22T06:20:00.000Z', '2026-12-23T06:20:00.000Z'];

test('never reported: there is none to tell of, and asking writes nothing', async () => {
  expect(await told()).toBeNull();
  expect(await fs.readdir(dir)).toEqual([]);
});

test('good, failed, and good again: the last good one stays, and a failure goes with the next good one', async () => {
  expect(await report(true, MON)).toEqual({ lastGoodAt: MON, failedAt: null });
  expect(await told()).toEqual({ lastGoodAt: MON, failedAt: null });
  expect(await report(false, TUE)).toEqual({ lastGoodAt: MON, failedAt: TUE });
  expect(await told()).toEqual({ lastGoodAt: MON, failedAt: TUE });
  await report(true, WED);
  expect(await told()).toEqual({ lastGoodAt: WED, failedAt: null });
  // Beside the ledger, which isn't opened for it.
  expect(await fs.readdir(dir)).toEqual([path.basename(note)]);
});

test('the first one ever failed', async () => {
  await report(false, MON);
  expect(await told()).toEqual({ lastGoodAt: null, failedAt: MON });
});

test('a report that doesn’t say whether it worked is refused, and noted nowhere', async () => {
  for (const body of ['', '{', '{}', 'null', '[]', '{"ok":"true"}', '{"ok":1}', '{"ok":null}']) expect([body, (await send(body)).status]).toEqual([body, 400]);
  expect(await told()).toBeNull();
});

test('a damaged note counts as none, and the next report puts it right', async () => {
  for (const text of ['', '{', 'null', '[1]', '"x"', '{"lastGoodAt":"soon","failedAt":7}']) {
    await fs.writeFile(note, text);
    expect([text, await told()]).toEqual([text, null]);
  }
  await fs.writeFile(note, `{"lastGoodAt":"${MON}","failedAt":"soon"}`);
  expect(await told()).toEqual({ lastGoodAt: MON, failedAt: null });
  await report(true, TUE);
  expect(await told()).toEqual({ lastGoodAt: TUE, failedAt: null });
});

test('a note that can’t be written: the job is told, and the backups are still listed', async () => {
  await fs.mkdir(note); // a folder where the file should be
  expect((await send('{"ok":true}')).status).toBe(500);
  expect(await told()).toBeNull();
});
