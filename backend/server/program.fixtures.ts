// The backend program, built and run for the tests that need the real one: its
// lifecycle (main.test.ts), its recovery after a kill (crash.test.ts) and the comparison
// with Next.js (frontend/lib/api-both-servers.test.ts). Not a test file itself.

import { spawn, type Subprocess } from 'bun';
import { existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const BACKEND = path.join(import.meta.dir, '..');
export const REPO = path.join(BACKEND, '..');

/** Node, when there is one: the program runs on it in production. Bun otherwise. */
export function nodeCommand(): string {
  return Bun.which('node') ?? process.execPath;
}

/** Build the program, into backend/dist (which git ignores), and give its file. */
export function buildProgram(): string {
  const built = Bun.spawnSync([process.execPath, 'run', 'build'], { cwd: BACKEND, stdout: 'pipe', stderr: 'pipe' });
  const file = path.join(BACKEND, 'dist', 'main.js');
  if (built.exitCode !== 0 || !existsSync(file)) throw new Error(`building the backend failed:\n${built.stderr.toString()}${built.stdout.toString()}`);
  return file;
}

export interface Run {
  port: number;
  /** The ledger's folder. */
  dir: string;
  proc: Subprocess;
  /** Everything it has said, so far. */
  log(): string;
  /** Stops it, waiting up to `ms` for it to exit; gives its exit code, or null if it had to be killed. */
  stop(ms?: number): Promise<number | null>;
}

/** A port nobody listens on, right now. */
export async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

/** Starts the program on `dir`, and waits until it serves (or, for one that should not
 *  run, until it exits). */
export async function startProgram(opts: { dir: string; port?: number; env?: Record<string, string>; file?: string }): Promise<Run> {
  const file = opts.file ?? buildProgram();
  const port = opts.port ?? (await freePort());
  let said = '';
  const proc = spawn([nodeCommand(), file], {
    cwd: BACKEND,
    env: { ...process.env, FINCH_DB_DIR: opts.dir, FINCH_PORT: String(port), FINCH_FETCH_RATES: '0', ...opts.env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  for (const stream of [proc.stdout, proc.stderr]) {
    void (async () => {
      for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) said += new TextDecoder().decode(chunk);
    })();
  }
  const exited = proc.exited.then((code) => code);
  let code: number | null = null;
  void exited.then((c) => (code = c));
  // Ready once it listens AND the ledger is settled: open, or refused (a busy one exits).
  for (let end = Date.now() + 20_000; Date.now() < end; await Bun.sleep(25)) {
    if (code !== null) break;
    const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.json()).catch(() => null) as { ledger?: { state?: string } } | null;
    if (health?.ledger && health.ledger.state !== 'notOpen') break;
  }
  return {
    port,
    dir: opts.dir,
    proc,
    log: () => said,
    stop: async (ms = 10_000) => {
      if (proc.exitCode !== null) return proc.exitCode;
      proc.kill('SIGTERM');
      const code = await Promise.race([exited, Bun.sleep(ms).then(() => 'late' as const)]);
      if (code === 'late') {
        proc.kill('SIGKILL');
        await exited;
        return null;
      }
      return code;
    },
  };
}

/** What `path` answers, as text. */
export async function get(port: number, path: string, init: RequestInit = {}): Promise<{ status: number; headers: Headers; text: string }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
  return { status: res.status, headers: res.headers, text: await res.text() };
}
