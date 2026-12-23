// The backend's router: the same answers Next.js gives the routes, without Next.js.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _resetServerDbForTests } from '@/backend/db/core/server';
import { handleRequest, matchPath, ROUTES, uncleanPath } from './router';

const BASE = '/finch';
const at = (p: string, init: RequestInit = {}) => new Request(`http://localhost${p}`, init);
const ask = (p: string, init: RequestInit & { basePath?: string } = {}) =>
  handleRequest(at(p, init), { basePath: init.basePath ?? BASE, allowedHosts: [] });
const write = { method: 'POST', headers: { 'x-finch-request': '1' } };

let root: string;
const env = process.env.FINCH_DB_DIR;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-router-'));
  process.env.FINCH_DB_DIR = root;
  _resetServerDbForTests();
});
afterEach(async () => {
  _resetServerDbForTests();
  if (env === undefined) delete process.env.FINCH_DB_DIR;
  else process.env.FINCH_DB_DIR = env;
  await fs.rm(root, { recursive: true, force: true });
});

describe('the routes', () => {
  test('every described one is here, once', () => {
    expect(ROUTES.map(([p]) => p).sort()).toEqual([
      '/api/accounts/archived', '/api/attachments', '/api/attachments/[id]', '/api/backups',
      '/api/backups/[name]', '/api/db-info', '/api/export', '/api/export/metadata',
      '/api/export/report', '/api/export/transactions', '/api/health', '/api/import',
      '/api/ledger-notice', '/api/mutate', '/api/rates', '/api/restore-backup', '/api/state',
      '/api/upgrade-anyway',
    ]);
  });

  test.each([
    ['/api/state', {}],
    ['/api/attachments/[id]', { id: 'att-1-abc' }],
    ['/api/backups/[name]', { name: 'finch-2026-01-01T00-00-00Z.finch.bak' }],
    ['/api/backups/[name]', { name: 'a%2Fb' }],
  ])('%s, with %o', (route, params) => {
    const path = route.replace(/\[(\w+)\]/g, (_, name: string) => encodeURIComponent(params[name as keyof typeof params]));
    expect(matchPath(path)?.params).toEqual(params);
  });

  test.each([
    ['/api', 'no route is just the folder'],
    ['/api/nope', 'a path nobody described'],
    ['/api/state/extra', 'one segment too many'],
    ['/api/backups/', 'an empty parameter'],
    ['/API/state', 'a capital letter'],
    ['/api/%73tate', 'a percent-encoded segment: Next matches it as it came'],
    ['/api/attachments/%zz', 'an address Next would not route either'],
  ])('%s is not one: %s', (path) => {
    expect(matchPath(path)).toBeNull();
  });

  test('the base path is cleaned like a path: one slash, none at the end', () => {
    expect(uncleanPath('/api/state/')).toBe('/api/state');
    expect(uncleanPath('//api//state')).toBe('/api/state');
    expect(uncleanPath('/finch/api/state/')).toBe('/finch/api/state');
    expect(uncleanPath('/api/state')).toBeNull();
    expect(uncleanPath('/')).toBeNull();
  });
});

