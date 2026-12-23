// The backend program itself: what it serves, what it refuses, and how it stops. Run as
// production runs it, on Node, over the built bundle.

import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/backend/db/core/driver';
import { buildProgram, get, nodeCommand, startProgram, type Run } from './program.fixtures';

let file: string;
beforeAll(() => {
  // Built once for the whole file (backend/dist, which git ignores).
  file = buildProgram();
});

const runs: Run[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const run of runs.splice(0)) await run.stop();
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

const temp = async (): Promise<string> => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-program-'));
  dirs.push(dir);
  return dir;
};
const start = async (dir: string, env: Record<string, string> = {}): Promise<Run> => {
  const run = await startProgram({ dir, env, file });
  runs.push(run);
  return run;
};

describe('the backend program', () => {
  test('serves the ledger, and a stop gives it back', async () => {
    const dir = await temp();
    const run = await start(dir);
    const health = await get(run.port, '/api/health');
    expect(health.status).toBe(200);
    expect(JSON.parse(health.text)).toEqual({ app: 'finch', version: '0.1.0', apiVersion: 1, ledger: { state: 'open' } });
    expect((await get(run.port, '/api/state')).status).toBe(200);

    expect(await run.stop()).toBe(0);
    // Closed: the next program takes it at once.
    const again = await start(dir);
    expect((await get(again.port, '/api/health')).status).toBe(200);
    expect(await again.stop()).toBe(0);
  }, 60_000);

  test('holds the ledger alone', async () => {
    const dir = await temp();
    const first = await start(dir);
    expect(await first.stop()).toBe(0);
    // Started again on a ledger that is all set up, so nothing is written at the open:
    // the lock is taken for what comes.
    const run = await start(dir);
    const ledger = path.join(dir, 'finch.sqlite3');
    // Another connection, as the sqlite3 command would be: it opens, and can read nothing.
    const db = await openDb(ledger, { readonly: true, busyTimeoutMs: 300 });
    try {
      expect(() => db.prepare('SELECT count(*) FROM entries').all()).toThrow(/locked|busy/i);
    } finally {
      db.close();
    }
    // And a second program refuses to start on it.
    const second = await startProgram({ dir, file });
    runs.push(second);
    expect(await Promise.race([second.proc.exited, Bun.sleep(10_000).then(() => 'late')])).toBe(1);
    expect(second.log()).toContain('another program has this ledger open');
    expect((await get(run.port, '/api/state')).status).toBe(200);
  }, 60_000);

  test('refuses a port another program has, making no ledger', async () => {
    const dir = await temp();
    const run = await start(dir);
    const other = path.join(dir, 'other');
    const second = await startProgram({ dir: other, port: run.port, file });
    runs.push(second);
    expect(await Promise.race([second.proc.exited, Bun.sleep(10_000).then(() => 'late')])).toBe(1);
    expect(second.log()).toContain(`port ${run.port} is in use`);
    expect(await fs.readdir(other).catch(() => [])).toEqual([]);
  }, 60_000);

  test('makes no ledger without FINCH_DB_DIR', async () => {
    const dir = await temp();
    const res = Bun.spawnSync([nodeCommand(), file], { cwd: dir, env: { PATH: process.env.PATH ?? '' }, stdout: 'pipe', stderr: 'pipe' });
    expect([res.exitCode, res.stderr.toString()]).toEqual([1, 'backend: FINCH_DB_DIR is not set: give the folder of the ledger\n']);
    expect(await fs.readdir(dir)).toEqual([]);
  }, 60_000);

  // Needs a Node client: bun's http client waits to send a body it was given a length for.
  test.skipIf(!Bun.which('node'))('refuses a body over the limit before reading it', async () => {
    const dir = await temp();
    const run = await start(dir, { FINCH_IMPORT_MAX_MB: '1', FINCH_ATTACHMENT_MAX_BYTES: String(1024 * 1024) });
    // Only the headers are sent: an answer proves that the body was never read.
    const client = `
      const http = require('http');
      const req = http.request({ host: '127.0.0.1', port: ${run.port}, method: 'POST', path: '/api/attachments',
        headers: { 'x-finch-request': '1', 'content-type': 'multipart/form-data; boundary=x', 'content-length': 8 * 1024 * 1024 } },
        (res) => { let t = ''; res.on('data', (d) => (t += d)); res.on('end', () => { console.log(res.statusCode, t); req.destroy(); process.exit(0); }); });
      req.on('error', (e) => { console.log('error', e.message); process.exit(1); });
      req.flushHeaders();
      setTimeout(() => { console.log('no answer'); process.exit(2); }, 10000);`;
    const out = Bun.spawnSync([Bun.which('node')!, '-e', client], { stdout: 'pipe', stderr: 'pipe' });
    expect([out.exitCode, out.stdout.toString().trim()]).toEqual([0, '413 {"error":{"message":"The request is larger than 6 MB"}}']);
  }, 60_000);

  test('holds it again after an import', async () => {
    const dir = await temp();
    const run = await start(dir);
    // Its own export, imported back: a swap closes the ledger and reopens it.
    const exported = await fetch(`http://127.0.0.1:${run.port}/api/export`);
    const bytes = new Uint8Array(await exported.arrayBuffer());
    const B = 'XfinchX';
    const body = Buffer.concat([
      Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="confirmOverwrite"\r\n\r\ntrue\r\n--${B}\r\nContent-Disposition: form-data; name="file"; filename="x.sqlite3"\r\n\r\n`),
      Buffer.from(bytes),
      Buffer.from(`\r\n--${B}--\r\n`),
    ]);
    const imported = await get(run.port, '/api/import', { method: 'POST', headers: { 'x-finch-request': '1', 'content-type': `multipart/form-data; boundary=${B}` }, body });
    expect(imported.status).toBe(200);
    // Read-write, so the only thing that can refuse it is the lock.
    const db = await openDb(path.join(dir, 'finch.sqlite3'), { readonly: false, busyTimeoutMs: 300 });
    try {
      expect(() => db.prepare('SELECT count(*) FROM entries').all()).toThrow(/locked|busy/i);
    } finally {
      db.close();
    }
  }, 60_000);

  test('stays up for a ledger it refuses, and health says why', async () => {
    const dir = await temp();
    const first = await start(dir);
    expect(await first.stop()).toBe(0);
    const ledger = path.join(dir, 'finch.sqlite3');
    const db = await openDb(ledger);
    try {
      db.prepare("UPDATE db_metadata SET min_reader_version = '9999-01-01T00:00:00Z'").run();
    } finally {
      db.close();
    }
    const run = await start(dir);
    const health = JSON.parse((await get(run.port, '/api/health')).text);
    expect(health.ledger).toMatchObject({ state: 'refused', code: expect.stringMatching(/^error\.ledgerRefused\./) });
    expect((await get(run.port, '/api/state')).status).toBe(409);
    expect(await run.stop()).toBe(0);
  }, 60_000);
});
