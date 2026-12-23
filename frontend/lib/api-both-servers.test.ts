// One set of requests to the two servers: Next.js serving the API (frontend/app/api
// over backend/api), and the backend program itself (backend/server). Both answer the
// same ledger, a copy each, so they stay in step. What differs must be listed here.

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, type Subprocess } from 'bun';
import { buildProgram, freePort, nodeCommand, REPO } from '@/backend/server/program.fixtures';

const FRONTEND = path.join(REPO, 'frontend');

/** What Next and the backend answer differently on purpose, each with the reason. */
const KNOWN = {
  notFound: 'an unknown path: Next answers its not-found page, the backend a JSON error (the same status and x-finch-api)',
} as const;
/** Next must have been built: `bun run build` here first (CI does). */
const built = existsSync(path.join(FRONTEND, '.next', 'BUILD_ID'));

interface Server {
  port: number;
  proc: Subprocess;
}
let servers: { next: Server; backend: Server };
let root: string;

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const ATTACHMENT = 'att-abc123-aaaaaaaaaaaa';

async function up(proc: Subprocess, port: number): Promise<void> {
  for (let end = Date.now() + 30_000; Date.now() < end; await Bun.sleep(50)) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok || res.status === 404) return; // Next has no health route yet? it does
    } catch {
      /* not yet */
    }
  }
  throw new Error(`no answer on ${port}`);
}

beforeAll(async () => {
  if (!built) return;
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-both-servers-'));
  const file = buildProgram();
  // One seeded ledger, made by the backend, then a copy for each server.
  const first = path.join(root, 'first');
  const makerPort = await freePort();
  const maker = Bun.spawn([nodeCommand(), file], { cwd: path.join(REPO, 'backend'), env: { ...process.env, FINCH_DB_DIR: first, FINCH_PORT: String(makerPort), FINCH_FETCH_RATES: '0' }, stdout: 'ignore', stderr: 'ignore' });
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
    env: { ...process.env, FINCH_DB_DIR: path.join(root, 'next'), FINCH_FETCH_RATES: '0', NODE_OPTIONS: '--dns-result-order=ipv4first' },
    stdout: 'ignore',
    stderr: 'ignore',
  });
  servers = { ...servers, next: { port: nextPort, proc: next }, backend: { port: await freePort(), proc: null as never } };
  const backend = Bun.spawn([nodeCommand(), file], { cwd: path.join(REPO, 'backend'), env: { ...process.env, FINCH_DB_DIR: path.join(root, 'backend'), FINCH_PORT: String(servers.backend.port), FINCH_FETCH_RATES: '0' }, stdout: 'ignore', stderr: 'ignore' });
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
  body?: BodyInit;
  /** A file: its status and content type only, as bytes are not text. */
  file?: boolean;
  /** Answers differently on purpose, and why: only the status must match. */
  known?: keyof typeof KNOWN;
}

const json = (body: unknown, headers: Record<string, string> = {}): Pick<Case, 'headers' | 'body'> => ({ headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const WRITE = { 'x-finch-request': '1' };
const B = 'XfinchX';
const multipart = (parts: [string, string | Uint8Array, string?][]): BodyInit =>
  Buffer.concat([...parts.flatMap(([name, value, filename]) => [Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="${name}"${filename ? `; filename="${filename}"` : ''}\r\n\r\n`), Buffer.from(value), Buffer.from('\r\n')]), Buffer.from(`--${B}--\r\n`)]);

let transaction = '';

async function answers(side: 'next' | 'backend', c: Case): Promise<string> {
  const { port } = servers[side];
  const res = await fetch(`http://127.0.0.1:${port}${c.path}`, {
    method: c.method ?? (c.body ? 'POST' : 'GET'),
    headers: c.headers,
    body: c.body,
  });
  const shown: Record<string, string | null> = {};
  for (const h of ['content-type', 'content-encoding', 'content-disposition', 'x-finch-api', 'x-finch-undo', 'x-finch-mutation-count', 'x-finch-mutation-entry-id', 'x-finch-skipped-locked', 'location']) if (res.headers.has(h)) shown[h] = normal(res.headers.get(h)!);
  const body = c.file ? `<${res.headers.get('content-type')}, ${(await res.arrayBuffer()).byteLength} bytes>` : normal(await res.text());
  if (c.known) return `${res.status}\n${KNOWN[c.known]}`;
  return `${res.status}\n${JSON.stringify(shown)}\n${body}`;
}

const cases: [string, Case][] = [
  ['a read', { path: '/api/state' }],
  ['a read that takes gzip', { path: '/api/state', headers: { 'accept-encoding': 'gzip' } }],
  ['HEAD', { method: 'HEAD', path: '/api/state' }],
  ['OPTIONS', { method: 'OPTIONS', path: '/api/state' }],
  ['a method the route lacks', { method: 'PATCH', path: '/api/state', headers: WRITE }],
  ['a read with a base path', { path: '/finch/api/state' }],
  ['a trailing slash', { path: '/api/state/' }],
  ['two slashes', { path: '//api/state' }],
  ['an unknown path', { path: '/api/nope', known: 'notFound' }],
  ['the API folder itself', { path: '/api', known: 'notFound' }],
  ['another case', { path: '/API/state', known: 'notFound' }],
  ['a write without the header', { method: 'POST', path: '/api/mutate', ...json({}) }],
  ['a write that is not JSON', { method: 'POST', path: '/api/mutate', ...json('{', WRITE) }],
  ['an unknown action', { method: 'POST', path: '/api/mutate', ...json({ action: 'nope' }, WRITE) }],
  ['a write from another API version', { method: 'POST', path: '/api/mutate', ...json({ action: 'createTag', args: { name: 'x' } }, { ...WRITE, 'x-finch-api': '0' }) }],
  ['a write', { method: 'POST', path: '/api/mutate', ...json({ action: 'createTag', args: { id: 't-fixed-1', name: 'fixed' } }, WRITE) }],
  ['a read from another API version', { path: '/api/state', headers: { 'x-finch-api': '0' } }],
  ['another Host', { path: '/api/state', headers: { host: 'evil.example' } }],
  ['a tailnet Host', { path: '/api/state', headers: { host: 'x.ts.net' } }],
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
  ['a receipt', { method: 'POST', path: '/api/attachments', headers: { ...WRITE, 'content-type': `multipart/form-data; boundary=${B}` }, body: multipart([['transactionId', '<tx>'], ['id', ATTACHMENT], ['file', png, 'r.png']]) }],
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
];

test.skipIf(!built)('the ledger for the requests', async () => {
  transaction = (await (await fetch(`http://127.0.0.1:${servers.backend.port}/api/state`)).json()).transactions[0].id;
  expect(transaction).toBeTruthy();
});

for (const [name, c] of cases) {
  test.skipIf(!built)(`${name}: ${c.method ?? (c.body ? 'POST' : 'GET')} ${c.path}`, async () => {
    const withTx = c.body && multipart !== undefined && c.path === '/api/attachments' && (c.headers?.['content-type'] ?? '').includes('multipart') && name === 'a receipt'
      ? { ...c, body: multipart([['transactionId', transaction], ['id', ATTACHMENT], ['file', png, 'r.png']]) } : c;
    const [next, backend] = [await answers('next', withTx), await answers('backend', withTx)];
    expect(backend).toBe(next);
  }, 60_000);
}
