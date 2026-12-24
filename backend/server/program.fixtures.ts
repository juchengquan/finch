// The backend program, built and run for the tests that need the real one: its
// lifecycle (main.test.ts), its recovery after a kill (crash.test.ts), what it answers
// (answers.test.ts) and how it is reached (mounts.test.ts). Not a test file itself.

import { spawn, type Subprocess } from 'bun';
import { existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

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
export async function startProgram(opts: { dir: string; port?: number; env?: Record<string, string>; file?: string; cwd?: string; waitFor?: 'serving' | 'url' }): Promise<Run> {
  const file = opts.file ?? buildProgram();
  const port = opts.port ?? (await freePort());
  let said = '';
  const proc = spawn([nodeCommand(), file], {
    cwd: opts.cwd ?? BACKEND,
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
  // `url` stops at the first line, to be stopped while it works.
  for (let end = Date.now() + 20_000; Date.now() < end; await Bun.sleep(opts.waitFor === 'url' ? 5 : 25)) {
    if (code !== null) break;
    if (opts.waitFor === 'url' && said.includes(`http://127.0.0.1:${port}`)) break;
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

export interface RawAnswer {
  status: number;
  /** By lower-case name; one sent twice is joined with a comma. */
  headers: Record<string, string>;
  /** Unpacked, when it came compressed or in chunks. */
  body: Buffer;
}

/** Sends one request exactly as given, over a socket, and reads the one answer to it. `fetch`
 *  cleans the path, follows redirects and hides headers. `body` may be left unsent, with a
 *  Content-Length that promises one. */
export function raw(port: number, method: string, target: string, headers: Record<string, string> = {}, body: Uint8Array | string = ''): Promise<RawAnswer> {
  const bytes = Buffer.from(body as Uint8Array);
  const sent: Record<string, string> = { host: `127.0.0.1:${port}`, connection: 'close', ...(bytes.length > 0 ? { 'content-length': String(bytes.length) } : {}), ...headers };
  return new Promise((done, fail) => {
    let all = Buffer.alloc(0);
    let answered = false;
    const finish = () => {
      if (answered) return;
      const end = all.indexOf('\r\n\r\n');
      if (end < 0) throw new Error(`${method} ${target}: the connection closed without an answer`);
      answered = true;
      const [first, ...lines] = all.subarray(0, end).toString('latin1').split('\r\n');
      const got: Record<string, string> = {};
      for (const line of lines) {
        const name = line.slice(0, line.indexOf(':')).toLowerCase();
        const value = line.slice(line.indexOf(':') + 1).trim();
        got[name] = name in got ? `${got[name]}, ${value}` : value;
      }
      let rest: Buffer = all.subarray(end + 4);
      if (got['transfer-encoding'] === 'chunked') {
        const parts: Buffer[] = [];
        for (let at = 0; at < rest.length;) {
          const line = rest.indexOf('\r\n', at);
          const size = parseInt(rest.subarray(at, line).toString(), 16);
          if (!size) break;
          parts.push(rest.subarray(line + 2, line + 2 + size));
          at = line + 2 + size + 2;
        }
        rest = Buffer.concat(parts);
      }
      if (got['content-encoding'] === 'gzip' && rest.length > 0) rest = gunzipSync(rest);
      done({ status: Number(first.split(' ')[1]), headers: got, body: rest });
    };
    // A whole answer: the headers, and the body the length or the chunks say.
    const complete = (): boolean => {
      const end = all.indexOf('\r\n\r\n');
      if (end < 0) return false;
      const head = all.subarray(0, end).toString('latin1');
      const status = Number(head.split(' ')[1]);
      if (status === 204 || status === 304 || method === 'HEAD') return true;
      const length = /\r\ncontent-length: *(\d+)/i.exec(head);
      if (length) return all.length >= end + 4 + Number(length[1]);
      if (/\r\ntransfer-encoding: *chunked/i.test(head)) {
        let at = end + 4;
        for (;;) {
          const line = all.indexOf('\r\n', at);
          if (line < 0) return false;
          const size = parseInt(all.subarray(at, line).toString(), 16);
          if (Number.isNaN(size)) return false;
          if (!size) return true;
          at = line + 2 + size + 2;
        }
      }
      return false; // until the connection closes
    };
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(Buffer.concat([Buffer.from(`${method} ${target} HTTP/1.1\r\n${Object.entries(sent).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`), bytes]));
    });
    socket.setTimeout(20_000, () => socket.destroy(new Error(`${method} ${target}: no answer`)));
    socket.on('data', (d) => {
      all = Buffer.concat([all, d]);
      if (complete()) {
        socket.destroy();
        finish();
      }
    });
    socket.on('error', fail);
    socket.on('close', () => {
      try {
        finish();
      } catch (err) {
        fail(err);
      }
    });
  });
}
