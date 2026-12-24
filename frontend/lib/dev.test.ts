// `bun dev` (scripts/dev.ts): one command for two programs, which start, work and stop as one.
// The backend is the real one here; in the web app's place is a program that only says it runs,
// as only one `next dev` can run in this folder.
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Subprocess } from 'bun';
import { buildProgram, freePort, REPO } from '@/backend/server/program.fixtures';

const SCRIPT = join(REPO, 'frontend/scripts/dev.ts');
let program: string;
beforeAll(() => { program = buildProgram(); });

let root = '';
const running: Subprocess[] = [];
/** The programs it started: a test that fails may leave them, holding a port and a ledger. */
const children: number[] = [];
afterEach(async () => {
  for (const proc of running.splice(0)) { proc.kill('SIGKILL'); await proc.exited; }
  for (const pid of children.splice(0)) if (alive(pid)) process.kill(pid, 'SIGKILL');
  rmSync(root, { recursive: true, force: true });
});

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (what: () => boolean | Promise<boolean>, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(25)) if (await what()) return true;
  return false;
};

/** What `parent` has started and still runs: pid and command. */
const startedBy = (parent: number) => Bun.spawnSync(['ps', '-axo', 'pid=,ppid=,command=']).stdout.toString().split('\n')
  .map((line) => line.trim().split(/\s+/)).filter(([, ppid]) => Number(ppid) === parent)
  .map(([pid, , ...command]) => ({ pid: Number(pid), command }));

/** Starts it, and waits until the web app's stand-in runs, or it has ended. */
async function start({ backend = program, env = {}, build = 'return true;' }: { backend?: string; env?: Record<string, string>; build?: string } = {}) {
  const pidFile = join(root, 'ui.pid');
  const ui = `require('fs').writeFileSync(${JSON.stringify(pidFile)}, process.pid + ' ' + process.env.FINCH_PORT); process.on('SIGTERM', () => setTimeout(process.exit, 400, 0)); setInterval(() => {}, 1000);`;
  const code = `import { dev } from ${JSON.stringify(SCRIPT)};
    await dev({ ui: ['node', '-e', ${JSON.stringify(ui)}], program: ${JSON.stringify(backend)}, build: () => { ${build} }, watched: [${JSON.stringify(join(root, 'src'))}], data: ${JSON.stringify(join(root, 'ledger'))} });`;
  const given = await freePort();
  const proc = Bun.spawn([process.execPath, '-e', code], {
    cwd: root,
    // Nothing listens there: a request to this machine that went through a proxy would get no answer.
    env: { ...process.env, http_proxy: 'http://127.0.0.1:9', no_proxy: '', NO_PROXY: '', NODE_ENV: 'development', FINCH_PORT: String(given), FINCH_DB_DIR: '', FINCH_FETCH_RATES: '0', ...env },
    stdout: 'pipe', stderr: 'pipe',
  });
  running.push(proc);
  let said = '';
  for (const stream of [proc.stdout, proc.stderr]) void (async () => { for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) said += new TextDecoder().decode(chunk); })();
  await until(() => proc.exitCode !== null || (existsSync(pidFile) && readFileSync(pidFile, 'utf8').includes(' ')));
  children.push(...startedBy(proc.pid).map(({ pid }) => pid));
  // Never 0 for "none": a signal to 0 goes to this test run itself.
  const uiPid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').split(' ')[0]) : NaN;
  const port = uiPid ? Number(readFileSync(pidFile, 'utf8').split(' ')[1]) : given;
  const answers = () => fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.text(), () => null);
  // It listens before it opens its ledger, and `bun dev` waits only for the first.
  if (uiPid) await until(async () => !(await answers())?.includes('"notOpen"'));
  return { proc, given, port, uiPid, answers, said: () => said };
}
const fresh = () => { root = realpathSync(mkdtempSync(join(tmpdir(), 'finch-dev-'))); Bun.spawnSync(['mkdir', join(root, 'src')]); };
/** The ledger was closed, not dropped: its write-ahead log is folded in. */
const closed = () => existsSync(join(root, 'ledger/finch.sqlite3')) && !existsSync(join(root, 'ledger/finch.sqlite3-wal'));

