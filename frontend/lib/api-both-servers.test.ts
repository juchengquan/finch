// One set of requests to the two servers: Next.js serving the API (frontend/app/api
// over backend/api), and the backend program itself (backend/server). Both answer the
// same ledger, a copy each, so they stay in step. What differs must be listed here.

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, type Subprocess } from 'bun';
import { buildProgram, freePort, nodeCommand, raw, REPO, type RawAnswer } from '@/backend/server/program.fixtures';

const FRONTEND = path.join(REPO, 'frontend');
/** Next must have been built: `bun run build` here first (CI does). */
const built = existsSync(path.join(FRONTEND, '.next', 'BUILD_ID'));

interface Server {
  port: number;
  proc: Subprocess;
}
let servers: { next: Server; backend: Server };
let root: string;
let programFile: string;

/** Small caps, so that an over-limit upload is 8 MB rather than 56: both servers read them. */
const CAPS = { FINCH_IMPORT_MAX_MB: '1', FINCH_ATTACHMENT_MAX_BYTES: String(1024 * 1024) };

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const ATTACHMENT = 'att-abc123-aaaaaaaaaaaa';

async function up(proc: Subprocess, port: number): Promise<void> {
  for (let end = Date.now() + 30_000; Date.now() < end; await Bun.sleep(50)) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
    } catch {
      /* not yet */
    }
  }
  throw new Error(`no answer on ${port}`);
}

beforeAll(async () => {
  if (!built) return;
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-both-servers-'));
  programFile = buildProgram();
  // One seeded ledger, made by the backend, then a copy for each server.
  const first = path.join(root, 'first');
  await fs.mkdir(first);
  const makerPort = await freePort();
  const maker = Bun.spawn([nodeCommand(), programFile], { cwd: path.join(REPO, 'backend'), env: { ...process.env, FINCH_DB_DIR: first, FINCH_PORT: String(makerPort), FINCH_FETCH_RATES: '0' }, stdout: 'ignore', stderr: 'ignore' });
  await up(maker, makerPort);
  // No automatic backups: they would happen at a different moment on each side.
  await fetch(`http://127.0.0.1:${makerPort}/api/mutate`, { method: 'POST', headers: { 'x-finch-request': '1', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'setBackupFrequency', args: { frequencyMs: -1 } }) });
  maker.kill('SIGTERM');
  await maker.exited;
  servers = { next: null as never, backend: null as never };
  for (const side of ['next', 'backend']) await fs.cp(first, path.join(root, side), { recursive: true });

  const nextPort = await freePort();
  const next = spawn([nodeCommand(), path.join(REPO, 'node_modules/next/dist/bin/next'), 'start', '-H', 'localhost', '-p', String(nextPort)], {
    cwd: FRONTEND,
    env: { ...process.env, FINCH_DB_DIR: path.join(root, 'next'), FINCH_FETCH_RATES: '0', NODE_OPTIONS: '--dns-result-order=ipv4first', ...CAPS },
    stdout: 'ignore',
    stderr: 'ignore',
  });
  servers = { ...servers, next: { port: nextPort, proc: next }, backend: { port: await freePort(), proc: null as never } };
  const backend = Bun.spawn([nodeCommand(), programFile], { cwd: path.join(REPO, 'backend'), env: { ...process.env, FINCH_DB_DIR: path.join(root, 'backend'), FINCH_PORT: String(servers.backend.port), FINCH_FETCH_RATES: '0', ...CAPS }, stdout: 'ignore', stderr: 'ignore' });
  servers.backend.proc = backend;
  await Promise.all([up(next, nextPort), up(backend, servers.backend.port)]);
}, 120_000);

afterAll(async () => {
  if (!built) return;
  for (const { proc } of Object.values(servers)) {
    proc.kill('SIGTERM');
    await proc.exited;
  }
  await fs.rm(root, { recursive: true, force: true });
});

/** What isn't the servers' doing: the ledger's path, and the moments it was done. */
function normal(text: string): string {
  return text
    .replaceAll(path.join(root, 'next'), '<ledger>')
    .replaceAll(path.join(root, 'backend'), '<ledger>')
    .replaceAll(root, '<root>')
    .replace(/\b\d{4}-\d\d-\d\dT\d\d[:-]\d\d[:-][\d.:-]+Z\b/g, '<time>')
    .replace(/\b1[6-9]\d{11}\b/g, '<time>')
    .replace(/finch-\d{4}-\d\d-\d\dT[\d-]+Z/g, 'finch-<time>');
}

