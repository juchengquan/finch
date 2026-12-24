// `bun dev`: the backend and the web app's development server, started and stopped as one.
//
//   bun dev [options of `next dev`]
//
// Without settings it works on frontend/.data, and makes that folder when it isn't there. One
// that FINCH_DB_DIR names must be there: the backend refuses it otherwise. The backend gets port 3001, or the next free one, unless
// FINCH_PORT names it. It is built and started again when its code changes, as the web app is
// by Next.js. It holds its ledger alone: another finch on the same one stops this from starting.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, watch } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const ROOT = path.join(import.meta.dir, '../..');
const BACKEND = path.join(ROOT, 'backend');
/** How long the web app may take to stop; the backend has a limit of its own. */
const UI_STOP_MS = 5000;
/** One Ctrl-C arrives twice: from the terminal, and passed on by the `bun run` above this.
 *  Only one that comes later than this means "now". */
const SAME_SIGNAL_MS = 1000;

interface Dev {
  /** What serves the pages. */
  ui: string[];
  /** The built backend, and what builds it: false when it can't, having said why. */
  program: string;
  build: () => boolean;
  /** The folders whose changes mean another build. */
  watched: string[];
  /** The ledger's folder when none is named: made when it isn't there. */
  data: string;
}

function buildBackend(): boolean {
  const { exitCode, stderr } = Bun.spawnSync([process.execPath, 'run', 'build'], { cwd: BACKEND, stdout: 'ignore', stderr: 'pipe' });
  if (exitCode !== 0) console.error(`bun dev: the backend doesn't build\n${stderr}`);
  return exitCode === 0;
}

const isFree = (port: number, host: string) => new Promise<boolean>((done) => {
  const server = net.createServer();
  // Another error is not about the port: a machine without IPv6 has no `::` to listen on.
  server.once('error', (err: NodeJS.ErrnoException) => done(err.code !== 'EADDRINUSE'));
  server.listen(port, host, () => server.close(() => done(true)));
});

/** The first port from 3001 on that nothing on this machine has: not on this machine's own
 *  address, and not on every address, whose traffic from here the backend would take. */
async function freePort(): Promise<number> {
  for (let port = 3001; port < 3100; port++) {
    if ((await isFree(port, '127.0.0.1')) && (await isFree(port, '::'))) return port;
  }
  throw new Error('no free port from 3001 to 3099 for the backend: name one with FINCH_PORT');
}

/** Whether the backend listens. Not asked with fetch: bun's goes through the proxy of http_proxy,
 *  even to this machine. */
const answers = (port: number) => new Promise<boolean>((done) => {
  const socket = net.connect({ port, host: '127.0.0.1' }).once('connect', () => { socket.destroy(); done(true); }).once('error', () => done(false));
});

/** Calls `ended` once, when `child` has ended or never started. */
function onEnd(child: ChildProcess, ended: (code: number | null) => void): void {
  child.once('exit', ended);
  child.once('error', (err) => {
    console.error(`bun dev: ${err.message}`);
    if (child.pid === undefined) ended(null);
  });
}

const exitOf = (child: ChildProcess) => new Promise<void>((done) => {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) done();
  else child.once('exit', () => done());
});

export async function dev({ ui, program, build, watched, data: own }: Dev): Promise<void> {
  const data = path.resolve(process.env.FINCH_DB_DIR || own);
  if (!process.env.FINCH_DB_DIR) mkdirSync(data, { recursive: true });
  const port = process.env.FINCH_PORT || String(await freePort());
  // Next.js reads the port in next.config.ts, to pass /api on.
  const env = { ...process.env, FINCH_DB_DIR: data, FINCH_PORT: port };
  if (!build()) process.exit(1);

  let backend: ChildProcess;
  let web: ChildProcess | undefined = undefined;
  let restarting = false;
  let stopping = false;
  let since = 0;

  const stop = async (code: number): Promise<void> => {
    if (stopping) return;
    stopping = true;
    since = Date.now();
    backend.stdin?.end();
    web?.kill('SIGTERM');
    const late = setTimeout(() => web?.kill('SIGKILL'), UI_STOP_MS);
    await Promise.all([exitOf(backend), web && exitOf(web)]);
    clearTimeout(late);
    process.exit(code);
  };

  const startBackend = () => {
    // A process group of its own: Ctrl-C reaches everything in the terminal's, and the backend
    // takes a second signal as "now". It stops when its stdin closes (stop-with-parent.mjs).
    const child = backend = spawn('node', ['--import', path.join(import.meta.dir, 'stop-with-parent.mjs'), program], {
      cwd: BACKEND, env, detached: true, stdio: ['pipe', 'inherit', 'inherit'],
    });
    onEnd(child, () => {
      if (restarting || stopping) return;
      console.error(`bun dev: the backend ended, so the web app stops too. Its ledger was ${data}; FINCH_DB_DIR=<folder> names another one.`);
      void stop(1);
    });
  };

  const asked = () => {
    if (!stopping) return void stop(0);
    if (Date.now() - since < SAME_SIGNAL_MS) return;
    backend.kill('SIGKILL');
    web?.kill('SIGKILL');
    process.exit(1);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, asked);
  startBackend();
  // The pages ask for the ledger at once, so the backend first.
  while (!stopping && !(await answers(Number(port)))) await Bun.sleep(50);
  if (stopping) return;

  web = spawn(ui[0], ui.slice(1), { cwd: path.join(import.meta.dir, '..'), env, stdio: 'inherit' });
  onEnd(web, (code) => {
    if (stopping) return;
    console.error('bun dev: the web app ended, so the backend stops too.');
    void stop(code || 1);
  });

  const again = async (): Promise<void> => {
    const before = readFileSync(program);
    // One that doesn't build leaves the last one running, and a test file changes nothing.
    if (stopping || !build() || before.equals(readFileSync(program))) return;
    restarting = true;
    backend.stdin?.end();
    await exitOf(backend);
    restarting = false;
    if (!stopping) startBackend();
  };
  let soon: ReturnType<typeof setTimeout> | undefined;
  let work = Promise.resolve();
  for (const folder of watched) {
    watch(folder, { recursive: true }, (_, file) => {
      if (!file || /(^|\/)(dist|node_modules|\.data)(\/|$)/.test(file)) return;
      clearTimeout(soon);
      soon = setTimeout(() => { work = work.then(again); }, 100);
    });
  }
}

if (import.meta.main) {
  await dev({
    ui: [path.join(ROOT, 'node_modules/.bin/next'), 'dev', ...process.argv.slice(2)],
    program: path.join(BACKEND, 'dist/main.js'),
    build: buildBackend,
    watched: [BACKEND, path.join(ROOT, 'shared')],
    data: path.join(import.meta.dir, '../.data'),
  });
}
