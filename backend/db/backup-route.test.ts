// /api/backups/[name]: a name someone sent is only ever looked up among the backups.

import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DELETE, GET } from '@/backend/api/backups/[name]/route';
import { _resetServerDbForTests, listBackups, readState } from './core/server';

const env = { dir: process.env.FINCH_DB_DIR, file: process.env.FINCH_DB_FILE };
const BACKUP = 'finch-2026-01-01T00-00-00Z.finch.bak';
const KEPT = 'finch-2026-01-02T00-00-00Z.kept.finch.bak';
let root: string;
let dir: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-backup-route-'));
  dir = path.join(root, 'data');
  await fs.mkdir(path.join(dir, 'attachments'), { recursive: true });
  process.env.FINCH_DB_DIR = dir;
  _resetServerDbForTests();
  await fs.writeFile(path.join(dir, BACKUP), 'a backup');
  await fs.writeFile(path.join(dir, KEPT), 'a kept copy');
  // Named like a backup, but not in the folder of the backups.
  await fs.writeFile(path.join(root, BACKUP), 'outside');
  await fs.writeFile(path.join(dir, 'attachments', BACKUP), 'inside a folder');
  await fs.writeFile(path.join(dir, 'notes.txt'), 'private');
});
afterEach(async () => {
  _resetServerDbForTests();
  for (const [key, value] of [['FINCH_DB_DIR', env.dir], ['FINCH_DB_FILE', env.file]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await fs.rm(root, { recursive: true, force: true });
});

const req = new Request('http://localhost/api/backups/x');
const at = (name: string) => ({ params: Promise.resolve({ name }) });
/** Every file under the test's folder, with what is in it. */
async function files(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await fs.readdir(root, { recursive: true, withFileTypes: true })) {
    if (e.isFile()) out[path.relative(root, path.join(e.parentPath, e.name))] = await fs.readFile(path.join(e.parentPath, e.name), 'latin1');
  }
  return out;
}
/** Neither read nor deleted. */
async function refused(name: string) {
  const before = await files();
  for (const handler of [GET, DELETE]) {
    const res = await handler(req, at(name));
    expect([name, res.status, (await res.json() as { error: { code: string } }).error.code]).toEqual([name, 404, 'error.backup.notFound']);
  }
  expect(await files()).toEqual(before);
}

test('a backup is downloaded as a plain .finch file, and deleted; a kept copy too', async () => {
  const res = await GET(req, at(BACKUP));
  expect([res.status, await res.text(), res.headers.get('content-length')]).toEqual([200, 'a backup', '8']);
  expect(res.headers.get('content-disposition')).toContain('attachment; filename="finch-2026-01-01T00-00-00Z.finch"');
  expect(res.headers.get('cache-control')).toBe('private, no-store');
  for (const name of [BACKUP, KEPT]) expect((await DELETE(req, at(name))).status).toBe(200);
  expect(await listBackups()).toEqual([]);
  await refused(BACKUP);
  expect(Object.values(await files()).sort()).toEqual(['inside a folder', 'outside', 'private']);
});

test('nothing else can be named, however it is written', async () => {
  await readState();
  for (const name of [
    'notes.txt', 'finch.sqlite3', 'finch.sqlite3-wal', 'finch-2027-01-01T00-00-00Z.finch.bak', '', '.', '..', 'attachments',
    `../${BACKUP}`, `..%2F${BACKUP}`, `%2e%2e%2f${BACKUP}`, `..\\${BACKUP}`, `./${BACKUP}`, `/${BACKUP}`, `attachments/${BACKUP}`, `attachments%2F${BACKUP}`,
    path.join(dir, BACKUP), `${BACKUP}\0`, `${BACKUP}/`, ` ${BACKUP}`, BACKUP.toUpperCase(), encodeURIComponent(`../${BACKUP}`),
  ]) await refused(name);
});

test('the live ledger is never one, though it is named like a backup, or linked to', async () => {
  _resetServerDbForTests();
  const live = 'finch-live.finch.bak';
  process.env.FINCH_DB_FILE = live;
  expect((await readState()).accounts.length).toBeGreaterThan(0);
  await refused(live);
  await fs.symlink(path.join(dir, live), path.join(dir, 'finch-symlink.finch.bak'));
  await fs.link(path.join(dir, live), path.join(dir, 'finch-hardlink.finch.bak'));
  expect((await listBackups()).map((b) => b.name).sort()).toEqual([BACKUP, KEPT]);
  await refused('finch-symlink.finch.bak');
  await refused('finch-hardlink.finch.bak');
});

test('both work while finch won’t open the ledger', async () => {
  await fs.writeFile(path.join(dir, 'finch.sqlite3'), 'not a database');
  expect(await (await GET(req, at(BACKUP))).text()).toBe('a backup');
  expect((await DELETE(req, at(BACKUP))).status).toBe(200);
});