interface Case {
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: Uint8Array | string;
  /** A file: its status and content type only, as bytes are not text. */
  file?: boolean;
  /** Answers differently on purpose: true compares only the status (an unknown path:
   *  Next's page, the backend's JSON); a pair names both statuses, and why they differ. */
  known?: true | { why: string; next: number; backend: number };
  /** Answers with a ledger state: both must carry its stamp, in the same form, and the same
   *  list of the saves it includes. */
  stamp?: true;
}

const json = (body: unknown, headers: Record<string, string> = {}): Pick<Case, 'headers' | 'body'> => ({ headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const WRITE = { 'x-finch-request': '1' };
const B = 'XfinchX';
const multipart = (parts: [string, string | Uint8Array, string?][]): Uint8Array =>
  Buffer.concat([...parts.flatMap(([name, value, filename]) => [Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="${name}"${filename ? `; filename="${filename}"` : ''}\r\n\r\n`), Buffer.from(value), Buffer.from('\r\n')]), Buffer.from(`--${B}--\r\n`)]);

let transaction = '';

/** Headers that aren't either server's answer: Next's own, added to everything it
 *  serves, and how each frames a body (Node's chunking, and Next's vary for RSC). */
const NOT_AN_ANSWER = new Set([
  'date', 'connection', 'keep-alive', 'transfer-encoding', 'content-length',
  'x-middleware-rewrite', 'x-powered-by', 'x-nextjs-cache', 'x-nextjs-prerender', 'x-nextjs-stale-time',
  'etag', 'vary',
]);

async function answers(side: 'next' | 'backend', c: Case): Promise<RawAnswer> {
  return raw(servers[side].port, c.method ?? (c.body ? 'POST' : 'GET'), c.path, c.headers, c.body);
}

/** What differs between the two answers, each difference by name: status, headers (those
 *  above left out), and the body of anything that isn't a file. */
function differences(next: RawAnswer, backend: RawAnswer, c: Case): string[] {
  if (c.known === true) return next.status === backend.status ? [] : [`status ${next.status} / ${backend.status}`];
  if (c.known) return next.status === c.known.next && backend.status === c.known.backend ? [] : [`status ${next.status} / ${backend.status}, expected ${c.known.next} / ${c.known.backend}`];
  const out: string[] = [];
  if (next.status !== backend.status) out.push(`status ${next.status} / ${backend.status}`);
  for (const name of new Set([...Object.keys(next.headers), ...Object.keys(backend.headers)])) {
    if (NOT_AN_ANSWER.has(name) || name === 'x-finch-state') continue;
    if (normal(next.headers[name] ?? '-') !== normal(backend.headers[name] ?? '-')) out.push(`${name}: ${next.headers[name] ?? '-'} / ${backend.headers[name] ?? '-'}`);
  }
  // The stamp names each server process, so the values differ on purpose; what must match is
  // that both answer with one, in the same form, where a state is answered, and with none
  // where none is.
  const stampNext = next.headers['x-finch-state'];
  const stampBackend = backend.headers['x-finch-state'];
  const STAMP = /^[0-9a-f]{8}:\d+$/;
  const fine = (v: string | undefined) => v !== undefined && STAMP.test(v);
  if (c.stamp) {
    if (!fine(stampNext) || !fine(stampBackend)) out.push(`stamp: ${stampNext ?? '-'} / ${stampBackend ?? '-'}`);
    // That they are equal is checked above, as for any header.
    if (!next.headers['x-finch-saves']) out.push('saves: none on either');
  } else if (stampNext !== undefined || stampBackend !== undefined || next.headers['x-finch-saves'] !== undefined) {
    out.push(`unexpected stamp: ${stampNext ?? '-'} / ${stampBackend ?? '-'}`);
  }
  if (!c.file && normal(next.body.toString()) !== normal(backend.body.toString())) out.push(`body: ${next.body.length} / ${backend.body.length} bytes`);
  return out;
}

const cases: [string, Case][] = [
  ['a read', { path: '/api/state', stamp: true }],
  ['a read that takes gzip', { path: '/api/state', headers: { 'accept-encoding': 'gzip' }, stamp: true }],
  ['a read that refuses gzip', { path: '/api/state', headers: { 'accept-encoding': 'gzip;q=0' }, stamp: true }],
  ['a read that takes anything but gzip', { path: '/api/state', headers: { 'accept-encoding': '*;q=0, br' }, stamp: true }],
  ['a receipt id that is not encoded right', {
    path: '/api/attachments/%zz',
    // Next answers its own 500 (a plain text page); the backend a 404 with the API's error shape.
    known: { why: 'Next 500s on an id it cannot decode', next: 500, backend: 404 },
  }],
  ['HEAD', { method: 'HEAD', path: '/api/state', stamp: true }],
  ['OPTIONS', { method: 'OPTIONS', path: '/api/state' }],
  ['a method the route lacks', { method: 'PATCH', path: '/api/state', headers: WRITE }],
  ['a read with a base path', { path: '/finch/api/state', stamp: true }],
  ['a trailing slash', { path: '/api/state/' }],
  ['two slashes', { path: '//api/state' }],
  ['an unknown path', { path: '/api/nope', known: true }],
  ['the API folder itself', { path: '/api', known: true }],
  ['another case', { path: '/API/state', known: true }],
  ['a write without the header', { method: 'POST', path: '/api/mutate', ...json({}) }],
  ['a write that is not JSON', { method: 'POST', path: '/api/mutate', ...json('{', WRITE) }],
  ['an unknown action', { method: 'POST', path: '/api/mutate', ...json({ action: 'nope' }, WRITE) }],
  ['a write from another API version', { method: 'POST', path: '/api/mutate', ...json({ action: 'createTag', args: { name: 'x' } }, { ...WRITE, 'x-finch-api': '0' }) }],
  ['a write', { method: 'POST', path: '/api/mutate', ...json({ action: 'createTag', args: { id: 't-fixed-1', name: 'fixed' } }, { ...WRITE, 'x-finch-save': 'pageaaaa:1' }), stamp: true }],
  ['a write that is refused, with an id', { method: 'POST', path: '/api/mutate', ...json({ action: 'createTag', args: { name: '' } }, { ...WRITE, 'x-finch-save': 'pageaaaa:2' }) }],
  ['a read after it', { path: '/api/state', stamp: true }],
  ['a read from another API version', { path: '/api/state', headers: { 'x-finch-api': '0' }, stamp: true }],
  ['another Host', { path: '/api/state', headers: { host: 'evil.example' } }],
  ['a tailnet Host', { path: '/api/state', headers: { host: 'x.ts.net' }, stamp: true }],
  ['archived accounts', { path: '/api/accounts/archived' }],
  ['rates', { path: '/api/rates' }],
  ['rates, without a body', { method: 'PUT', path: '/api/rates', headers: WRITE }],
  ['rates, switched off', { method: 'PUT', path: '/api/rates', ...json({ auto: false }, WRITE) }],
  ['rates, asked', { method: 'POST', path: '/api/rates', headers: WRITE }],
  ['an export', { path: '/api/export', file: true }],
  ['HEAD of an export', { method: 'HEAD', path: '/api/export', file: true }],
  ['export metadata', { path: '/api/export/metadata' }],
  ['transactions as CSV', { path: '/api/export/transactions' }],
  ['a report', { path: '/api/export/report', file: true }],
  ['a report with a bad date', { path: '/api/export/report?from=2025-02-30' }],
  ['a receipt with no file', { method: 'POST', path: '/api/attachments', headers: { ...WRITE, 'content-type': `multipart/form-data; boundary=${B}` }, body: multipart([['transactionId', 'x']]) }],
  ['an upload over the limit', {
    method: 'POST', path: '/api/import',
    headers: { ...WRITE, 'content-type': `multipart/form-data; boundary=${B}` },
    body: multipart([['file', Buffer.alloc(8 * 1024 * 1024, 1), 'x.finch']]),
    // Deliberate: the backend refuses it unread with a 413; Next reads it all and the route judges it.
    known: { why: 'the backend refuses an oversized upload before reading it', next: 400, backend: 413 },
  }],
  ['a receipt', { method: 'POST', path: '/api/attachments', headers: { ...WRITE, 'content-type': `multipart/form-data; boundary=${B}` }, body: multipart([['transactionId', '<tx>'], ['id', ATTACHMENT], ['file', png, 'r.png']]), stamp: true }],
  ['the receipt', { path: `/api/attachments/${ATTACHMENT}`, file: true }],
  ['a receipt that is not there', { path: '/api/attachments/none' }],
  ['backups', { path: '/api/backups' }],
  ['a backup', { method: 'POST', path: '/api/backups', headers: WRITE }],
  ['a backup that is not there', { path: '/api/backups/none' }],
  ['deleting one that is not there', { method: 'DELETE', path: '/api/backups/none', headers: WRITE }],
  ['an import that is not finch', { method: 'POST', path: '/api/import', headers: { ...WRITE, 'content-type': `multipart/form-data; boundary=${B}` }, body: multipart([['file', 'hello', 'x.finch']]) }],
  ['a restore with no name', { method: 'POST', path: '/api/restore-backup', ...json([], WRITE) }],
  ['the ledger notice', { method: 'POST', path: '/api/ledger-notice', headers: WRITE }],
  ['upgrade anyway, on a ledger that needs it not', { method: 'POST', path: '/api/upgrade-anyway', headers: WRITE }],
  ['db info', { path: '/api/db-info' }],
  ['health', { path: '/api/health' }],
  ['a method nobody uses', { method: 'PROPFIND', path: '/api/state' }],
  ['the base path twice', { path: '/finch/finch/api/state', known: true }],
  ['a Host that is no host name', { path: '/api/state', headers: { host: 'a b' }, stamp: true }],
  ['a query', { path: '/api/state/?x=1' }],
  ['CSV that takes gzip', { path: '/api/export/transactions', headers: { 'accept-encoding': 'gzip, deflate, br' } }],
];

test.skipIf(!built)('a ledger from an older finch: the same totals and audit through both', async () => {
  const era = path.join(REPO, 'contract/fixtures/eras/web-2026-10-19.sqlite3');
  const dirs = { next: path.join(root, 'era-next'), backend: path.join(root, 'era-backend') };
  for (const dir of Object.values(dirs)) {
    await fs.mkdir(dir);
    await fs.copyFile(era, path.join(dir, 'finch.sqlite3'));
  }
  const port = await freePort();
  const next = spawn([nodeCommand(), path.join(REPO, 'node_modules/next/dist/bin/next'), 'start', '-H', 'localhost', '-p', String(port)], {
    cwd: FRONTEND,
    env: { ...process.env, FINCH_DB_DIR: dirs.next, FINCH_FETCH_RATES: '0', NODE_OPTIONS: '--dns-result-order=ipv4first' },
    stdout: 'ignore',
    stderr: 'ignore',
  });
  const backendPort = await freePort();
  const backend = Bun.spawn([nodeCommand(), programFile], {
    cwd: path.join(REPO, 'backend'),
    env: { ...process.env, FINCH_DB_DIR: dirs.backend, FINCH_PORT: String(backendPort), FINCH_FETCH_RATES: '0' },
    stdout: 'ignore',
    stderr: 'ignore',
  });
  try {
    await Promise.all([up(next, port), up(backend, backendPort)]);
    // Each serves its own copy, so the ledger's folder is said differently.
    const norm = (text: string) => normal(text.replaceAll(dirs.next, '<ledger>').replaceAll(dirs.backend, '<ledger>'));
    for (const path of ['/api/state', '/api/db-info']) {
      const [a, b] = [await raw(port, 'GET', path), await raw(backendPort, 'GET', path)];
      expect([path, b.status, norm(b.body.toString())]).toEqual([path, a.status, norm(a.body.toString())]);
    }
  } finally {
    next.kill('SIGTERM');
    backend.kill('SIGTERM');
    await Promise.all([next.exited, backend.exited]);
  }
}, 120_000);

test.skipIf(!built)('the ledger for the requests', async () => {
  transaction = (await (await fetch(`http://127.0.0.1:${servers.backend.port}/api/state`)).json()).transactions[0].id;
  expect(transaction).toBeTruthy();
});

for (const [name, c] of cases) {
  test.skipIf(!built)(`${name}: ${c.method ?? (c.body ? 'POST' : 'GET')} ${c.path}`, async () => {
    const withTx = name === 'a receipt' ? { ...c, body: multipart([['transactionId', transaction], ['id', ATTACHMENT], ['file', png, 'r.png']]) } : c;
    const [next, backend] = [await answers('next', withTx), await answers('backend', withTx)];
    expect(differences(next, backend, withTx)).toEqual([]);
  }, 60_000);
}

