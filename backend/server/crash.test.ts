// Killed during a write, a backup or an import, the backend opens the ledger again
// without loss (#1070): a real kill -9 or stop signal, then a real restart.

import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildProgram, get, startProgram, type Run } from './program.fixtures';

/** Everything of this test is in here, what a killed program leaves half-done included: a
 *  program's own temporary files go to `tmp`. */
let made: string;
const runs: Run[] = [];
const start = async (dir: string): Promise<Run> => {
  const run = await startProgram({ dir, file, env: { TMPDIR: path.join(made, 'tmp') } });
  runs.push(run);
  return run;
};
let file: string;
/** A seeded ledger, made once by the program itself, with tags `base-…`: an import of
 *  `importedBytes` keeps them and adds `imported-only`, so a restart tells which happened. */
let ledger: string;
let importedBytes: Uint8Array;
const baseTags = ['base-1', 'base-2'];
beforeAll(async () => {
  file = buildProgram();
  made = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-crash-'));
  ledger = path.join(made, 'ledger');
  await fs.mkdir(ledger);
  await fs.mkdir(path.join(made, 'tmp'));
  const run = await start(ledger);
  const add = (name: string) => get(run.port, '/api/mutate', post({ action: 'createTag', args: { name } }));
  for (const name of baseTags) expect((await add(name)).status).toBe(200);
  expect((await add('imported-only')).status).toBe(200);
  importedBytes = new Uint8Array(await (await fetch(`http://127.0.0.1:${run.port}/api/export`)).arrayBuffer());
  expect(await run.stop()).toBe(0);
}, 60_000);
afterAll(async () => {
  // Of a round that failed halfway one may still run, and write in there.
  await Promise.all(runs.map((run) => run.stop()));
  await fs.rm(made, { recursive: true, force: true });
});

const json = async (run: Run, p: string, init: RequestInit = {}): Promise<{ status: number; body: unknown }> => {
  const res = await get(run.port, p, init);
  return { status: res.status, body: res.text ? JSON.parse(res.text) : null };
};
const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'x-finch-request': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** The import to send: the ledger with `imported-only` in it. */
function importBody(): { body: BodyInit; contentType: string } {
  const B = 'XfinchX';
  const part = (name: string, value: string | Uint8Array, filename?: string) => Buffer.concat([
    Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="${name}"${filename ? `; filename="${filename}"` : ''}\r\n\r\n`),
    Buffer.from(value), Buffer.from('\r\n'),
  ]);
  const body = Buffer.concat([part('confirmOverwrite', 'true'), part('file', importedBytes, 'x.finch'), Buffer.from(`--${B}--\r\n`)]);
  return { body: body as unknown as BodyInit, contentType: `multipart/form-data; boundary=${B}` };
}

async function round(kind: 'write' | 'backup' | 'import', signal: 'SIGKILL' | 'SIGTERM'): Promise<void> {
  const dir = await fs.mkdtemp(path.join(made, 'round-'));
  await fs.cp(ledger, dir, { recursive: true });
  const run = await start(dir);
  const before = (await json(run, '/api/state')).body as { transactions: unknown[] };
  const toImport = kind === 'import' ? importBody() : null;
  const acked = { tags: new Set<string>(), backups: new Set<string>() };
  let imports = 0;
  let stop = false;
  let n = 0;
  const workers = Array.from({ length: 4 }, async () => {
    while (!stop) {
      if (kind === 'write') {
        const name = `t-${signal}-${n++}`;
        const res = await json(run, '/api/mutate', post({ action: 'createTag', args: { name } })).catch(() => ({ status: 0, body: null }));
        if (res.status === 200) acked.tags.add(name);
      } else if (kind === 'backup') {
        const res = await json(run, '/api/backups', { method: 'POST', headers: { 'x-finch-request': '1', 'content-type': 'application/json' }, body: '{"force":true}' }).catch(() => ({ status: 0, body: null }));
        if (res.status === 200 && (res.body as { path?: string } | null)?.path) acked.backups.add((res.body as { path: string }).path);
      } else {
        const res = await json(run, '/api/import', { method: 'POST', headers: { 'x-finch-request': '1', 'content-type': toImport!.contentType }, body: toImport!.body }).catch(() => ({ status: 0, body: null }));
        if (res.status === 200) { imports++; acked.tags.clear(); }
      }
    }
  });
  await Bun.sleep(200 + Math.random() * 200);
  run.proc.kill(signal);
  const code = await run.proc.exited;
  stop = true;
  await Promise.all(workers);
  if (signal === 'SIGTERM') expect(code).toBe(0);

  const again = await start(dir);
  try {
    expect(existsSync(path.join(dir, 'finch.sqlite3'))).toBe(true);
    const info = (await json(again, '/api/db-info')).body as { audit: { problemCount: number } };
    expect(info.audit.problemCount).toBe(0);
    const state = (await json(again, '/api/state')).body as { transactions: unknown[]; tags: { name: string }[] };
    const names = new Set(state.tags.map((t) => t.name));
    // One ledger or the other, whole: the one before, or the one imported.
    expect(state.transactions.length).toBe(before.transactions.length);
    expect(baseTags.filter((name) => !names.has(name))).toEqual([]);
    if (imports > 0) expect(names.has('imported-only')).toBe(true);
    if (!names.has('imported-only')) expect([...acked.tags].filter((name) => !names.has(name))).toEqual([]);
    // The round did what it says it did: something was written, backed up or imported.
    if (kind === 'write') expect(acked.tags.size).toBeGreaterThan(0);
    if (kind === 'backup') expect(acked.backups.size).toBeGreaterThan(0);
    if (kind === 'import') expect(imports + (names.has('imported-only') ? 1 : 0)).toBeGreaterThan(0);
    if (kind === 'backup') {
      const listed = new Set(((await json(again, '/api/backups')).body as { backups: { path: string }[] }).backups.map((b) => b.path));
      expect([...acked.backups].filter((p) => !listed.has(p))).toEqual([]);
    }
  } finally {
    await again.stop();
  }
}

for (const signal of ['SIGKILL', 'SIGTERM'] as const) {
  for (const kind of ['write', 'backup', 'import'] as const) {
    test(`killed during a ${kind} (${signal}), it opens the ledger again without loss`, () => round(kind, signal), 60_000);
  }
}
