// What the backend program answers, request by request, over a socket: status, every header,
// and the body. Next.js served these routes until #1071, and the expectations are what it
// answered then; where the backend differs on purpose, the line says so.
//
// The requests run in order on one ledger, so a later one sees what an earlier one wrote.

import { afterAll, beforeAll, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _resetAuditCacheForTests, _resetServerDbForTests } from '@/backend/db/core/server';
import { API_VERSION } from '@/shared/api/version';
import { buildProgram, get, raw, REPO, startProgram, type RawAnswer, type Run } from './program.fixtures';
import { handleRequest } from './router';

/** Small caps, so that an over-limit upload is 8 MB rather than 56. */
const CAPS = { FINCH_IMPORT_MAX_MB: '1', FINCH_ATTACHMENT_MAX_BYTES: String(1024 * 1024) };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const ATTACHMENT = 'att-abc123-aaaaaaaaaaaa';

let root: string;
let run: Run;
let file: string;
let transaction = '';

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-answers-'));
  file = buildProgram();
  const dir = path.join(root, 'ledger');
  await fs.mkdir(dir);
  run = await startProgram({ dir, file, env: CAPS });
  // No automatic backups: they would come between the requests.
  await get(run.port, '/api/mutate', { method: 'POST', headers: { ...WRITE, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'setBackupFrequency', args: { frequencyMs: -1 } }) });
  transaction = JSON.parse((await get(run.port, '/api/state')).text).transactions[0].id;
}, 60_000);

afterAll(async () => {
  await run?.stop();
  await fs.rm(root, { recursive: true, force: true });
});

