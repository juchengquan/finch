// Killed during a write, a backup or an import, the backend opens the ledger again
// without loss (#1070): a real kill -9 or stop signal, then a real restart.

import { afterAll, beforeAll, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildProgram, get, startProgram, type Run } from './program.fixtures';

let file: string;
/** A seeded ledger, made once by the program itself. */
let ledger: string;
let made: string;
beforeAll(async () => {
  file = buildProgram();
  made = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-crash-'));
  ledger = path.join(made, 'ledger');
  const run = await startProgram({ dir: ledger, file });
  expect(await run.stop()).toBe(0);
}, 60_000);
afterAll(async () => {
  await fs.rm(made, { recursive: true, force: true });
});

const dirs: string[] = [];
const temp = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'finch-crash-round-'));
  dirs.push(dir);
  return dir;
};
const json = async (run: Run, p: string, init: RequestInit = {}): Promise<{ status: number; body: unknown }> => {
  const res = await get(run.port, p, init);
  return { status: res.status, body: res.text ? JSON.parse(res.text) : null };
};
const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'x-finch-request': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** The ledger's own export, as an import to send. */
async function importBody(): Promise<{ body: Uint8Array; contentType: string }> {
  const dir = await temp();
  const run = await startProgram({ dir, file });
  const bytes = new Uint8Array(await (await fetch(`http://127.0.0.1:${run.port}/api/export`)).arrayBuffer());
  await run.stop();
  const B = 'XfinchX';
  const part = (name: string, value: string | Uint8Array, filename?: string) => Buffer.concat([
    Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="${name}"${filename ? `; filename="${filename}"` : ''}\r\n\r\n`),
    Buffer.from(value), Buffer.from('\r\n'),
  ]);
  const body = Buffer.concat([part('confirmOverwrite', 'true'), part('file', bytes, 'x.finch'), Buffer.from(`--${B}--\r\n`)]);
  return { body, contentType: `multipart/form-data; boundary=${B}` };
}

async function round(kind: 'write' | 'backup' | 'import', signal: 'SIGKILL' | 'SIGTERM'): Promise<void> {
  const dir = await temp();
  await fs.cp(ledger, dir, { recursive: true });
  const run = await startProgram({ dir, file });
  const before = (await json(run, '/api/state')).body as { transactions: unknown[] };
  const toImport = kind === 'import' ? await importBody() : null;
  const acked = { tags: new Set<string>(), backups: new Set<string>() };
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
        const res = await json(run, '/api/import', { method: 'POST', headers: { 'x-finch-request': '1', 'content-type': toImport!.contentType }, body: toImport!.body as unknown as BodyInit }).catch(() => ({ status: 0, body: null }));
        if (res.status === 200) acked.tags.clear();
      }
    }
  });
  await Bun.sleep(200 + Math.random() * 200);
  run.proc.kill(signal);
  const code = await run.proc.exited;
  stop = true;
  await Promise.all(workers);
  if (signal === 'SIGTERM') expect(code).toBe(0);

  const again = await startProgram({ dir, file });
  try {
    const info = (await json(again, '/api/db-info')).body as { audit: { problemCount: number } };
    expect(info.audit.problemCount).toBe(0);
    const state = (await json(again, '/api/state')).body as { transactions: unknown[]; tags: { name: string }[] };
    if (kind !== 'import') expect(state.transactions.length).toBe(before.transactions.length);
    const names = new Set(state.tags.map((t) => t.name));
    expect([...acked.tags].filter((name) => !names.has(name))).toEqual([]);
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