describe('a request', () => {
  test('reaches its route, with or without the base path', async () => {
    const a = await ask('/finch/api/state');
    const b = await ask('/api/state');
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await a.json()).toEqual(await b.json());
  });

  test('carries the API version in its answer, also when it is an error', async () => {
    for (const [p, status] of [['/api/state', 200], ['/api/nope', 404], ['/api/state', 405]] as const) {
      const res = await ask(p, status === 405 ? { method: 'DELETE', headers: { 'x-finch-request': '1' } } : {});
      expect([p, res.status, res.headers.get('x-finch-api')]).toEqual([p, status, '1']);
    }
  });

  test('is asked with the method the route has: HEAD as GET without the body', async () => {
    const get = await ask('/api/state');
    const head = await ask('/api/state', { method: 'HEAD' });
    const body = await get.text();
    expect([head.status, head.headers.get('content-type'), await head.text()]).toEqual([200, get.headers.get('content-type'), '']);
    expect(JSON.parse(body)).toBeDefined();
    expect((await ask('/api/mutate', { method: 'HEAD' })).status).toBe(405);
    expect(await head.text()).toBe('');
  });

  test('OPTIONS says what the route has', async () => {
    const state = await ask('/api/state', { method: 'OPTIONS' });
    expect([state.status, state.headers.get('allow'), await state.text()]).toEqual([204, 'GET, HEAD, OPTIONS', '']);
    expect((await ask('/api/backups/x', { method: 'OPTIONS' })).headers.get('allow')).toBe('DELETE, GET, HEAD, OPTIONS');
    expect((await ask('/api/mutate', { method: 'OPTIONS' })).headers.get('allow')).toBe('OPTIONS, POST');
  });

  test('of a method the route lacks is 405, without a body', async () => {
    for (const [p, method] of [['/api/state', 'PATCH'], ['/api/mutate', 'GET'], ['/api/backups/x', 'POST']] as const) {
      const res = await ask(p, { method, headers: { 'x-finch-request': '1' } });
      expect([p, method, res.status, await res.text()]).toEqual([p, method, 405, '']);
    }
  });

  test('of a path nobody described is 404', async () => {
    for (const p of ['/api', '/api/nope', '/api/state/extra', '/API/state', '/finch/finch/api/state']) {
      expect([p, (await ask(p)).status]).toEqual([p, 404]);
    }
  });

  test('with a slash too many, or at the end, is sent to its cleaned path', async () => {
    for (const [p, to] of [['/api/state/', '/api/state'], ['//api/state', '/api/state'], ['/api//state', '/api/state'], ['/finch/api/state/', '/finch/api/state']]) {
      const res = await ask(p + '?x=1');
      expect([p, res.status, res.headers.get('location'), res.headers.get('x-finch-api'), res.headers.get('content-type')]).toEqual([p, 308, `${to}?x=1`, null, null]);
    }
  });

  test('from another web page is refused: its Host, or a write without the header', async () => {
    const host = await ask('/api/state', { headers: { host: 'evil.example' } });
    expect([host.status, (await host.json()).error.message]).toEqual([403, 'Host not allowed. Add it to FINCH_ALLOWED_HOSTS to reach the API through it.']);
    expect((await ask('/api/state', { headers: { host: 'x.ts.net' } })).status).toBe(200);
    expect((await ask('/api/mutate', { method: 'POST' })).status).toBe(403);
    expect((await ask('/api/mutate', write)).status).toBe(400);
  });

  test('from another API version: a write is refused, a read goes on', async () => {
    const old = { ...write, headers: { ...write.headers, 'x-finch-api': '0' } };
    const refused = await ask('/api/mutate', { method: 'POST', headers: old.headers, body: '{}' });
    expect([refused.status, (await refused.json()).error.code]).toEqual([409, 'error.apiVersion']);
    expect((await ask('/api/state', { headers: { 'x-finch-api': '0' } })).status).toBe(200);
  });

  test('health says what the program is, and opens nothing', async () => {
    const res = await ask('/api/health');
    expect(await res.json()).toEqual({ app: 'finch', version: '0.1.0', apiVersion: 1, ledger: { state: 'notOpen' } });
    // Asking must not have made a ledger.
    expect(await fs.readdir(root)).toEqual([]);
  });

  test('that a handler fails on is a 500, not a dead connection', async () => {
    const routes = [['/api/boom', { GET: () => { throw new Error('boom'); } }]] as unknown as [string, Record<string, unknown>][];
    const res = await handleRequest(at('/api/boom'), { routes });
    expect([res.status, await res.json()]).toEqual([500, { error: { message: 'Server error' } }]);
  });
});