test('on a fresh clone: makes the ledger’s folder, and starts the backend before the web app', async () => {
  fresh();
  const dev = await start();
  expect(existsSync(join(root, 'ledger/finch.sqlite3'))).toBe(true);
  expect(alive(dev.uiPid)).toBe(true);
  expect(JSON.parse((await dev.answers())!)).toMatchObject({ app: 'finch', ledger: { state: 'open' } });
  // The web app is told where to pass /api on to.
  expect(dev.port).toBe(dev.given);
}, 30_000);

test('a folder that FINCH_DB_DIR names has to be there: a mistyped one gets no ledger, and is said', async () => {
  fresh();
  const mistyped = join(root, 'legder');
  const dev = await start({ env: { FINCH_DB_DIR: mistyped } });
  expect(await dev.proc.exited).toBe(1);
  expect(dev.said()).toContain(`there is no ledger folder at ${mistyped}`);
  // Neither that one nor the usual one, and no web app.
  expect(['legder', 'ledger', 'ui.pid'].filter((name) => existsSync(join(root, name)))).toEqual([]);
  // One that is there is used.
  Bun.spawnSync(['mkdir', mistyped]);
  const named = await start({ env: { FINCH_DB_DIR: mistyped } });
  expect(JSON.parse((await named.answers())!)).toMatchObject({ ledger: { state: 'open' } });
  expect([existsSync(join(mistyped, 'finch.sqlite3')), existsSync(join(root, 'ledger'))]).toEqual([true, false]);
}, 30_000);

test('without FINCH_PORT: not a port that something has on every address', async () => {
  fresh();
  // Held here, or by whoever has it. On macOS 127.0.0.1:3001 can still be taken beside it.
  const holder = net.createServer();
  await new Promise<void>((done) => holder.once('error', () => done()).listen(3001, '::', done));
  try {
    const dev = await start({ env: { FINCH_PORT: '' } });
    expect(dev.port).toBeGreaterThan(3001);
    expect(JSON.parse((await dev.answers())!)).toMatchObject({ app: 'finch' });
  } finally {
    await new Promise((done) => holder.close(done));
  }
}, 30_000);

describe('stops both', () => {
  // Ctrl-C comes twice: from the terminal, and from the `bun run` above. The
  // second one while the first is still being seen to: the web app takes a moment to stop.
  for (const [what, signals] of [['Ctrl-C', ['SIGINT', 'SIGINT']], ['a signal', ['SIGTERM']], ['its terminal closing', ['SIGHUP']]] as [string, NodeJS.Signals[]][]) {
    test(`on ${what}, and closes the ledger`, async () => {
      fresh();
      const dev = await start();
      for (const signal of signals) { dev.proc.kill(signal); await Bun.sleep(100); }
      expect(await dev.proc.exited).toBe(0);
      expect([alive(dev.uiPid), await dev.answers(), closed()]).toEqual([false, null, true]);
    }, 30_000);
  }

  test('when the web app dies', async () => {
    fresh();
    const dev = await start();
    process.kill(dev.uiPid, 'SIGKILL');
    expect(await dev.proc.exited).toBe(1);
    expect([await dev.answers(), closed()]).toEqual([null, true]);
    expect(dev.said()).toContain('the web app ended, so the backend stops too');
  }, 30_000);

  test('when the backend dies', async () => {
    fresh();
    const dev = await start();
    const backend = startedBy(dev.proc.pid).filter(({ command }) => command.includes(program));
    expect(backend).toHaveLength(1);
    process.kill(backend[0].pid, 'SIGKILL');
    expect(await dev.proc.exited).toBe(1);
    expect(alive(dev.uiPid)).toBe(false);
    expect(dev.said()).toContain('the backend ended, so the web app stops too');
  }, 30_000);

  test('the backend, even when this is killed outright: it would hold the ledger', async () => {
    fresh();
    const dev = await start();
    dev.proc.kill('SIGKILL');
    await dev.proc.exited;
    expect(await until(async () => (await dev.answers()) === null)).toBe(true);
    expect(await until(closed)).toBe(true);
  }, 30_000);
});

