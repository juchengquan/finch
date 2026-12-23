import { afterEach, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDb } from './core/driver';
import { _resetServerDbForTests, _setProbeBusyTimeoutForTests, beginStopping, exportDbBytes, getServerDb } from './core/server';

let dir: string;
let originalDir: string | undefined;
let originalInterval: string | undefined;

beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  originalInterval = process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-route-errors-'));
  process.env.FINCH_DB_DIR = dir;
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  await _resetServerDbForTests();
});

afterEach(async () => {
  await _resetServerDbForTests();
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  if (originalInterval === undefined) delete process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  else process.env.FINCH_BACKUP_MIN_INTERVAL_MS = originalInterval;
  await fs.rm(dir, { recursive: true, force: true });
});

function importRequest(bytes: Uint8Array, name = 'backup.finch'): Request {
  const form = new FormData();
  form.append('file', new File([Buffer.from(bytes)], name));
  return new Request('http://localhost/api/import', { method: 'POST', body: form });
}

test('import route: a known refusal keeps its message, a server fault is a generic 500', async () => {
  await getServerDb();
  const { bytes } = await exportDbBytes();
  const { POST } = await import('@/backend/api/import/route');

  // A malformed pack is a known refusal (PackError): 400 with its reason.
  const badZip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('not a zip')]);
  const refused = await POST(importRequest(badZip));
  expect(refused.status).toBe(400);
  const refusedBody = (await refused.json()) as { error: { message: string } };
  expect(refusedBody.error.message).toBeTruthy();
  expect(refusedBody.error.message).not.toBe('Import failed');

  // An unexpected fault (here: the data dir cannot be created) must not leak
  // its raw error text or absolute path, and must answer 500 not 400.
  process.env.FINCH_DB_DIR = '/dev/null/finch-nope';
  await _resetServerDbForTests();
  const fault = await POST(importRequest(bytes, 'ledger.sqlite3'));
  expect(fault.status).toBe(500);
  const faultText = await fault.text();
  expect(JSON.parse(faultText)).toEqual({ error: { message: 'Import failed' } });
  expect(faultText).not.toContain('/dev/null');
});

test('restore-backup route: unknown backup verbatim, read fault as a generic 500', async () => {
  const { POST } = await import('@/backend/api/restore-backup/route');
  const post = (name: string) =>
    POST(new Request('http://localhost/api/restore-backup', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }));

  const missing = await post('finch-missing.finch.bak');
  expect(missing.status).toBe(400);
  expect(await missing.json()).toMatchObject({ error: { code: 'error.backup.notFound', message: 'Backup not found' } });

  // A directory that looks like a backup makes fs.readFile throw EISDIR — an
  // unexpected fault, not a refusal the user should see raw.
  await fs.mkdir(path.join(dir, 'finch-dir.finch.bak'));
  const fault = await post('finch-dir.finch.bak');
  expect(fault.status).toBe(500);
  const text = await fault.text();
  expect(JSON.parse(text)).toEqual({ error: { message: 'Restore failed' } });
  expect(text).not.toMatch(/EISDIR|finch-route-errors/);
});

test('upgrade-anyway route: refusal verbatim, server fault as a generic 500', async () => {
  await getServerDb();
  const { POST } = await import('@/backend/api/upgrade-anyway/route');

  const refused = await POST();
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({
    error: expect.objectContaining({ code: 'error.upgradeAnyway.notHeld' }),
  });

  process.env.FINCH_DB_DIR = '/dev/null/finch-nope';
  await _resetServerDbForTests();
  const fault = await POST();
  expect(fault.status).toBe(500);
  const text = await fault.text();
  expect(JSON.parse(text)).toEqual({ error: { message: 'Upgrade failed' } });
  expect(text).not.toContain('/dev/null');
});

test('import and restore-backup routes refuse malformed request bodies with 400', async () => {
  const { POST: importPost } = await import('@/backend/api/import/route');
  const badMultipart = await importPost(new Request('http://localhost/api/import', {
    method: 'POST',
    headers: { 'Content-Type': 'multipart/form-data; boundary=missing' },
    body: 'not multipart',
  }));
  expect(badMultipart.status).toBe(400);
  const badImport = (await badMultipart.json()) as { error: { message: string } };
  expect(badImport.error.message).toBe('Invalid multipart form data');

  const { POST: restorePost } = await import('@/backend/api/restore-backup/route');
  const badJson = await restorePost(new Request('http://localhost/api/restore-backup', {
    method: 'POST',
    body: '{not json',
  }));
  expect(badJson.status).toBe(400);
  const badRestore = (await badJson.json()) as { error: { message: string } };
  expect(badRestore.error.message).toBe('Invalid JSON body');
});

test('a read refused by a stop is error.shuttingDown, 503', async () => {
  await getServerDb();
  const { GET } = await import('@/backend/api/state/route');
  beginStopping();
  const res = await GET();
  expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([503, 'error.shuttingDown']);
});

test('ledger-notice route: a stop is answered error.shuttingDown, not a plain 500', async () => {
  await getServerDb();
  const { POST } = await import('@/backend/api/ledger-notice/route');
  beginStopping();
  const res = await POST();
  expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([503, 'error.shuttingDown']);
});

test('ledger-notice route: it opens no ledger, so a busy or refused one changes nothing', async () => {
  const { POST } = await import('@/backend/api/ledger-notice/route');
  const ledger = path.join(dir, 'finch.sqlite3');
  await getServerDb();
  await _resetServerDbForTests();
  // Busy: another program holds it.
  const holder = await openDb(ledger);
  holder.exec('PRAGMA locking_mode = EXCLUSIVE');
  holder.exec('BEGIN IMMEDIATE');
  holder.exec("UPDATE db_metadata SET app_version = 'held'");
  holder.exec('COMMIT');
  try {
    expect([(await POST()).status, await (await POST()).json()]).toEqual([200, { notice: null }]);
  } finally {
    holder.close();
  }
  await _resetServerDbForTests();
  // Refused: this build can't read it.
  const db = await openDb(ledger);
  db.prepare("UPDATE db_metadata SET min_reader_version = '9999-01-01T00:00:00Z'").run();
  db.close();
  expect([(await POST()).status, await (await POST()).json()]).toEqual([200, { notice: null }]);
});
