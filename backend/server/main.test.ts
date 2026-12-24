// The backend program itself: what it serves, what it refuses, and how it stops. Run as
// production runs it, on Node, over the built bundle.

import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '@/backend/db/core/driver';
import { buildProgram, get, nodeCommand, raw, REPO, startProgram, type Run } from './program.fixtures';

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

  test('a double slash is still the API, over a socket as a browser sends it', async () => {
    const dir = await temp();
    const run = await start(dir);
    const answer = await raw(run.port, 'GET', '//api/state');
    expect([answer.status, answer.headers.location]).toEqual([308, '/api/state']);
    // A redirect: no content type, no body but the path.
    const trailing = await raw(run.port, 'GET', '/api/state/');
    expect([trailing.status, trailing.headers.location, trailing.body.toString()]).toEqual([308, '/api/state', '/api/state']);
    expect(trailing.headers['content-type']).toBeUndefined();
  }, 60_000);

  /** A connection of its own: what is written goes as it is, and `all` is what came back once it closed. */
  const connection = async (port: number) => {
    const socket = net.connect(port, '127.0.0.1');
    let said = '';
    socket.on('data', (d) => { said += d.toString('latin1'); });
    socket.on('error', () => {});
    const all = new Promise<string>((done) => socket.on('close', () => done(said)));
    await new Promise<void>((done) => socket.on('connect', done));
    return { write: (text: string) => new Promise<void>((done) => { socket.write(text, () => done()); }), end: () => socket.destroy(), all };
  };

  // The screens take an answer without the version for somebody else's (frontend/lib/api-client.ts).
  test('what Node refuses by itself names the version of the API too', async () => {
    const run = await start(await temp());
    for (const [status, sent] of [
      ['400 Bad Request', 'nonsense\r\n\r\n'],
      ['431 Request Header Fields Too Large', `GET /api/state HTTP/1.1\r\nhost: 127.0.0.1\r\nx-long: ${'x'.repeat(20_000)}\r\n\r\n`],
    ]) {
      const one = await connection(run.port);
      await one.write(sent);
      const answer = await one.all;
      expect(answer).toStartWith(`HTTP/1.1 ${status}\r\n`);
      expect(answer).toContain('\r\nx-finch-api: 1\r\n');
      expect(JSON.parse(answer.slice(answer.indexOf('\r\n\r\n') + 4))).toEqual({ error: { message: status.slice(4) } });
    }
    expect((await get(run.port, '/api/health')).status).toBe(200);
  }, 60_000);

  test('a request that comes while it stops is refused with a reason, and the version', async () => {
    const run = await start(await temp());
    // One in progress keeps it from ending; the other has only begun, so it isn't closed as idle.
    const busy = await connection(run.port);
    await busy.write('POST /api/mutate HTTP/1.1\r\nhost: 127.0.0.1\r\nx-finch-request: 1\r\ncontent-length: 10\r\n\r\n{');
    const late = await connection(run.port);
    await late.write('GET /api/state HTTP/1.1\r\nhost: 127.0.0.1\r\nconnection: close\r\n');
    await Bun.sleep(100);
    const stopped = run.stop();
    for (const end = Date.now() + 5000; !run.log().includes('stopping') && Date.now() < end;) await Bun.sleep(5);
    await late.write('\r\n');
    const answer = await late.all;
    expect(answer).toStartWith('HTTP/1.1 503 ');
    expect(answer).toContain('\r\nx-finch-api: 1\r\n');
    expect(answer).toContain('error.shuttingDown');
    busy.end();
    expect(await stopped).toBe(0);
  }, 60_000);

  test('refuses a port another program has, making no ledger', async () => {
    const dir = await temp();
    const run = await start(dir);
    const other = path.join(dir, 'other');
    await fs.mkdir(other);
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

  test('a refused ledger, imported over, is held again', async () => {
    const good = await temp();
    const maker = await start(good);
    const bytes = new Uint8Array(await (await fetch(`http://127.0.0.1:${maker.port}/api/export`)).arrayBuffer());
    expect(await maker.stop()).toBe(0);
    const dir = await temp();
    const first = await start(dir);
    expect(await first.stop()).toBe(0);
    const db = await openDb(path.join(dir, 'finch.sqlite3'));
    try {
      db.prepare("UPDATE db_metadata SET min_reader_version = '9999-01-01T00:00:00Z'").run();
    } finally {
      db.close();
    }
    const run = await start(dir);
    expect(JSON.parse((await get(run.port, '/api/health')).text).ledger.state).toBe('refused');
    const B = 'XfinchX';
    const body = Buffer.concat([
      Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="confirmOverwrite"\r\n\r\ntrue\r\n--${B}\r\nContent-Disposition: form-data; name="file"; filename="x.sqlite3"\r\n\r\n`),
      Buffer.from(bytes),
      Buffer.from(`\r\n--${B}--\r\n`),
    ]);
    expect((await get(run.port, '/api/import', { method: 'POST', headers: { 'x-finch-request': '1', 'content-type': `multipart/form-data; boundary=${B}` }, body })).status).toBe(200);
    expect((await get(run.port, '/api/state')).status).toBe(200);
    const after = await openDb(path.join(dir, 'finch.sqlite3'), { readonly: false, busyTimeoutMs: 300 });
    try {
      expect(() => after.prepare('SELECT count(*) FROM entries').all()).toThrow(/locked|busy/i);
    } finally {
      after.close();
    }
  }, 60_000);

  test('refuses a ledger folder that is not there, or is a file', async () => {
    const dir = await temp();
    const missing = path.join(dir, 'no-such-folder');
    const aFile = path.join(dir, 'a-file');
    await fs.writeFile(aFile, 'not a folder');
    for (const folder of [missing, aFile]) {
      const res = Bun.spawnSync([nodeCommand(), file], { cwd: dir, env: { PATH: process.env.PATH ?? '', FINCH_DB_DIR: folder }, stdout: 'pipe', stderr: 'pipe' });
      expect([folder, res.exitCode, res.stderr.toString()]).toEqual([folder, 1, `backend: there is no ledger folder at ${folder}\n`]);
    }
    expect(await fs.readdir(dir)).toEqual(['a-file']);
  }, 60_000);

  test('without FINCH_PORT it takes 3001, beside the web app on 3000', async () => {
    // Held here, or by whoever has it: either way the program says which port it wanted.
    const dir = await temp();
    const holder = net.createServer();
    await new Promise<void>((done) => holder.once('error', () => done()).listen(3001, '127.0.0.1', done));
    try {
      const env = { PATH: process.env.PATH ?? '', FINCH_DB_DIR: dir, FINCH_FETCH_RATES: '0' };
      const { exitCode, stderr } = Bun.spawnSync([nodeCommand(), file], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe', timeout: 10_000 });
      expect([exitCode, stderr.toString()]).toEqual([1, 'backend: port 3001 is in use\n']);
    } finally {
      await new Promise((done) => holder.close(done));
    }
  }, 60_000);

  test('refuses a FINCH_PORT that is not a port', async () => {
    const dir = await temp();
    for (const value of ['abc', '99999', '']) {
      const res = Bun.spawnSync([nodeCommand(), file], { cwd: dir, env: { PATH: process.env.PATH ?? '', FINCH_DB_DIR: dir, FINCH_PORT: value }, stdout: 'pipe', stderr: 'pipe' });
      expect([value, res.exitCode, res.stderr.toString()]).toEqual([value, 1, `backend: FINCH_PORT is not a port number: "${value}"\n`]);
    }
  }, 60_000);

  test('a stop while the ledger opens still stops', async () => {
    const dir = await temp();
    const run = await startProgram({ dir, file, waitFor: 'url' });
    runs.push(run);
    expect(await run.stop(10_000)).toBe(0);
  }, 60_000);

  test('the PDF report exports from another working folder', async () => {
    const dir = await temp();
    const run = await startProgram({ dir, file, cwd: REPO });
    runs.push(run);
    const report = await get(run.port, '/api/export/report', { headers: { 'x-finch-request': '1' } });
    expect([report.status, report.headers.get('content-type')]).toEqual([200, 'application/pdf']);
    expect(report.text.startsWith('%PDF')).toBe(true);
  }, 60_000);

  test('backs up by itself after a change', async () => {
    // Also what the build's fixed NODE_ENV is for: built under `bun test`, no backup
    // would ever happen (backend/package.json).
    const dir = await temp();
    const run = await start(dir, { FINCH_BACKUP_MIN_INTERVAL_MS: '0' });
    const written = await get(run.port, '/api/mutate', { method: 'POST', headers: { 'x-finch-request': '1', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'createTag', args: { name: 'x' } }) });
    expect(written.status).toBe(200);
    let names: string[] = [];
    for (let end = Date.now() + 10_000; Date.now() < end && names.length === 0; await Bun.sleep(100)) {
      names = JSON.parse((await get(run.port, '/api/backups')).text).backups.map((b: { name: string }) => b.name);
    }
    expect(names.length).toBeGreaterThan(0);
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
