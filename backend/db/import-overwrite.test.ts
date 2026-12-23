// The overwrite warning on the web's import paths (plans/2026-12-15-contract-and-versions-design.md
// §7.4, §7.5): every import and restore judges the staged copy, after its upgrade
// and audit, against the live ledger, before anything is backed up or swapped.
// On a warning without confirmOverwrite it answers 409 and changes nothing; with
// it, the staged copy goes live on a new timeline holding the pack's.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  autoBackup,
  exportDbBytes,
  exportPackBytes,
  getServerDb,
  importDbBytes,
  importPackBytes,
  listBackups,
  restoreBackup,
  withDb,
  withWrite,
  _resetServerDbForTests,
} from './core/server';
import { applyMutation } from './mutate';
import { ImportOverwriteError } from './core/refusal';
import { eraFile } from './core/contract-eras';
import { SENTINEL } from './core/timeline';

let dir: string;
let originalDir: string | undefined;
let originalInterval: string | undefined;
beforeEach(async () => {
  originalDir = process.env.FINCH_DB_DIR;
  originalInterval = process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-overwrite-'));
  process.env.FINCH_DB_DIR = dir;
  process.env.FINCH_BACKUP_MIN_INTERVAL_MS = '0';
  _resetServerDbForTests();
});
afterEach(async () => {
  _resetServerDbForTests();
  await new Promise((r) => setTimeout(r, 10));
  if (originalDir === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = originalDir;
  if (originalInterval === undefined) delete process.env.FINCH_BACKUP_MIN_INTERVAL_MS;
  else process.env.FINCH_BACKUP_MIN_INTERVAL_MS = originalInterval;
  await fs.rm(dir, { recursive: true, force: true });
});

const live = () => path.join(dir, 'finch.sqlite3');
type Meta = { instance_id: string; change_count: number; lineage: string; history_unknown: number };
const meta = () =>
  withDb(async ({ exec }) => (await exec('SELECT instance_id, change_count, lineage, history_unknown FROM db_metadata'))[0] as Meta);
const tags = () => withDb(async ({ exec }) => Number((await exec('SELECT COUNT(*) AS n FROM tags'))[0].n));

/** n user changes, each through the real write path. */
async function edit(n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    await withWrite(async (exec) => {
      await applyMutation(exec, 'createTag', { name: `edit-${Math.random()}` });
    });
  }
}

async function refusedWith(p: Promise<unknown>): Promise<ImportOverwriteError> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ImportOverwriteError);
  return err as ImportOverwriteError;
}

async function stagingFolders(): Promise<string[]> {
  return (await fs.readdir(os.tmpdir())).filter((n) => n.startsWith('finch-import-')).sort();
}

describe('a pack that lacks changes the ledger has', () => {
  test('is answered 409 with the count, and nothing is backed up, swapped or left staged (Example C)', async () => {
    await getServerDb();
    await edit(1);
    const { bytes } = await exportPackBytes();
    await edit(3);
    const before = await meta();
    const tagCount = await tags();
    const backups = (await listBackups()).length;
    const staging = await stagingFolders();
    const err = await refusedWith(importPackBytes(bytes));
    expect(err.status).toBe(409);
    expect(err.code).toBe('error.importOverwrite.changes');
    expect(err.params).toEqual({ count: 3 });
    expect(err.message).toContain("You'll lose 3 changes made since this backup.");
    expect(err.message).toContain('Nothing in it has been changed.');
    expect(await meta()).toEqual(before);
    expect(await tags()).toBe(tagCount);
    expect((await listBackups()).length).toBe(backups);
    expect(await stagingFolders()).toEqual(staging);
  });

  test('goes live when confirmed, on a new timeline that holds the pack\'s', async () => {
    await getServerDb();
    await edit(2);
    const { bytes } = await exportPackBytes();
    const exported = await meta();
    await edit(1);
    const result = await importPackBytes(bytes, { confirmOverwrite: true });
    expect(result.ok).toBe(true);
    const now = await meta();
    expect(now.instance_id).not.toBe(exported.instance_id);
    expect(now.instance_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number(now.change_count)).toBe(0);
    expect(JSON.parse(now.lineage)).toEqual({ [exported.instance_id]: 2 });
    expect(Number(now.history_unknown)).toBe(0);
    // The import is OK from here on: the ledger holds nothing the pack lacks.
    await importPackBytes(bytes);
  });

  test('a bare database file is judged the same way', async () => {
    await getServerDb();
    const { bytes } = await exportDbBytes();
    await edit(2);
    const err = await refusedWith(importDbBytes(bytes));
    expect(err.params).toEqual({ count: 2 });
    await importDbBytes(bytes, { confirmOverwrite: true });
  });

  test('a backup restore is judged the same way, a legacy .sqlite3.bak included (it has no lineage)', async () => {
    await getServerDb();
    await edit(1);
    const { path: packPath } = await autoBackup({ force: true });
    await edit(2);
    const name = path.basename(packPath);
    expect((await refusedWith(restoreBackup(name))).params).toEqual({ count: 2 });
    // A legacy bare backup, from before the timeline step.
    const legacy = 'finch-2026-01-01T00-00-00-000Z.sqlite3.bak';
    await fs.copyFile(eraFile('web-2026-10-19'), path.join(dir, legacy));
    expect((await listBackups()).some((b) => b.name === legacy)).toBe(true);
    expect((await refusedWith(restoreBackup(legacy))).params).toEqual({ count: 3 });
    await restoreBackup(legacy, { confirmOverwrite: true });
  });

  test('a ledger file from before the timeline step holds nothing it can vouch for (Example K)', async () => {
    await getServerDb();
    await edit(2);
    const err = await refusedWith(importDbBytes(new Uint8Array(await fs.readFile(eraFile('web-2026-10-19')))));
    expect(err.params).toEqual({ count: 2 });
  });
});

