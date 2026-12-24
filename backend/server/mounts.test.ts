// The backend behind one address with the web app, as Tailscale Serve puts them there
// (frontend/README.md): what its command has to say for /finch/api/state to arrive, and that
// the API's checks hold through it. Serve itself is played by serve-proxy.fixtures.ts.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { raw, startProgram, type Run } from './program.fixtures';
import { routed, serveProxy, type ServeProxy } from './serve-proxy.fixtures';

const HOST = 'mac.tail1234.ts.net:8443';
const WRITE = { host: HOST, 'x-finch-request': '1', 'content-type': 'application/json' };

let dir: string;
let run: Run;
let serve: ServeProxy;
/** In the web app's place: says which path it was asked for. */
let pages: http.Server;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-mounts-'));
  run = await startProgram({ dir });
  pages = http.createServer((req, res) => res.end(`page ${req.url}`));
  await new Promise<void>((done) => pages.listen(0, '127.0.0.1', done));
  serve = await serveProxy({
    '/finch': `http://127.0.0.1:${(pages.address() as AddressInfo).port}`,
    '/finch/api': `http://127.0.0.1:${run.port}/api`,
  });
}, 60_000);

afterAll(async () => {
  await serve?.stop();
  await new Promise((done) => pages.close(done));
  await run?.stop();
  await fs.rm(dir, { recursive: true, force: true });
});

describe('the path that arrives', () => {
  const WEB = 'http://127.0.0.1:3000';
  const API = 'http://127.0.0.1:3001/api';
  test.each([
    ['/finch/api/state', `${API}/state`],
    ['/finch/api/export?withAttachments=1', `${API}/export?withAttachments=1`],
    ['/finch/api/attachments/a%20b%2Fc', `${API}/attachments/a%20b%2Fc`],
    ['/finch', `${WEB}/`],
    ['/finch/', `${WEB}/`],
    ['/finch/accounts?x=1', `${WEB}/accounts?x=1`],
    ['/finch/apiary', `${WEB}/apiary`],
    ['/finch/_next/static/a.js', `${WEB}/_next/static/a.js`],
    ['/api/state', null],
    ['/', null],
  ])('%s: %s', (asked, arrives) => {
    const to = routed({ '/finch': WEB, '/finch/api': API }, asked);
    expect(to && to.target.origin + to.path).toBe(arrives);
  });

  test('without /api behind the port, the backend is asked for a path it doesn’t have', async () => {
    const wrong = await serveProxy({ '/finch/api': `http://127.0.0.1:${run.port}` });
    try {
      expect((await raw(wrong.port, 'GET', '/finch/api/state', { host: HOST })).status).toBe(404);
      expect((await raw(serve.port, 'GET', '/finch/api/state', { host: HOST })).status).toBe(200);
    } finally {
      await wrong.stop();
    }
  });
});

test('the API is the backend’s, everything else the web app’s', async () => {
  const health = await raw(serve.port, 'GET', '/finch/api/health', { host: HOST });
  expect([health.status, JSON.parse(health.body.toString()).app]).toEqual([200, 'finch']);
  const page = await raw(serve.port, 'GET', '/finch/accounts', { host: HOST });
  expect([page.status, page.body.toString()]).toEqual([200, 'page /accounts']);
});

test('the checks hold: a foreign name, a write from another page, one of another version', async () => {
  const status = async (method: string, target: string, headers: Record<string, string>) => (await raw(serve.port, method, target, headers, method === 'POST' ? '{}' : '')).status;
  expect(await status('GET', '/finch/api/state', { host: 'evil.example' })).toBe(403);
  // What the browser says of the forwarded host doesn't count: Serve sets it.
  expect(await status('GET', '/finch/api/state', { host: 'evil.example', 'x-forwarded-host': HOST })).toBe(403);
  expect(await status('GET', '/finch/api/state', { host: HOST, 'x-forwarded-host': 'evil.example' })).toBe(200);
  expect(await status('POST', '/finch/api/mutate', { host: HOST })).toBe(403);
  expect(await status('POST', '/finch/api/mutate', { ...WRITE, 'x-finch-api': '0' })).toBe(409);
});

test('a name in FINCH_ALLOWED_HOSTS is let in: the program reads the setting', async () => {
  const other = path.join(dir, 'other');
  await fs.mkdir(other);
  const named = await startProgram({ dir: other, env: { FINCH_ALLOWED_HOSTS: 'finch.example' } });
  try {
    expect((await raw(named.port, 'GET', '/api/state', { host: 'finch.example' })).status).toBe(200);
    expect((await raw(named.port, 'GET', '/api/state', { host: 'evil.example' })).status).toBe(403);
    expect((await raw(run.port, 'GET', '/api/state', { host: 'finch.example' })).status).toBe(403);
  } finally {
    await named.stop();
  }
}, 60_000);

test('a stopped backend is a 502, which the screens take for "can’t be reached"', async () => {
  const other = path.join(dir, 'stopped');
  await fs.mkdir(other);
  const gone = await startProgram({ dir: other });
  const front = await serveProxy({ '/finch/api': `http://127.0.0.1:${gone.port}/api` });
  try {
    expect((await raw(front.port, 'GET', '/finch/api/health', { host: HOST })).status).toBe(200);
    expect(await gone.stop()).toBe(0);
    const answer = await raw(front.port, 'GET', '/finch/api/health', { host: HOST });
    expect([answer.status, answer.body.length]).toEqual([502, 0]);
  } finally {
    await front.stop();
  }
}, 60_000);
