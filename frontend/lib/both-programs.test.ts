// The two programs as production has them, behind one address (serve-proxy.fixtures.ts plays
// Tailscale Serve): the built web app and the backend. Each goes on without the other.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Subprocess } from 'bun';
import { freePort, nodeCommand, raw, REPO, startProgram, type Run } from '@/backend/server/program.fixtures';
import { serveProxy, type ServeProxy } from '@/backend/server/serve-proxy.fixtures';

const FRONTEND = path.join(REPO, 'frontend');
/** The web app must have been built: `bun run build` first (CI does). */
const built = existsSync(path.join(FRONTEND, '.next', 'BUILD_ID'));
const HOST = 'mac.tail1234.ts.net:8443';

let dir: string;
let backend: Run;
let web: Subprocess;
let webPort: number;
let serve: ServeProxy;
const ask = (target: string, method = 'GET', headers = {}) => raw(serve.port, method, target, { host: HOST, ...headers });

beforeAll(async () => {
  if (!built) return;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-both-programs-'));
  backend = await startProgram({ dir });
  webPort = await freePort();
  web = Bun.spawn([nodeCommand(), path.join(REPO, 'node_modules/next/dist/bin/next'), 'start', '-H', 'localhost', '-p', String(webPort)], {
    cwd: FRONTEND, env: { ...process.env, NODE_ENV: 'production', NODE_OPTIONS: '--dns-result-order=ipv4first' }, stdout: 'ignore', stderr: 'ignore',
  });
  serve = await serveProxy({ '/finch': `http://127.0.0.1:${webPort}`, '/finch/api': `http://127.0.0.1:${backend.port}/api` });
  for (const end = Date.now() + 30_000; Date.now() < end; await Bun.sleep(50)) if ((await ask('/finch/accounts')).status === 200) break;
}, 60_000);

afterAll(async () => {
  if (!built) return;
  await serve.stop();
  web.kill('SIGTERM');
  await web.exited;
  await backend.stop();
  await fs.rm(dir, { recursive: true, force: true });
});

test.skipIf(!built)('pages, their files and the API arrive where they belong', async () => {
  const page = await ask('/finch/accounts?x=1');
  expect([page.status, page.headers['content-type']]).toEqual([200, 'text/html; charset=utf-8']);
  const script = /"(\/finch\/_next\/static\/[^"]+\.js)"/.exec(page.body.toString())![1];
  expect((await ask(script)).status).toBe(200);
  expect((await ask('/finch/manifest.webmanifest')).status).toBe(200);
  // An unknown page is the web app's 404; the API's errors are the backend's.
  expect((await ask('/finch/nope')).headers['content-type']).toContain('text/html');
  const state = await ask('/finch/api/state');
  expect([state.status, state.headers['x-finch-api']]).toEqual([200, '1']);
});

test.skipIf(!built)('the web app itself has no API, whichever way it is asked', async () => {
  for (const target of ['/api/state', '/finch/api/state', '/api/export']) {
    const answer = await raw(webPort, 'GET', target);
    expect([target, answer.status, 'x-finch-api' in answer.headers]).toEqual([target, 404, false]);
  }
});

test.skipIf(!built)('without the backend the pages still come; without the web app the API still answers', async () => {
  expect(await backend.stop()).toBe(0);
  expect((await ask('/finch/api/state')).status).toBe(502);
  expect((await ask('/finch/accounts')).status).toBe(200);

  backend = await startProgram({ dir, port: backend.port });
  web.kill('SIGTERM');
  await web.exited;
  expect((await ask('/finch/accounts')).status).toBe(502);
  expect((await ask('/finch/api/state')).status).toBe(200);
  const saved = await raw(serve.port, 'POST', '/finch/api/mutate', { host: HOST, 'x-finch-request': '1', 'content-type': 'application/json' }, JSON.stringify({ action: 'createTag', args: { id: 't-1', name: 'x' } }));
  expect(saved.status).toBe(200);
}, 60_000);