test('a ledger that another finch has: nothing starts, and it says which and what to do', async () => {
  fresh();
  const first = await start();
  rmSync(join(root, 'ui.pid'));
  const second = await start();
  expect(await second.proc.exited).toBe(1);
  expect(second.said()).toContain('another program has this ledger open');
  expect(second.said()).toContain(`Its ledger was ${join(root, 'ledger')}; FINCH_DB_DIR=<folder> names another one`);
  expect(await until(() => existsSync(join(root, 'ui.pid')) ? !alive(Number(readFileSync(join(root, 'ui.pid'), 'utf8').split(' ')[0])) : true)).toBe(true);
  expect(alive(first.uiPid)).toBe(true);
}, 30_000);

describe('a change of the backend’s code', () => {
  /** A backend that says which build it is; the build takes its text from src/version. */
  const make = () => {
    fresh();
    writeFileSync(join(root, 'src/version'), 'one');
    const file = join(root, 'main.cjs');
    const source = "require('http').createServer((q, r) => r.end('VERSION')).listen(process.env.FINCH_PORT, '127.0.0.1');";
    const build = `const fs = require('fs'); const v = fs.readFileSync(${JSON.stringify(join(root, 'src/version'))}, 'utf8');
      if (v === 'broken') { console.error('does not build'); return false; }
      console.error('built');
      fs.writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(source)}.replace('VERSION', v)); return true;`;
    return { backend: file, build };
  };

  test('builds and starts it again, on the same port; the web app goes on', async () => {
    const dev = await start(make());
    expect(await dev.answers()).toBe('one');
    writeFileSync(join(root, 'src/version'), 'two');
    expect(await until(async () => (await dev.answers()) === 'two')).toBe(true);
    expect([alive(dev.uiPid), dev.proc.exitCode]).toEqual([true, null]);
  }, 30_000);

  test('that the program doesn’t contain, as of a test, leaves it running', async () => {
    const dev = await start(make());
    const [backend] = startedBy(dev.proc.pid).filter(({ command }) => command.includes(join(root, 'main.cjs')));
    writeFileSync(join(root, 'src/some.test.ts'), '');
    expect(await until(() => dev.said().split('built').length > 2)).toBe(true);
    await Bun.sleep(300);
    expect([alive(backend.pid), await dev.answers()]).toEqual([true, 'one']);
  }, 30_000);

  test('that doesn’t build leaves the last one running', async () => {
    const dev = await start(make());
    writeFileSync(join(root, 'src/version'), 'broken');
    expect(await until(() => dev.said().includes('does not build'))).toBe(true);
    expect([await dev.answers(), dev.proc.exitCode]).toEqual(['one', null]);
    writeFileSync(join(root, 'src/version'), 'three');
    expect(await until(async () => (await dev.answers()) === 'three')).toBe(true);
  }, 30_000);
});

describe('/api in next.config.ts', () => {
  const config = (env: Record<string, string>) => {
    const code = `const c = (await import(${JSON.stringify(join(REPO, 'frontend/next.config.ts'))})).default;
      console.log(JSON.stringify({ rewrites: await c.rewrites?.() ?? null, limits: c.experimental ?? null, basePath: c.basePath }));`;
    const { stdout } = Bun.spawnSync([process.execPath, '-e', code], { env: { PATH: process.env.PATH!, ...env } });
    return JSON.parse(stdout.toString());
  };

  test('is passed on in development, with uploads of any size the backend takes and no hurry', () => {
    expect(config({ NODE_ENV: 'development', FINCH_PORT: '3077' })).toEqual({
      rewrites: [{ source: '/api/:path*', destination: 'http://127.0.0.1:3077/api/:path*' }],
      limits: { proxyClientMaxBodySize: '55mb', proxyTimeout: 3_600_000 },
      basePath: '',
    });
  });

  test('is not in production, nor without `bun dev`: 3001 may be the finch in use', () => {
    expect(config({ NODE_ENV: 'production', FINCH_PORT: '3077' })).toEqual({ rewrites: null, limits: null, basePath: '/finch' });
    expect(config({ NODE_ENV: 'development' })).toEqual({ rewrites: null, limits: null, basePath: '' });
  });
});