const WRITE = { 'x-finch-request': '1' };
const B = 'XfinchX';
const JSON_IN = { ...WRITE, 'content-type': 'application/json' };
const FORM_IN = { ...WRITE, 'content-type': `multipart/form-data; boundary=${B}` };
const multipart = (parts: [string, string | Uint8Array, string?][]): Uint8Array =>
  Buffer.concat([...parts.flatMap(([name, value, filename]) => [Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="${name}"${filename ? `; filename="${filename}"` : ''}\r\n\r\n`), Buffer.from(value), Buffer.from('\r\n')]), Buffer.from(`--${B}--\r\n`)]);

type Headers = Record<string, string | RegExp>;
interface Case {
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string | (() => Uint8Array);
  status: number;
  /** Every header of the answer, but for how it is sent (FRAMING). */
  gives: Headers;
  /** The whole body, what it matches or, for JSON, what is in it. */
  text: string | RegExp | object;
}

/** How a body is framed: Node's, not the answer's. */
const FRAMING = new Set(['date', 'connection', 'keep-alive', 'transfer-encoding', 'content-length', 'vary']);

const VERSION = { 'x-finch-api': String(API_VERSION) };
const AS_JSON: Headers = { 'content-type': 'application/json', ...VERSION };
/** A ledger state says where it stands and which saves it includes. */
const state = (saves: string, more: Headers = {}): Headers => ({ ...AS_JSON, 'x-finch-state': /^[0-9a-f]{8}:\d+$/, 'x-finch-saves': saves, ...more });
const STATE = /^\{"transactions":\[\{"id":/;
const GZIP = { 'content-encoding': 'gzip' };
const error = (message: string, code?: string, params: object = {}) => JSON.stringify({ error: code ? { code, params, message } : { message } });
const NOT_FOUND = error('Not found');
const NO_BACKUP = error('Backup not found', 'error.backup.notFound');
const CSV: Headers = { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="finch-transactions.csv"; filename*=UTF-8''finch-transactions.csv`, ...VERSION };
const EXPORT: Headers = { 'content-type': 'application/x-sqlite3', 'content-disposition': /^attachment; filename="finch-[\dT-]+Z\.sqlite3"$/, ...VERSION };
const moved = (to: string): Headers => ({ location: to, refresh: `0;url=${to}` });
const write = (body: unknown, headers: Record<string, string> = {}): Pick<Case, 'method' | 'path' | 'headers' | 'body'> =>
  ({ method: 'POST', path: '/api/mutate', headers: { ...JSON_IN, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

const cases: [string, Case][] = [
  ['a read', { path: '/api/state', status: 200, gives: state('none'), text: STATE }],
  ['a read that takes gzip', { path: '/api/state', headers: { 'accept-encoding': 'gzip' }, status: 200, gives: state('none', GZIP), text: STATE }],
  ['a read that refuses gzip', { path: '/api/state', headers: { 'accept-encoding': 'gzip;q=0' }, status: 200, gives: state('none'), text: STATE }],
  ['a read that takes anything but gzip', { path: '/api/state', headers: { 'accept-encoding': '*;q=0, br' }, status: 200, gives: state('none'), text: STATE }],
  ['HEAD', { method: 'HEAD', path: '/api/state', status: 200, gives: state('none'), text: '' }],
  ['OPTIONS', { method: 'OPTIONS', path: '/api/state', status: 204, gives: { allow: 'GET, HEAD, OPTIONS', ...VERSION }, text: '' }],
  ['a method the route lacks', { method: 'PATCH', path: '/api/state', headers: WRITE, status: 405, gives: VERSION, text: '' }],
  ['a method nobody uses', { method: 'PROPFIND', path: '/api/state', status: 403, gives: AS_JSON, text: error('Missing x-finch-request header.') }],
  ['a read with the base path', { path: '/finch/api/state', status: 200, gives: state('none'), text: STATE }],
  ['a trailing slash', { path: '/api/state/', status: 308, gives: moved('/api/state'), text: '/api/state' }],
  ['a trailing slash, with a query', { path: '/api/state/?x=1', status: 308, gives: moved('/api/state?x=1'), text: '/api/state?x=1' }],
  ['two slashes', { path: '//api/state', status: 308, gives: moved('/api/state'), text: '/api/state' }],
  // Next.js had a page for these; the status is the same.
  ['an unknown path', { path: '/api/nope', status: 404, gives: AS_JSON, text: NOT_FOUND }],
  ['the API folder itself', { path: '/api', status: 404, gives: AS_JSON, text: NOT_FOUND }],
  ['another case', { path: '/API/state', status: 404, gives: { 'content-type': 'application/json' }, text: NOT_FOUND }],
  ['the base path twice', { path: '/finch/finch/api/state', status: 404, gives: { 'content-type': 'application/json' }, text: NOT_FOUND }],
  // Next.js answered a 500 of its own.
  ['a receipt id that is not encoded right', { path: '/api/attachments/%zz', status: 404, gives: AS_JSON, text: NOT_FOUND }],

  ['another Host', { path: '/api/state', headers: { host: 'evil.example' }, status: 403, gives: AS_JSON, text: error('Host not allowed. Add it to FINCH_ALLOWED_HOSTS to reach the API through it.') }],
  ['another Host, passed on', { path: '/api/state', headers: { 'x-forwarded-host': 'evil.example' }, status: 403, gives: AS_JSON, text: error('Host not allowed. Add it to FINCH_ALLOWED_HOSTS to reach the API through it.') }],
  ['a tailnet Host', { path: '/api/state', headers: { host: 'x.ts.net' }, status: 200, gives: state('none'), text: STATE }],
  ['a Host that is no host name', { path: '/api/state', headers: { host: 'a b' }, status: 200, gives: state('none'), text: STATE }],
  ['a write without the header', { ...write({}), headers: { 'content-type': 'application/json' }, status: 403, gives: AS_JSON, text: error('Missing x-finch-request header.') }],
  ['a write from another API version', {
    ...write({ action: 'createTag', args: { name: 'x' } }, { 'x-finch-api': '0' }),
    status: 409, gives: AS_JSON, text: error('finch was updated: this request is for version 0 of its API, and the server has version 1. Reload the page.', 'error.apiVersion'),
  }],
  ['a read from another API version', { path: '/api/state', headers: { 'x-finch-api': '0' }, status: 200, gives: state('none'), text: STATE }],

  ['a write that is not JSON', { ...write('{'), status: 400, gives: AS_JSON, text: error('Invalid JSON') }],
  ['an unknown action', { ...write({ action: 'nope' }), status: 400, gives: AS_JSON, text: error('Unknown action "nope"', 'error.unknownAction', { action: 'nope' }) }],
  ['a write', { ...write({ action: 'createTag', args: { id: 't-fixed-1', name: 'fixed' } }, { 'x-finch-save': 'pageaaaa:1' }), status: 200, gives: state('pageaaaa:1'), text: /"id":"t-fixed-1"/ }],
  ['a write that is refused, with an id', { ...write({ action: 'createTag', args: { name: '' } }, { 'x-finch-save': 'pageaaaa:2' }), status: 400, gives: AS_JSON, text: error('Tag name is required', 'error.required.tagName') }],
  ['a read after both', { path: '/api/state', status: 200, gives: state('pageaaaa:1'), text: /"id":"t-fixed-1"/ }],

  ['archived accounts', { path: '/api/accounts/archived', status: 200, gives: AS_JSON, text: '[]' }],
  ['rates', { path: '/api/rates', status: 200, gives: AS_JSON, text: '{"allowed":false,"auto":true,"lastUpdated":null,"lastFailed":null,"held":[]}' }],
  ['rates, without a body', { method: 'PUT', path: '/api/rates', headers: WRITE, status: 400, gives: AS_JSON, text: error('Missing auto') }],
  ['rates, switched off', { method: 'PUT', path: '/api/rates', headers: JSON_IN, body: '{"auto":false}', status: 200, gives: AS_JSON, text: '{"allowed":false,"auto":false,"lastUpdated":null,"lastFailed":null,"held":[]}' }],
  ['rates, asked', { method: 'POST', path: '/api/rates', headers: WRITE, status: 200, gives: AS_JSON, text: { result: { kind: 'off' }, status: { auto: false } } }],

  ['an export', { path: '/api/export', status: 200, gives: EXPORT, text: /^SQLite format 3/ }],
  ['HEAD of an export', { method: 'HEAD', path: '/api/export', status: 200, gives: EXPORT, text: '' }],
  ['export metadata', { path: '/api/export/metadata', status: 200, gives: AS_JSON, text: { appName: 'finch' } }],
  ['transactions as CSV', { path: '/api/export/transactions', status: 200, gives: CSV, text: /^Date,Time,Ledger,Account,Merchant,.*\r\n2026-/ }],
  ['CSV that takes gzip', { path: '/api/export/transactions', headers: { 'accept-encoding': 'gzip, deflate, br' }, status: 200, gives: { ...CSV, ...GZIP }, text: /^Date,Time,/ }],
  ['a report', {
    path: '/api/export/report', status: 200, text: /^%PDF-1\.4[\s\S]*%%EOF\s*$/,
    gives: { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="finch-report-personal-all-all.pdf"', 'cache-control': 'private, max-age=0, must-revalidate', ...VERSION },
  }],
  ['a report with a bad date', { path: '/api/export/report?from=2025-02-30', status: 400, gives: AS_JSON, text: error('Invalid from date (expected YYYY-MM-DD)') }],

  ['a receipt with no file', { method: 'POST', path: '/api/attachments', headers: FORM_IN, body: () => multipart([['transactionId', 'x']]), status: 400, gives: AS_JSON, text: error('Missing file') }],
  ['a receipt', {
    method: 'POST', path: '/api/attachments', headers: FORM_IN,
    body: () => multipart([['transactionId', transaction], ['id', ATTACHMENT], ['file', png, 'r.png']]),
    status: 200, gives: state('pageaaaa:1'), text: new RegExp(ATTACHMENT),
  }],
  ['the receipt', {
    path: `/api/attachments/${ATTACHMENT}`, status: 200, text: /^\xff\xd8\xff/,
    gives: { 'content-type': 'image/jpeg', 'content-disposition': `inline; filename="r.png"; filename*=UTF-8''r.png`, 'cache-control': 'private, max-age=0, must-revalidate', 'x-content-type-options': 'nosniff', ...VERSION },
  }],
  // The browser opens it by itself, so its errors are plain text.
  ['a receipt that is not there', { path: '/api/attachments/none', status: 404, gives: { 'content-type': 'text/plain;charset=UTF-8', ...VERSION }, text: 'Not found' }],
  // Next.js read it all, and the route then answered 400: here it is refused unread.
  ['an upload over the limit', { method: 'POST', path: '/api/import', headers: FORM_IN, body: () => multipart([['file', Buffer.alloc(8 * 1024 * 1024, 1), 'x.finch']]), status: 413, gives: AS_JSON, text: error('The request is larger than 6 MB') }],
  ['an import that is not finch', { method: 'POST', path: '/api/import', headers: FORM_IN, body: () => multipart([['file', 'hello', 'x.finch']]), status: 400, gives: AS_JSON, text: error('Unrecognised file — expected a Finch .sqlite3 backup or a .finch pack') }],

  ['backups', { path: '/api/backups', status: 200, gives: AS_JSON, text: '{"backups":[],"failedAt":null,"outsideCopy":null}' }],
  ['a copy outside, without the header', { method: 'POST', path: '/api/outside-copy', headers: { 'content-type': 'application/json' }, body: '{"ok":true}', status: 403, gives: AS_JSON, text: error('Missing x-finch-request header.') }],
  ['a copy outside, without a word on whether it worked', { method: 'POST', path: '/api/outside-copy', headers: WRITE, status: 400, gives: AS_JSON, text: error('Missing ok') }],
  ['a copy outside', { method: 'POST', path: '/api/outside-copy', headers: JSON_IN, body: '{"ok":true}', status: 200, gives: AS_JSON, text: /^\{"lastGoodAt":"20[^"]+Z","failedAt":null\}$/ }],
  ['a backup, with backups off', { method: 'POST', path: '/api/backups', headers: WRITE, status: 200, gives: AS_JSON, text: '{"path":"","created":false}' }],
  ['a backup that is not there', { path: '/api/backups/none', status: 404, gives: AS_JSON, text: NO_BACKUP }],
  ['deleting one that is not there', { method: 'DELETE', path: '/api/backups/none', headers: WRITE, status: 404, gives: AS_JSON, text: NO_BACKUP }],
  ['a restore with no name', { method: 'POST', path: '/api/restore-backup', headers: JSON_IN, body: '[]', status: 400, gives: AS_JSON, text: error('Invalid JSON body') }],
  ['the ledger notice', { method: 'POST', path: '/api/ledger-notice', headers: WRITE, status: 200, gives: AS_JSON, text: '{"notice":null}' }],
  ['upgrade anyway, on a ledger that needs it not', { method: 'POST', path: '/api/upgrade-anyway', headers: WRITE, status: 400, gives: AS_JSON, text: error("This ledger isn't waiting for an upgrade. Nothing in it has been changed.", 'error.upgradeAnyway.notHeld') }],
  ['db info', { path: '/api/db-info', status: 200, gives: AS_JSON, text: { path: expect.stringMatching(/\/finch\.sqlite3$/), audit: { problemCount: 0, problems: [] } } }],
  ['health', { path: '/api/health', status: 200, gives: AS_JSON, text: '{"app":"finch","version":"0.1.0","apiVersion":1,"ledger":{"state":"open"}}' }],
];

function check(answer: RawAnswer, c: Case): void {
  expect(answer.status).toBe(c.status);
  const headers = Object.fromEntries(Object.entries(answer.headers).filter(([name]) => !FRAMING.has(name)));
  expect(headers).toEqual(Object.fromEntries(Object.entries(c.gives).map(([name, value]) => [name, value instanceof RegExp ? expect.stringMatching(value) : value])));
  // As bytes for a file, one character each; as text otherwise.
  const text = answer.body.toString(/^(image|application\/(pdf|x-sqlite3))/.test(answer.headers['content-type'] ?? '') ? 'latin1' : 'utf8');
  if (typeof c.text === 'string') expect(text).toBe(c.text);
  else if (c.text instanceof RegExp) expect(text).toMatch(c.text);
  else expect(JSON.parse(text)).toMatchObject(c.text);
}

for (const [name, c] of cases) {
  test(`${name}: ${c.method ?? 'GET'} ${c.path}`, async () => {
    check(await raw(run.port, c.method ?? 'GET', c.path, c.headers, typeof c.body === 'function' ? c.body() : c.body), c);
  }, 60_000);
}

test('a ledger from an older finch: the same state and audit from the program (Node, better-sqlite3) as from the code here (Bun)', async () => {
  const era = path.join(REPO, 'contract/fixtures/eras/web-2026-10-19.sqlite3');
  const dirs = { program: path.join(root, 'era-program'), here: path.join(root, 'era-here') };
  for (const dir of Object.values(dirs)) {
    await fs.mkdir(dir);
    await fs.copyFile(era, path.join(dir, 'finch.sqlite3'));
  }
  // Each has its own copy, opened at another moment.
  const normal = (text: string) => text
    .replaceAll(dirs.program, '<ledger>').replaceAll(dirs.here, '<ledger>')
    .replace(/\b\d{4}-\d\d-\d\dT\d\d[:-]\d\d[:-][\d.:-]+Z\b/g, '<time>')
    .replace(/\b1[6-9]\d{11}\b/g, '<time>');
  const before = process.env.FINCH_DB_DIR;
  const program = await startProgram({ dir: dirs.program, file });
  try {
    process.env.FINCH_DB_DIR = dirs.here;
    _resetServerDbForTests();
    _resetAuditCacheForTests(); // an earlier file's, which /api/db-info would give
    for (const at of ['/api/state', '/api/db-info']) {
      const [a, b] = [await get(program.port, at), await handleRequest(new Request(`http://localhost${at}`))];
      expect([at, a.status, normal(a.text)]).toEqual([at, b.status, normal(await b.text())]);
      expect([at, a.status]).toEqual([at, 200]);
    }
  } finally {
    _resetServerDbForTests();
    _resetAuditCacheForTests();
    if (before === undefined) delete process.env.FINCH_DB_DIR;
    else process.env.FINCH_DB_DIR = before;
    await program.stop();
  }
}, 60_000);