describe('the routes', () => {
  test('/api/import answers 409 with the code and count, and imports once confirmOverwrite=true is sent', async () => {
    await getServerDb();
    const { bytes } = await exportPackBytes();
    await edit(2);
    const { POST } = await import('@/backend/api/import/route');
    const send = (confirm: boolean) => {
      const form = new FormData();
      form.append('file', new File([Buffer.from(bytes)], 'backup.finch'));
      if (confirm) form.append('confirmOverwrite', 'true');
      return POST(new Request('http://localhost/api/import', { method: 'POST', body: form }));
    };
    const refused = await send(false);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: unknown }).error).toMatchObject({ code: 'error.importOverwrite.changes', params: { count: 2 } });
    expect((await send(true)).status).toBe(200);
  });

  test('/api/restore-backup answers 409, and restores once confirmOverwrite: true is sent', async () => {
    await getServerDb();
    const { path: p } = await autoBackup({ force: true });
    await edit(1);
    const { POST } = await import('@/backend/api/restore-backup/route');
    const send = (body: Record<string, unknown>) =>
      POST(new Request('http://localhost/api/restore-backup', { method: 'POST', body: JSON.stringify(body) }));
    const refused = await send({ name: path.basename(p) });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: unknown }).error).toMatchObject({ code: 'error.importOverwrite.changes', params: { count: 1 } });
    expect((await send({ name: path.basename(p), confirmOverwrite: 'yes' })).status).toBe(409);
    expect((await send({ name: path.basename(p), confirmOverwrite: true })).status).toBe(200);
  });
});

describe('no warning', () => {
  test('a ledger with no changes takes any import (Examples A, F)', async () => {
    await getServerDb();
    await importDbBytes(new Uint8Array(await fs.readFile(eraFile('web-2026-10-19'))));
  });

  test('a ledger finch refused is replaced without one: a copy of it is kept (rule 1)', async () => {
    await getServerDb();
    await edit(2);
    const { bytes } = await exportDbBytes();
    await edit(1);
    _resetServerDbForTests();
    await new Promise((r) => setTimeout(r, 10));
    const db = new Database(live());
    db.exec(`UPDATE db_metadata SET contract_version = '2999-01-01T00:00:00Z', min_reader_version = '2999-01-01T00:00:00Z', schema_version = '2999-01-01T00:00:00Z'`);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    const result = await importDbBytes(bytes);
    expect(result.backupPath).toContain('.kept.');
  });
});

describe('the ledger\'s own history', () => {
  test('a ledger that existed before the timeline step warns at its first import, without a count, then not again', async () => {
    await fs.copyFile(eraFile('web-2026-10-19'), live());
    await getServerDb();
    expect(Number((await meta()).history_unknown)).toBe(1);
    const { bytes } = await exportDbBytes();
    const err = await refusedWith(importDbBytes(bytes));
    expect(err.code).toBe('error.importOverwrite.unknown');
    expect(err.params).toEqual({});
    expect(err.message).toContain("This ledger may have changes this backup doesn't have");
    await importDbBytes(bytes, { confirmOverwrite: true });
    expect(Number((await meta()).history_unknown)).toBe(0);
    await importDbBytes(bytes);
  });

  test('after an older build\'s visit, only a pack made since holds its edits (Example J1)', async () => {
    await getServerDb();
    await edit(5);
    const { bytes: preVisit } = await exportDbBytes();
    const before = await meta();
    _resetServerDbForTests();
    await new Promise((r) => setTimeout(r, 10));
    const db = new Database(live());
    db.exec(`UPDATE db_metadata SET schema_version = '2026-10-19T00:00:00Z'`);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    await getServerDb();
    const after = await meta();
    expect(JSON.parse(after.lineage)).toEqual({ [before.instance_id]: SENTINEL });
    expect(after.instance_id).not.toBe(before.instance_id);
    const err = await refusedWith(importDbBytes(preVisit));
    expect(err.code).toBe('error.importOverwrite.unknown');
    const { bytes: postVisit } = await exportDbBytes();
    await importDbBytes(postVisit);
  });
});
