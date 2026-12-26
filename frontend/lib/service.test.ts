// Installing finch's two programs, updating them, and going back (scripts/service/), on a Mac that
// is played (played-mac.fixtures.ts). After every step that changes something the power goes once.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { agentOf, installed, parse, render } from '../scripts/service/agents';
import { savedSince } from '../scripts/service/changes';
import { install, routeOn, ROUTE_OFF, sameFolder } from '../scripts/service/install';
import { keepSmall } from '../scripts/service/keep-log-small.mjs';
import { thisMac } from '../scripts/service/mac';
import { lock, readNote, writeNote } from '../scripts/service/note';
import { placesOf } from '../scripts/service/places';
import { copyFiles, putInPlace } from '../scripts/service/trial';
import { current, nodeFor } from '../scripts/service/versions';
import { parseArgs } from '../scripts/service';
import { NEW, NEWER, OLD, PlayedMac, PowerCut } from './played-mac.fixtures';

let m: PlayedMac;
beforeEach(() => { m = new PlayedMac(); });
afterEach(() => {
  const { wrong } = m;
  m.remove();
  expect(wrong).toEqual([]);
});
const HOME = '/Users/x';
const refused = async (run: Promise<unknown>): Promise<string> => run.then(() => { throw new Error('it did not refuse'); }, (err: Error) => err.message);
const kept = (dir: string) => readdirSync(dir).filter((n) => n.includes('.kept.')).sort();

describe('where everything is', () => {
  test('the real places', () => {
    const p = placesOf(HOME, { PATH: '/x' });
    expect([p.code, p.data, p.labels, p.ports]).toEqual([`${HOME}/.local/share/finch`, `${HOME}/Library/Application Support/finch`, { backend: 'local.finch-backend', web: 'local.finch' }, { backend: 3001, web: 3000 }]);
  });

  test('a try has a home, a name and ports of its own, or it is refused: never a part of the real ones', () => {
    const good = { FINCH_TRY_HOME: m.home, FINCH_TRY_NAME: 'local.finch-test-12', FINCH_TRY_PORTS: '3095,3096' };
    const p = placesOf(HOME, good);
    expect([p.home, p.labels, p.ports]).toEqual([m.home, { backend: 'local.finch-test-12-backend', web: 'local.finch-test-12' }, { backend: 3095, web: 3096 }]);
    for (const wrong of [
      { FINCH_TRY_HOME: undefined }, { FINCH_TRY_NAME: undefined }, { FINCH_TRY_PORTS: undefined },
      { FINCH_TRY_HOME: HOME }, { FINCH_TRY_HOME: process.env.HOME }, { FINCH_TRY_HOME: tmpdir() },
      { FINCH_TRY_NAME: 'local.finch' }, { FINCH_TRY_NAME: 'local.finch-test-' }, { FINCH_TRY_NAME: 'local.finch-test-1 x' },
      { FINCH_TRY_PORTS: '3000,3096' }, { FINCH_TRY_PORTS: '3095,3001' }, { FINCH_TRY_PORTS: '3095,3095' }, { FINCH_TRY_PORTS: '8443,3096' }, { FINCH_TRY_PORTS: '3095' },
    ]) expect(() => placesOf(HOME, { ...good, ...wrong })).toThrow('a try needs');
  });
});

test('arguments: what it knows, and nothing else', () => {
  expect(parseArgs(['install'])).toEqual({ do: 'install', asked: {} });
  expect(parseArgs(['install', '--switch', '--data', '/l'])).toEqual({ do: 'install', asked: { switch: true, data: '/l' } });
  expect(parseArgs(['update'])).toEqual({ do: 'update', halves: ['backend', 'web'] });
  expect(parseArgs(['update', 'web'])).toEqual({ do: 'update', halves: ['web'] });
  for (const wrong of [[], ['status'], ['update', 'both'], ['update', 'web', 'backend'], ['uninstall', 'x'], ['install', '/l'], ['install', '--data'], ['install', '--data', '--switch'], ['install', '--switch', '--back'], ['install', '--new', '--switch'], ['install', '--back', '--data', '/l']]) {
    expect(() => parseArgs(wrong)).toThrow('usage');
  }
});

describe('the agents’ files', () => {
  const p = placesOf('/Users/x&y <1>', {});
  const settings = { FINCH_ALLOWED_HOSTS: 'a&b.example', FINCH_FETCH_RATES: '0' };
  const [backend, web] = [agentOf(p, 'backend', '/l/__LABEL__', settings), agentOf(p, 'web', '/l/__LABEL__', settings)];

  test('are read back as they were written, whatever is in a name', () => {
    for (const a of [backend, web]) {
      expect(parse(render(a))).toEqual(a);
      expect(render(a).replaceAll('__LABEL__', '')).not.toMatch(/__[A-Z]+__|undefined/);
    }
  });

  test('start at login, come back after a crash with a pause, and have time to finish a save', () => {
    for (const text of [render(backend), render(web)]) {
      for (const key of ['RunAtLoad', 'KeepAlive']) expect(text).toMatch(new RegExp(`<key>${key}</key>\\s*<true/>`));
      expect(text).toMatch(/<key>ThrottleInterval<\/key>\s*<integer>10</);
      // The backend gives a save 25 s (STOP_LIMIT_MS in backend/server/main.ts).
      expect(text).toMatch(/<key>ExitTimeOut<\/key>\s*<integer>30</);
    }
  });

  test('run through the link of their half, with finch’s own Node; the settings are the backend’s', async () => {
    expect(backend.args).toEqual([`${p.code}/backend/node`, '--import', `${p.code}/backend/frontend/scripts/service/keep-log-small.mjs`, 'dist/main.js']);
    expect(backend.folder).toBe(`${p.code}/backend/backend`);
    expect(backend.env).toMatchObject({ ...settings, FINCH_DB_DIR: '/l/__LABEL__', FINCH_PORT: '3001', NODE_ENV: 'production' });
    expect(web.folder).toBe(`${p.code}/web/frontend`);
    expect(web.args.slice(3)).toEqual(['../node_modules/next/dist/bin/next', 'start', '-H', 'localhost', '-p', '3000']);
    // The same start as by hand: on localhost, by IPv4.
    const { scripts } = await Bun.file(join(import.meta.dir, '../package.json')).json();
    expect(scripts.start).toBe(`NODE_OPTIONS=${web.env.NODE_OPTIONS} next start -H localhost`);
    expect(Object.keys(web.env).filter((k) => /^FINCH_/.test(k))).toEqual(['FINCH_LOG']);
  });
});

test('changes since a copy: counted on one timeline, and otherwise not to be told', () => {
  const at = (count: number, instance = 'a') => ({ instance, count });
  expect([savedSince(at(5), at(5)), savedSince(at(5), at(8))]).toEqual([0, 3]);
  for (const [then, now] of [[at(5), at(5, 'b')], [at(5), at(4)], [null, at(5)], [at(5), null], [null, null]]) expect(savedSince(then, now)).toBeNull();
});

describe('one run at a time', () => {
  test('a second one is told since when; when the first ends, it can', () => {
    const release = lock(m.mac, m.p);
    expect(() => lock(m.mac, m.p)).toThrow(/another run is at it since \d\d:\d\d \(process \d+\). Nothing was changed/);
    release();
    lock(m.mac, m.p)();
    expect(readdirSync(m.p.code)).toEqual([]);
  });

  test('a lock left by one that was killed is taken over, also when its number is another’s now', () => {
    const left = (pid: number, born: string) => { mkdirSync(m.p.code, { recursive: true }); writeFileSync(join(m.p.code, 'lock'), JSON.stringify({ pid, born, since: '10:00' })); };
    left(4242, 'Mon 1');
    lock(m.mac, m.p)(); // nobody has the number
    left(4242, 'Mon 1');
    m.others.set(4242, 'Tue 2');
    lock(m.mac, m.p)(); // somebody else has it
    m.others.set(4242, 'Mon 1');
    left(4242, 'Mon 1');
    expect(() => lock(m.mac, m.p)).toThrow('process 4242');
    writeFileSync(join(m.p.code, 'lock'), 'half a l');
    lock(m.mac, m.p)();
  });
});

test('when a process began is the same whoever asks: in any language and time zone', () => {
  const mac = thisMac();
  const was = { LC_ALL: process.env.LC_ALL, LANG: process.env.LANG, TZ: process.env.TZ };
  const set = (env: Record<string, string | undefined>) => { for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  try {
    const seen = [{ LC_ALL: 'C', TZ: 'UTC' }, { LC_ALL: 'en_SG.UTF-8', TZ: 'Asia/Singapore' }, { LC_ALL: 'de_DE.UTF-8', TZ: 'America/New_York' }, { LC_ALL: undefined, LANG: undefined, TZ: undefined }].map((env) => { set(env); return mac.born(process.pid); });
    expect(seen[0]).toMatch(/\d\d:\d\d:\d\d \d{4}$/);
    expect(new Set(seen).size).toBe(1);
  } finally { set(was); }
});

test('a launchctl or a question that Ctrl-C killed as it began is asked again; a copy isn’t', async () => {
  const asked: string[] = [];
  let [kills, kickstart, there] = [0, 0, true];
  const mac = thisMac((argv) => {
    const what = argv[0] === '/bin/launchctl' ? argv[1] : basename(argv[0]);
    asked.push(what);
    if (what === 'bootout' && kills === 0) there = false;
    if (what === 'kickstart' && kickstart-- > 0) kills = 1;
    if (kills > 0) { kills--; return { ok: false, out: '', code: null }; }
    return what === 'print' && !there ? { ok: false, out: '', code: 113 } : { ok: true, out: '\tpid = 7\n', code: 0 };
  });
  kills = 2;
  expect([await mac.unload('x'), asked.splice(0)]).toEqual([true, ['bootout', 'bootout', 'bootout', 'print']]);
  kills = 1; there = true;
  expect([mac.pid('x'), asked.splice(0)]).toEqual([7, ['print', 'print']]);
  kickstart = 1;
  expect([await mac.restart('x', '/x.plist'), asked.splice(0)]).toEqual([true, ['print', 'kickstart', 'kickstart']]);
  kills = 1;
  expect(() => mac.copy('/a', '/b')).toThrow('copying /a failed');
  expect(asked).toEqual(['cp']);
});

describe('two programs for real', () => {
  const service = join(import.meta.dir, '../scripts/service');
  /** A program of its own, with `m`, this Mac, at hand, in a process group of its own. */
  const program = (code: string, env: Record<string, string> = {}) => Bun.spawn([process.execPath, '-e', `import { thisMac } from '${service}/mac'; import { lock } from '${service}/note'; const m = thisMac(); ${code}`], {
    env: { PATH: process.env.PATH!, HOME: m.home, ...env }, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit', detached: true,
  });
  const first = async (p: { stdout: ReadableStream<Uint8Array> }) => { const r = p.stdout.getReader(); const { value } = await r.read(); r.releaseLock(); return new TextDecoder().decode(value).trim(); };

  test('the lock: a second run from a shell with another language and time zone sees that the first is alive', async () => {
    const take = `try { lock(m, { code: ${JSON.stringify(m.home)} }); console.log('has it'); } catch (err) { console.log(err.message); }`;
    const one = program(`${take} for await (const _ of process.stdin);`, { LC_ALL: 'C', TZ: 'UTC' });
    expect(await first(one)).toBe('has it');
    const two = program(take, { LANG: 'en_SG.UTF-8', LC_ALL: 'en_SG.UTF-8', TZ: 'Asia/Singapore' });
    expect(await first(two)).toContain(`(process ${one.pid}). Nothing was changed`);
    one.kill('SIGKILL');
    await one.exited;
    expect(await first(program(take))).toBe('has it');
  });

  test('Ctrl-C reaches everything in its group: not what finch asks and copies with, only a build', async () => {
    const p = program(`process.on('SIGTERM', () => {}); console.log('on'); const run = (o) => m.run(['/bin/sh', '-c', 'sleep 1; echo whole'], o); const [a, b] = [run(), run({ stops: true })]; console.log(JSON.stringify([a, b]));`);
    expect(await first(p)).toBe('on');
    // SIGTERM for it: a shell's background jobs ignore SIGINT, and these tests can be one.
    // Not at once: in its first moment a command is in the group still. Killed there, a question is
    // asked again, and anything else is an error like any other.
    await Bun.sleep(300);
    // It ends by itself once the build was stopped.
    while (p.exitCode === null) { try { process.kill(-p.pid, 'SIGTERM'); } catch { break; } await Bun.sleep(100); }
    expect(JSON.parse(await first(p))).toEqual([{ ok: true, out: 'whole\n', code: 0 }, { ok: false, out: '', code: null }]);
  });

  test('a proxy in the settings gets nothing of what is asked of this machine, whatever its exceptions are', async () => {
    const got: string[] = [];
    const proxy = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req) => { got.push(req.url); return new Response('the proxy'); } });
    const finch = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async (req) => new Response(`${req.method} ${req.headers.get('x-a')} ${await req.text()}`, { status: 409 }) });
    try {
      const [to, url] = [`http://127.0.0.1:${proxy.port}`, `http://127.0.0.1:${finch.port}/api/state`];
      const settings: Record<string, string>[] = [{ http_proxy: to }, { HTTP_PROXY: to, HTTPS_PROXY: to, ALL_PROXY: to }, { http_proxy: to, all_proxy: to, no_proxy: 'x', NO_PROXY: 'x' }];
      for (const env of settings) {
        const p = program(`console.log(JSON.stringify([await m.ask('${url}'), await m.ask('${url}', { method: 'POST', headers: { 'x-a': 'b' }, body: 'two\\nlines' }), await m.ask('http://127.0.0.1:1/')]))`, env);
        expect(JSON.parse(await first(p))).toEqual([{ status: 409, text: 'GET null ' }, { status: 409, text: 'POST b two\nlines' }, null]);
      }
      expect(got).toEqual([]);
    } finally { proxy.stop(true); finch.stop(true); }
  });

  test('the old finch on a copy ends with whoever started it, also one that is killed outright', async () => {
    const [tree, seen] = [join(m.home, 'tree'), join(m.home, 'pid')];
    mkdirSync(tree);
    writeFileSync(join(tree, 'package.json'), JSON.stringify({ scripts: { start: `echo $$ > '${seen}'; exec sleep 60 #` } }));
    const p = program(`const { askOld } = await import('${service}/install'); console.log('on'); await askOld(m, { tree: ${JSON.stringify(tree)} }, 'x');`);
    const alive = () => { try { process.kill(Number(readFileSync(seen, 'utf8')), 0); return true; } catch { return false; } };
    while (!alive()) await Bun.sleep(20);
    p.kill('SIGKILL');
    for (let i = 0; i < 100 && alive(); i++) await Bun.sleep(50);
    expect(alive()).toBe(false);
  });
});

test('a command that was stopped, or gave no answer, is never taken for "there is none"', () => {
  const says = (code: number | null, out = '') => thisMac(() => ({ ok: code === 0, out, code }));
  for (const code of [null, 5, 1]) {
    const mac = says(code, 'what went wrong');
    for (const ask of [() => mac.loaded('x'), () => mac.pid('x'), () => mac.disabled('x'), () => mac.holders('/x')]) expect(ask).toThrow(/gave no answer/);
  }
  expect(() => says(null).born(1)).toThrow('ps gave no answer (it was stopped)');
  expect([says(113).loaded('x'), says(113).pid('x'), says(1).holders('/x'), says(1).born(1)]).toEqual([false, null, [], null]);
  expect([says(0, '\tpid = 12\n').pid('x'), says(0, '12\n13\n').holders('/x')]).toEqual([12, [12, 13]]);
});

describe('finch’s own Node', () => {
  const pin = (sha: string) => ({ version: '99.0.0', sha256: { [`${process.platform}-${process.arch}`]: sha } });
  test('not to be fetched, or not what was expected: said in a sentence, and nothing is left', async () => {
    const server = Bun.serve({ port: 0, fetch: (req) => (req.url.includes('v99.0.0') ? new Response('not a Node') : new Response('', { status: 404 })) });
    const from = `http://127.0.0.1:${server.port}`;
    const nothing = "and finch has none of its own yet. Nothing was changed: try again when there is a connection";
    try {
      expect(await refused(nodeFor(m.mac, m.p, pin('0'.repeat(64)), () => {}, from))).toBe(`Node 99.0.0 could not be fetched from nodejs.org (what came doesn't have the checksum in frontend/scripts/service/node.json), ${nothing}`);
      expect(await refused(nodeFor(m.mac, m.p, { ...pin('0'), version: '98.0.0' }, () => {}, from))).toContain('(it answered 404)');
      server.stop(true);
      expect(await refused(nodeFor(m.mac, m.p, pin('0'), () => {}, from))).toContain(nothing);
      expect(await refused(nodeFor(m.mac, m.p, { version: '1', sha256: {} }, () => {}, from))).toContain('there is no checksum for Node 1');
      expect(readdirSync(join(m.p.code, 'node'))).toEqual([]);
    } finally { server.stop(true); }
  });

  test('the one that is pinned has a whole checksum', () => {
    const { version, sha256 } = JSON.parse(readFileSync(join(import.meta.dir, '../scripts/service/node.json'), 'utf8')) as { version: string; sha256: Record<string, string> };
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(sha256['darwin-arm64']).toMatch(/^[0-9a-f]{64}$/);
  });
});

test('a log over its limit is copied and emptied where it is; one that isn’t this program’s is left alone', async () => {
  const log = join(m.home, 'x.log');
  writeFileSync(log, 'x'.repeat(50));
  expect(keepSmall(log, 10)).toBe(false); // this test's output goes elsewhere
  const script = `import { keepSmall } from ${JSON.stringify(join(import.meta.dir, '../scripts/service/keep-log-small.mjs'))}; console.log('before'); const did = [keepSmall(process.argv[1], 1000), keepSmall(process.argv[1], 10)]; console.log('after', did.join());`;
  const p = Bun.spawnSync(['/bin/sh', '-c', `exec "$0" -e '${script.replaceAll("'", `'\\''`)}' "$1" >> "$1"`, process.execPath, log]);
  expect(p.exitCode).toBe(0);
  expect([readFileSync(`${log}.1`, 'utf8'), readFileSync(log, 'utf8')]).toEqual([`${'x'.repeat(50)}before\n`, 'after false,true\n']);
});

test('two folders are the same only when every file is, byte for byte', () => {
  const [a, b] = ['a', 'b'].map((n) => join(m.home, n));
  const fill = (dir: string) => { rmSync(dir, { recursive: true, force: true }); mkdirSync(join(dir, 'in'), { recursive: true }); writeFileSync(join(dir, 'x'), '12'); writeFileSync(join(dir, 'in/y'), '34'); };
  fill(a);
  const after = (change: () => void) => { fill(b); change(); return sameFolder(a, b); };
  expect(after(() => {})).toBe(true);
  expect([after(() => writeFileSync(join(b, 'in/y'), '35')), after(() => rmSync(join(b, 'x'))), after(() => writeFileSync(join(b, 'z'), '')), after(() => writeFileSync(join(b, 'x'), '1'))]).toEqual([false, false, false, false]);
});

describe('installing', () => {
  test('both programs, on a ledger that is there; again, and nothing changes', async () => {
    m.ledger(m.p.data);
    expect(await m.do(OLD, 'install')).toContain(routeOn(m.p));
    expect([m.runs(), m.rows(m.p.data), m.mode(m.p.data)]).toEqual([{ backend: OLD, web: OLD }, ['a', 'b', 'c'], '700']);
    const before = m.programs.length;
    expect(await m.do(NEW, 'install')).toContain('Nothing was changed');
    expect([m.runs(), m.programs.length]).toEqual([{ backend: OLD, web: OLD }, before]);
  });

  test('what isn’t loaded is loaded; an agent’s file that is gone is written again, with the version there is', async () => {
    m.ledger(m.p.data);
    await m.do(OLD, 'install');
    await m.mac.unload(m.p.labels.web);
    await m.do(NEW, 'install');
    expect(m.runs()).toEqual({ backend: OLD, web: OLD });
    for (const half of ['web', 'backend'] as const) {
      await m.mac.unload(m.p.labels[half]);
      rmSync(join(m.p.agents, `${m.p.labels[half]}.plist`));
      await m.do(NEW, 'install');
      expect([m.runs(), m.rows(m.p.data)]).toEqual([{ backend: OLD, web: OLD }, ['a', 'b', 'c']]);
    }
  });

  test('no ledger: refused, unless a new one is asked for; and never over one that is there', async () => {
    const before = m.files();
    expect(await refused(m.do(OLD, 'install'))).toContain('there is no ledger in');
    expect(m.files().filter((f) => !f.includes('/.local'))).toEqual(before);
    await m.do(OLD, 'install', '--new');
    expect(m.rows(m.p.data)).toEqual(['sample']);
    await m.do(OLD, 'uninstall');
    expect(await refused(m.do(OLD, 'install', '--new'))).toContain('there is a ledger');
  });

  test('something on a port, an agent switched off, another program on the ledger, a full disk: refused before anything', async () => {
    m.ledger(m.p.data);
    const cases: [() => void, () => void, string][] = [
      [() => { m.strangers = [{ port: 3001 }]; }, () => { m.strangers = []; }, 'something else answers on port 3001'],
      [() => { m.strangers = [{ ledger: join(m.p.data, 'finch.sqlite3') }]; }, () => { m.strangers = []; }, 'another program has the ledger open (process 77)'],
      [() => { m.off = ['local.finch']; }, () => { m.off = []; }, 'local.finch is switched off: launchctl enable'],
      [() => { m.freeBytes = 1024 ** 3; }, () => { m.freeBytes = 100 * 1024 ** 3; }, 'a build needs 2.0 GB free, and there are 1.0 GB'],
    ];
    for (const [make, undo, says] of cases) {
      make();
      expect(await refused(m.do(OLD, 'install'))).toContain(says);
      undo();
      expect([m.agents.size, existsSync(m.p.agents)]).toEqual([0, false]);
    }
  });

  test('a version that doesn’t run: nothing is left installed', async () => {
    m.ledger(m.p.data);
    const files = () => m.files().filter((f) => f.startsWith(m.p.data));
    const before = files();
    for (const [ways, says] of [[{ dies: true }, 'it ends by itself right after its start'], [{ reads: '2020' }, "it won't open the ledger"], [{ webDies: true }, 'it ends by itself']] as const) {
      m.ways[OLD] = ways;
      const said = await refused(m.do(OLD, 'install'));
      expect(said).toContain("aaaaaaaa didn't pass on a copy of the ledger: ");
      expect(said).toContain(says);
      expect(said).toEndWith('Nothing was changed');
      expect([m.agents.size, existsSync(m.p.agents), files()]).toEqual([0, false, before]);
    }
    // And only once it is installed: its copy stays, and is named.
    m.ways[OLD] = { dies: 'live' };
    const said = await refused(m.do(OLD, 'install'));
    const [name] = kept(m.p.data);
    expect(said).toBe(`the backend: it ends by itself right after its start (where, is at the end of ${m.p.logs}/backend.log). Nothing is installed. Nothing had been saved since the copy from before, so that took the ledger's place again (${name})`);
    expect([m.agents.size, readdirSync(m.p.agents), m.rows(m.p.data)]).toEqual([0, [], ['a', 'b', 'c']]);
  });

  test('Ctrl-C once the version was tried: no agent is written', async () => {
    m.ledger(m.p.data);
    m.stops = true;
    expect(await refused(m.do(OLD, 'install'))).toBe('stopped. Nothing was changed');
    expect([m.agents.size, existsSync(m.p.agents), m.rows(m.p.data)]).toEqual([0, false, ['a', 'b', 'c']]);
  });

  test('a new ledger that a version began and then didn’t run: said, and the next install goes on with it', async () => {
    m.ways[NEW] = { webDies: 'live' };
    expect(await refused(m.do(NEW, 'install', '--new'))).toContain(`A new ledger was begun in ${m.p.data}: the next install goes on with it, without --new`);
    await m.do(OLD, 'install');
    expect(m.runs()).toEqual({ backend: OLD, web: OLD });
  });

  describe('a version that raises the ledger’s format, and whose web app then doesn’t run', () => {
    beforeEach(() => { m.ledger(m.p.data); m.ways[NEW] = { reads: '2031', raises: '2031', webDies: 'live' }; });
    const during = (how: () => void) => { let once = false; m.meanwhile = (_, what) => { if (what === 'load local.finch.plist' && !once) { once = true; how(); } }; };

    test('the ledger is again what it was, an older version can be installed, and no later update deletes the copy', async () => {
      const format = m.format(m.p.data);
      const said = await refused(m.do(NEW, 'install'));
      const [name] = kept(m.p.data);
      expect(name).toMatch(/^finch-2026-12-25T\d\d-\d\d-\d\dZ\.install\.kept\.sqlite3\.bak$/);
      expect(said).toContain(`Nothing had been saved since the copy from before, so that took the ledger's place again (${name})`);
      expect([m.format(m.p.data), m.rows(m.p.data), m.agents.size]).toEqual([format, ['a', 'b', 'c'], 0]);
      await m.do(OLD, 'install');
      expect([m.runs(), m.serving().map((x) => x.state)]).toEqual([{ backend: OLD, web: OLD }, ['open']]);
      for (const c of 'defgh') await m.do(c.repeat(40), 'update');
      expect(kept(m.p.data)).toContain(name);
    });

    for (const [what, how, says] of [
      ['one change saved', () => m.save('saved'), '1 change was made since'],
      ['another ledger imported', () => m.replace(), "it can't be told whether something was saved since"],
    ] as const) {
      test(`${what} meanwhile: nothing is put back, and it doesn’t say that the ledger is as it was`, async () => {
        during(how);
        const said = await refused(m.do(NEW, 'install'));
        expect(said).toContain(`The copy of the ledger from before was not put back: ${says}. The ledger is as this version left it, and an older one may not open it any more. The copy is ${kept(m.p.data)[0]}`);
        expect(m.format(m.p.data)).toBe('2031');
        if (what === 'one change saved') expect(m.rows(m.p.data)).toEqual(['a', 'b', 'c', 'saved']);
      });
    }

    test('a program that still has the ledger open, or a copy that can’t be put back: it says so, and names the copy', async () => {
      during(() => { m.strangers = [{ ledger: join(m.p.data, 'finch.sqlite3') }]; });
      expect(await refused(m.do(NEW, 'install'))).toContain('was not put back: the ledger is still open (process 77)');
      expect(m.format(m.p.data)).toBe('2031');
      m.strangers = [];
      m.ways[NEW] = { reads: '2032', raises: '2032', webDies: 'live' };
      m.broken = 'replace finch.sqlite3';
      expect(await refused(m.do(NEW, 'install'))).toContain('was not put back: replace finch.sqlite3 failed');
      expect(m.rows(m.p.data)).toEqual(['a', 'b', 'c']);
    });

    test('the power goes at any step: the ledger has every row, and a copy from before it was changed is there', async () => {
      let cuts = 0;
      for (let at = 1; ; at++) {
        const x = new PlayedMac();
        try {
          x.ledger(x.p.data);
          const format = x.format(x.p.data);
          x.ways[NEW] = m.ways[NEW];
          x.cutAt = at;
          await x.do(NEW, 'install').catch(() => {});
          if (!x.dead) break;
          cuts++;
          expect([at, x.rows(x.p.data)]).toEqual([at, ['a', 'b', 'c']]);
          if (x.format(x.p.data) !== format) expect([at, kept(x.p.data).length]).toEqual([at, 1]);
          // What was cut off in the copying goes with the next install.
          mkdirSync(x.p.agents, { recursive: true });
          x.login();
          await x.do(OLD, 'uninstall');
          await x.do(OLD, 'install').catch(() => {});
          expect([at, readdirSync(x.p.data).filter((n) => n.includes('partial')), x.rows(x.p.data), x.wrong]).toEqual([at, [], ['a', 'b', 'c'], []]);
        } finally { x.remove(); }
      }
      expect(cuts).toBeGreaterThan(15);
    });
  });

  test('the version of one that is installed is gone: built and tried again, with the settings that were there', async () => {
    m.ledger(m.p.data);
    await m.do(OLD, 'install');
    writeFileSync(join(m.p.agents, 'local.finch-backend.plist'), render(agentOf(m.p, 'backend', m.p.data, { FINCH_ALLOWED_HOSTS: 'secret.example' })));
    rmSync(join(m.p.agents, 'local.finch.plist'));
    rmSync(join(m.p.code, 'versions'), { recursive: true });
    expect(await refused(m.do(NEW, 'install'))).toMatch(/another program has the ledger open \(process \d+\): stop it first, with bun run service:uninstall if it is finch's own/);
    await m.mac.unload(m.p.labels.backend);
    m.ways[NEW] = { webDies: 'live' };
    expect(await refused(m.do(NEW, 'install'))).toContain('Nothing is installed');
    await m.do(OLD, 'install');
    expect([m.runs(), m.rows(m.p.data), installed(m.p)]).toMatchObject([{ backend: OLD, web: OLD }, ['a', 'b', 'c'], { settings: { FINCH_ALLOWED_HOSTS: 'secret.example' } }]);
  });

  test('a ledger whose last changes are only in its -wal: they are in the copy, and gone with the one it replaces', async () => {
    const live = join(m.home, 'live'); const [dir, trial] = ['ledger', 'trial'].map((n) => join(m.home, n));
    for (const d of [live, dir, trial]) mkdirSync(d);
    /** A ledger as a program leaves it that was killed. */
    const killed = (word: string) => {
      const db = new Database(join(live, word));
      db.run('PRAGMA journal_mode = WAL'); db.run('PRAGMA wal_autocheckpoint = 0'); db.run('CREATE TABLE t (x)'); db.run('INSERT INTO t VALUES (?)', [word]);
      for (const end of ['', '-wal']) copyFileSync(join(live, word) + end, join(dir, `finch.sqlite3${end}`));
      db.close();
    };
    const read = () => { const db = new Database(ledger); try { return db.query('SELECT x FROM t').all(); } finally { db.close(); } };
    const ledger = join(dir, 'finch.sqlite3');
    killed('before');
    const name = (await copyFiles(m.mac, ledger, trial)).keep();
    killed('after');
    await putInPlace(m.mac, join(dir, name), ledger);
    expect(readdirSync(dir).sort()).toEqual([name, 'finch.sqlite3']);
    expect(read()).toEqual([{ x: 'before' }]);
    writeFileSync(ledger, 'not a ledger');
    expect(await refused(copyFiles(m.mac, ledger, trial))).toBe("the ledger can't be read. Nothing was changed");
  });

  test('an agent’s file that isn’t finch’s is left alone by every command', async () => {
    mkdirSync(m.p.agents, { recursive: true });
    writeFileSync(join(m.p.agents, 'local.finch.plist'), '<plist>mine</plist>');
    for (const args of [['install'], ['install', '--switch'], ['install', '--back'], ['uninstall']]) expect(await refused(m.do(OLD, ...args))).toMatch(/isn't one that finch wrote|nothing to go back to/);
    expect(await refused(m.do(OLD, 'update'))).toContain("isn't installed");
    expect(readFileSync(join(m.p.agents, 'local.finch.plist'), 'utf8')).toBe('<plist>mine</plist>');
  });

  test('uninstall takes both agents away, and leaves the ledger', async () => {
    await m.withTwo();
    const said = await m.do(NEW, 'uninstall');
    expect(said).toContain('~/Library/Application Support/finch');
    expect(said).not.toContain('setting');
    expect([m.agents.size, readdirSync(m.p.agents), m.rows(m.p.data)]).toEqual([0, [], ['a', 'b', 'c']]);
  });
});

describe('install after an uninstall', () => {
  const data = () => join(m.home, 'my-ledger');
  beforeEach(async () => {
    m.ledger(data());
    m.env = { FINCH_ALLOWED_HOSTS: 'secret.example', FINCH_FETCH_RATES: '0' };
    await m.do(OLD, 'install', '--data', data());
    m.env = {};
    const said = await m.do(OLD, 'uninstall');
    expect(said).toContain('The next bun run service:install goes on with that ledger and with the settings FINCH_ALLOWED_HOSTS, FINCH_FETCH_RATES');
    expect(said).not.toContain('secret.example');
  });
  const has = () => { const t = installed(m.p); return t.kind === 'two' ? [t.data, t.settings] : t.kind; };

  test('goes on with the ledger’s folder and the settings, and says so, by name', async () => {
    const said = await m.do(NEW, 'install');
    expect(said).toContain('Going on from the finch that was installed before: the ledger in ~/my-ledger, and its settings FINCH_ALLOWED_HOSTS, FINCH_FETCH_RATES');
    expect(said).not.toContain('secret.example');
    expect(has()).toEqual([data(), { FINCH_ALLOWED_HOSTS: 'secret.example', FINCH_FETCH_RATES: '0' }]);
  });

  test('what is asked for wins: another folder, another value, and an empty one takes a setting out', async () => {
    m.ledger(join(m.home, 'other'), ['x']);
    m.env = { FINCH_ALLOWED_HOSTS: 'new.example', FINCH_FETCH_RATES: '' };
    const said = await m.do(NEW, 'install', '--data', join(m.home, 'other'));
    expect(said).toContain('the ledger in ~/other\n');
    expect([has(), m.rows(m.serving()[0].data!)]).toEqual([[join(m.home, 'other'), { FINCH_ALLOWED_HOSTS: 'new.example' }], ['x']]);
  });

  test('a new ledger isn’t going on from the old one: only the settings are kept, and it says which', async () => {
    rmSync(data(), { recursive: true });
    const said = await m.do(NEW, 'install', '--new');
    expect(said).not.toContain('Going on from');
    expect(said).toContain('The settings of the finch that was installed before are kept: FINCH_ALLOWED_HOSTS, FINCH_FETCH_RATES\n');
    expect(said).not.toContain('secret.example');
    expect([has(), m.rows(m.serving()[0].data!)]).toEqual([[data(), { FINCH_ALLOWED_HOSTS: 'secret.example', FINCH_FETCH_RATES: '0' }], ['sample']]);
    // Without settings there is nothing to say of the one before.
    await m.do(NEW, 'uninstall');
    rmSync(data(), { recursive: true });
    m.env = { FINCH_ALLOWED_HOSTS: '', FINCH_FETCH_RATES: '' };
    expect(await m.do(NEW, 'install', '--new')).not.toContain('installed before');
  });

  test('no ledger there any more: refused, and the usual folder isn’t taken instead', async () => {
    m.ledger(m.p.data, ['another']);
    rmSync(data(), { recursive: true });
    expect(await refused(m.do(NEW, 'install'))).toContain(`there is no ledger in ${data()}`);
    expect(m.agents.size).toBe(0);
  });

  test('installed, and other settings are given: which ones, and how to change them', async () => {
    m.env = {};
    await m.do(NEW, 'install');
    m.env = { FINCH_ALLOWED_HOSTS: 'other.example', FINCH_FETCH_RATES: '0', FINCH_NEW: '1' };
    const said = await m.do(NEW, 'install');
    expect(said).toBe('Both programs are installed and run, and not with what was given for FINCH_ALLOWED_HOSTS, FINCH_NEW. To change that: bun run service:uninstall, then bun run service:install with it. Nothing was changed');
    await m.do(NEW, 'uninstall');
    await m.do(NEW, 'install');
    expect(has()).toEqual([data(), { ...m.env }]);
  });

  test('when only the web app’s file was left, the settings aren’t lost', async () => {
    await m.do(NEW, 'install');
    await m.mac.unload(m.p.labels.backend);
    rmSync(join(m.p.agents, 'local.finch-backend.plist'));
    await m.do(NEW, 'uninstall');
    await m.do(NEW, 'install');
    expect(has()).toEqual([data(), { FINCH_ALLOWED_HOSTS: 'secret.example', FINCH_FETCH_RATES: '0' }]);
  });
});

describe('install after an uninstall of the finch from before the split', () => {
  beforeEach(async () => {
    m.withSingle({ FINCH_ALLOWED_HOSTS: 'secret.example' });
    const said = await m.do(NEW, 'uninstall');
    expect(said).toContain('The ledger stays in ~/code/finch/frontend/.data');
    expect(said).not.toContain('The next bun run service:install goes on');
  });

  test('refused: only --switch makes two programs of it, and it says where the ledger is and what can be done', async () => {
    const files = m.files();
    const said = await refused(m.do(NEW, 'install'));
    expect(said).toStartWith("the finch that was uninstalled here was one program, from before the split. Its ledger is in ~/code/finch/frontend/.data, and only --switch makes two programs of that one and moves its ledger.");
    expect(said).toContain(`from ~/code/finch-live/frontend: bun run service:install --data '${m.oldData}'. Then here: bun run service:install --switch.`);
    expect(said).not.toContain('secret.example');
    expect([m.files().filter((f) => !f.includes('/.local/share/finch')), m.agents.size]).toEqual([files.filter((f) => !f.includes('/.local/share/finch')), 0]);
    // Started afresh only when that is asked for, and then in the usual folder.
    await m.do(NEW, 'install', '--new');
    expect(m.rows(m.serving()[0].data!)).toEqual(['sample']);
    expect([m.serving()[0].data, m.rows(m.oldData)]).toEqual([m.p.data, ['a', 'b', 'c']]);
  });

  test('a ledger in the usual folder isn’t quietly taken instead', async () => {
    m.ledger(m.p.data, ['another']);
    expect(await refused(m.do(NEW, 'install'))).toContain('only --switch');
  });

  test('its own way: installed again as it was, and then --switch, which can go back', async () => {
    m.withSingle();
    await m.do(NEW, 'install', '--switch');
    expect([m.runs(), m.rows(m.p.data)]).toEqual([{ backend: NEW, web: NEW }, ['a', 'b', 'c']]);
    await m.do(NEW, 'install', '--back');
    expect(m.runs().web).toBe('single');
  });

  test('--data with that folder, and that install fails: the next one goes on with it', async () => {
    m.ways[NEW] = { webDies: 'live' };
    expect(await refused(m.do(NEW, 'install', '--data', m.oldData))).toContain('Nothing is installed');
    await m.do(OLD, 'install');
    expect([m.runs(), m.rows(m.serving()[0].data!)]).toEqual([{ backend: OLD, web: OLD }, ['a', 'b', 'c']]);
  });

  test('--data with that folder goes on with it, with its settings; and from then on it is as with any other', async () => {
    const said = await m.do(NEW, 'install', '--data', m.oldData);
    expect(said).toContain('the ledger in ~/code/finch/frontend/.data, and its settings FINCH_ALLOWED_HOSTS');
    expect([m.runs(), m.rows(m.serving()[0].data!)]).toEqual([{ backend: NEW, web: NEW }, ['a', 'b', 'c']]);
    await m.do(NEW, 'uninstall');
    await m.do(NEW, 'install');
    expect(installed(m.p)).toMatchObject({ kind: 'two', data: m.oldData, settings: { FINCH_ALLOWED_HOSTS: 'secret.example' } });
  });
});

test('a first install that failed and was cut off while it cleared up: the next ones name the copy, until one is well', async () => {
  let cuts = 0;
  for (let at = 0; ; at++) {
    const x = new PlayedMac();
    try {
      x.ledger(x.p.data);
      x.ways[NEW] = { webDies: 'live' };
      let failed = false;
      x.meanwhile = (step, what) => { if (what === 'load local.finch.plist') { failed = true; x.cutAt = step + 1 + at; } };
      await x.do(NEW, 'install').catch(() => {});
      expect(failed).toBe(true);
      if (!x.dead) break;
      cuts++;
      x.meanwhile = () => {};
      x.login();
      const [name] = kept(x.p.data);
      for (let time = 0; time < 2; time++) {
        await x.do(NEW, 'install').catch(() => {});
        expect([at, x.said.join()]).toEqual([at, expect.stringContaining(`The ledger from before it is kept as ~/Library/Application Support/finch/${name}`)]);
      }
      x.ways[NEW] = {};
      await x.do(NEW, 'uninstall'); // what it says to do
      await x.do(NEW, 'install');
      expect(readNote(x.p).kept).toBeNull();
      await x.do(NEW, 'install');
      expect(x.said.join()).not.toContain('is kept as');
    } finally { x.remove(); }
  }
  expect(cuts).toBeGreaterThan(5);
});

test('an install cut off once its agents were written, and then well: the copy is named once', async () => {
  m.ledger(m.p.data);
  m.meanwhile = (step, what) => { if (what === 'load local.finch.plist') m.cutAt = step; };
  await expect(m.do(NEW, 'install')).rejects.toThrow(PowerCut);
  m.meanwhile = () => {};
  m.login();
  expect(await m.do(NEW, 'install')).toContain(`is kept as ~/Library/Application Support/finch/${kept(m.p.data)[0]}`);
  expect(await m.do(NEW, 'install')).not.toContain('is kept as');
});

describe('a program that doesn’t stop', () => {
  const files = () => readdirSync(m.p.agents).sort();
  const BOTH = ['local.finch-backend.plist', 'local.finch.plist'];

  test('after a first install that failed: nothing is removed or put back under it', async () => {
    m.ledger(m.p.data);
    m.ways[NEW] = { webDies: 'live', raises: '2031', reads: '2031' };
    m.stays = [m.p.labels.backend];
    const said = await refused(m.do(NEW, 'install'));
    expect(said).toContain("and the backend doesn't stop. AND FINCH DOESN'T RUN: the web app: it ends by itself");
    expect([files(), m.runs().backend, m.format(m.p.data), readNote(m.p).kept]).toEqual([BOTH, NEW, '2031', join(m.p.data, kept(m.p.data)[0])]);
  });

  test('at an install over what is left of one: refused', async () => {
    await m.withTwo();
    await m.mac.unload(m.p.labels.backend);
    rmSync(join(m.p.agents, BOTH[0]));
    rmSync(join(m.p.code, 'backend'));
    m.stays = [m.p.labels.web];
    expect(await refused(m.do(NEW, 'install'))).toStartWith("the web app doesn't stop. ");
    expect([m.runs().web, current(m.p, 'web')?.commit]).toEqual([OLD, OLD]);
  });

  test('at an uninstall: both agents stay, and run', async () => {
    await m.withTwo();
    m.stays = [m.p.labels.backend];
    expect(await refused(m.do(NEW, 'uninstall'))).toBe("the backend doesn't stop. The two programs run.");
    expect([files(), m.runs()]).toEqual([BOTH, { backend: OLD, web: OLD }]);
  });

  test('the old finch, at a --switch: it goes on, and nothing is left unfinished', async () => {
    m.withSingle();
    m.stays = ['local.finch'];
    expect(await refused(m.do(NEW, 'install', '--switch'))).toBe("the old finch doesn't stop. The finch from before runs again, with the same totals");
    expect([m.runs(), readNote(m.p).unfinished, existsSync(m.p.data)]).toEqual([{ backend: null, web: 'single' }, null, false]);
  });
});

test('nothing beside a ledger is deleted for its name: a stranger’s .before and .partial stay, after a good run and a refused one', async () => {
  for (const ways of [{}, { dies: true }, { webDies: 'live' }] as const) {
    for (const single of [false, true]) {
      const x = new PlayedMac();
      try {
        if (single) x.withSingle(); else x.ledger(x.p.data);
        x.ways[NEW] = ways;
        const theirs = [x.p.data, x.oldData].flatMap((dir) => [`${dir}.partial`, `${dir}.before`]);
        for (const f of theirs) { mkdirSync(f, { recursive: true }); writeFileSync(join(f, 'x'), 'theirs'); }
        const [dir] = single ? [x.oldData] : [x.p.data];
        for (const n of ['finch.sqlite3.before', 'finch.sqlite3.partial']) writeFileSync(join(dir, n), 'theirs');
        const good = await x.do(NEW, 'install', ...(single ? ['--switch'] : [])).then(() => true, () => false);
        expect(good).toBe(Object.keys(ways).length === 0);
        if (good && single) await x.do(NEW, 'install', '--back');
        for (const n of ['finch.sqlite3.before', 'finch.sqlite3.partial']) expect(readFileSync(join(dir, n), 'utf8')).toBe('theirs');
        for (const f of theirs) expect(readFileSync(join(f, 'x'), 'utf8')).toBe('theirs');
      } finally { x.remove(); }
    }
  }
});

test('the copy of a ledger that a killed run left goes at the next command, whatever that is', async () => {
  await m.do(OLD, 'install', '--new');
  mkdirSync(join(m.p.code, 'trial-1'));
  writeFileSync(join(m.p.code, 'trial-1/finch.sqlite3'), 'x');
  expect(await m.do(OLD, 'install')).toContain('Nothing was changed');
  expect(readdirSync(m.p.code).filter((n) => n.startsWith('trial-'))).toEqual([]);
});

test('uninstall is refused while something is unfinished, and the command it names brings that to an end', async () => {
  for (const [args, cutBefore, goOn] of [
    [['update'], 'restart local.finch-backend', ['update']],
    [['install', '--switch'], 'write local.finch.plist', ['install', '--switch']],
    [['install', '--switch'], 'rename .data', ['install', '--switch']],
    [['install', '--back'], 'remove local.finch-backend.plist', ['install', '--back']],
  ] as const) {
    const x = new PlayedMac();
    try {
      if (args[0] === 'update') await x.withTwo(); else x.withSingle();
      if (args[1] === '--back') await x.do(NEW, 'install', '--switch');
      x.meanwhile = (step, what) => { if (what === cutBefore) x.cutAt = step; };
      await expect(x.do(NEW, ...args)).rejects.toThrow(PowerCut);
      x.meanwhile = () => {};
      x.login();
      const agents = readdirSync(x.p.agents);
      expect(await refused(x.do(NEW, 'uninstall'))).toContain(`was cut off. First bring it to its end: bun run service:${goOn.join(' ')}${goOn[1] === '--switch' ? ' (or --back, to undo it)' : ''}. Nothing was changed`);
      expect(readdirSync(x.p.agents)).toEqual(agents);
      await x.do(NEW, ...goOn).catch(() => {}); // an update that was cut halfway goes back, and says so
      await x.do(NEW, 'uninstall');
      expect([x.agents.size, x.wrong]).toEqual([0, []]);
    } finally { x.remove(); }
  }
});

describe('an update', () => {
  beforeEach(async () => { await m.withTwo(); });

  test('of both: the new version runs, the one before is kept, and a copy that can be told from the owner’s', async () => {
    const said = await m.do(NEW, 'update');
    expect(said).toContain('Done: the backend and the web app now run bbbbbbbb (before: aaaaaaaa)');
    expect([m.runs(), m.rows(m.p.data)]).toEqual([{ backend: NEW, web: NEW }, ['a', 'b', 'c']]);
    expect(kept(m.p.data)).toEqual([expect.stringMatching(/^finch-.*\.update\.kept\.finch\.bak$/)]);
    expect(readNote(m.p)).toMatchObject({ unfinished: null, needed: [] });
    // Nothing of the try is left, and what holds the ledger is for this user only.
    expect(readdirSync(m.p.code).sort()).toEqual(['backend', 'note.json', 'versions', 'web']);
    expect(m.mode(m.p.code)).toBe('700');
  });

  test('of one half: the other goes on, the very same process', async () => {
    for (const [half, other] of [['backend', 'web'], ['web', 'backend']] as const) {
      const pid = m.agents.get(m.p.labels[other])!.pid;
      await m.do(NEW, 'update', half);
      expect([m.runs()[half], m.agents.get(m.p.labels[other])!.pid]).toEqual([NEW, pid]);
    }
    expect(m.runs()).toEqual({ backend: NEW, web: NEW });
    expect(await m.do(NEW, 'update')).toContain('already run bbbbbbbb. Nothing was changed');
  });

  test('versions no half runs any more, nor ran before, go; no copy does', async () => {
    await m.do(NEW, 'update');
    await m.do(NEWER, 'update', 'web');
    expect(readdirSync(join(m.p.code, 'versions'))).toHaveLength(3); // both halves' before
    await m.do(NEWER, 'update', 'backend');
    expect(readdirSync(join(m.p.code, 'versions'))).toHaveLength(2);
    expect([m.runs(), kept(m.p.data).length]).toEqual([{ backend: NEWER, web: NEWER }, 2]);
  });

  test('a version whose halves need each other is refused for one, and goes for both', async () => {
    m.ways[NEW] = { api: 2 };
    const pids = [...m.agents.values()].map((x) => x!.pid);
    for (const half of ['backend', 'web']) expect(await refused(m.do(NEW, 'update', half))).toContain('this version needs both halves');
    expect([...m.agents.values()].map((x) => x!.pid)).toEqual(pids);
    await m.do(NEW, 'update');
    expect(m.runs()).toEqual({ backend: NEW, web: NEW });
  });

  for (const [what, ways, says] of [
    ['ends right away', { dies: true }, 'it ends by itself right after its start'],
    ['never answers', { silent: true }, "it doesn't answer, or not with the ledger open"],
    ['misreads the ledger', { loses: true }, "it doesn't add the ledger up to the same totals"],
    ['finds new problems in it', { problems: 2 }, 'it finds 2 more problems in the ledger'],
    ['can’t open it', { reads: '2020' }, "it won't open the ledger (error.ledgerRefused.needsNewerApp)"],
    ['takes no saves', { deaf: true }, "it doesn't take saves"],
    ['has a web app that ends', { webDies: true }, 'the web app of bbbbbbbb didn\'t pass beside the one that runs: it ends by itself'],
  ] as const) {
    test(`a version that ${what} is found out beside the one that runs, which never stops`, async () => {
      const pids = [...m.agents.values()].map((x) => x!.pid);
      m.ways[NEW] = ways;
      const said = await refused(m.do(NEW, 'update'));
      expect(said).toContain(says);
      expect(said).toContain('Nothing was changed');
      expect([[...m.agents.values()].map((x) => x!.pid), m.runs()]).toEqual([pids, { backend: OLD, web: OLD }]);
      expect(readdirSync(m.p.code).filter((n) => n.startsWith('trial'))).toEqual([]);
    });
  }

  for (const [what, ways, says] of [
    ['ends', { dies: 'live' }, 'it ends by itself right after its start'],
    ['doesn’t answer', { silent: 'live' }, "it doesn't answer"],
    ['finds problems', { problems: { live: 1 } }, 'it finds 1 more problem in the ledger'],
    ['has a web app that ends', { webDies: 'live' }, 'it ends by itself right after its start'],
  ] as const) {
    test(`one that ${what} only once it is installed is taken back by itself, both halves`, async () => {
      m.ways[NEW] = ways;
      const said = await refused(m.do(NEW, 'update'));
      expect(said).toContain(says);
      expect(said).toContain("aaaaaaaa runs again. The ledger's totals are the same as before the update.");
      expect([m.runs(), readNote(m.p).unfinished]).toEqual([{ backend: OLD, web: OLD }, null]);
    });
  }

  test('taken back with something saved meanwhile: that stays, and it isn’t said that nothing was lost', async () => {
    m.ways[NEW] = { webDies: 'live' };
    m.meanwhile = (_, what) => { if (what === 'link web' && !m.rows(m.p.data).includes('saved')) m.save('saved'); };
    const said = await refused(m.do(NEW, 'update'));
    expect(said).toContain("The ledger's totals aren't those from before the update: something was saved meanwhile, or is missing. The copy from before is finch-");
    expect(said).not.toContain('the same as before');
    expect([m.runs(), m.rows(m.p.data)]).toEqual([{ backend: OLD, web: OLD }, ['a', 'b', 'c', 'saved']]);
  });

  describe('that raises the ledger’s format, and then doesn’t pass', () => {
    const raises = { reads: '2031', raises: '2031' };

    test('nothing saved since: the copy is put back, and that is said', async () => {
      m.ways[NEW] = { ...raises, webDies: 'live' };
      const said = await refused(m.do(NEW, 'update'));
      expect(said).toContain('the copy from before the update was put back');
      expect(said).toContain('Nothing had been saved since that copy');
      expect([m.runs(), m.rows(m.p.data), m.serving().map((x) => x.state)]).toEqual([{ backend: OLD, web: OLD }, ['a', 'b', 'c'], ['open']]);
    });

    for (const [what, how, says] of [
      ['one change saved', () => m.save('saved'), '1 change was made since'],
      ['another ledger imported', () => m.replace(), "it can't be told whether something was saved since"],
    ] as const) {
      test(`${what} since: nothing is put back, and the version that has it goes on`, async () => {
        m.ways[NEW] = { ...raises, webDies: 'live' };
        let once = false;
        m.meanwhile = (_, step) => { if (step === 'link web' && !once) { once = true; how(); } };
        const said = await refused(m.do(NEW, 'update'));
        expect(said).toContain('Nothing was put back');
        expect(said).toContain(says);
        expect(said).toMatch(/The copy from before the update is finch-.*\.update\.kept\.finch\.bak/);
        expect(said).not.toMatch(/lost|same as before/);
        expect(m.runs().web).toBe(OLD); // the new one's web app didn't pass, and the old one goes with it
        expect([m.runs().backend, m.serving().map((x) => x.version && readFileSync(join(m.p.code, 'versions', x.version, 'fake.json'), 'utf8').includes(NEW))]).toEqual([NEW, [true]]);
        if (what === 'one change saved') expect(m.rows(m.p.data)).toContain('saved');
      });
    }

    describe('for halves that need each other', () => {
      const saved = (step: string) => { let once = false; m.meanwhile = (_, what) => { if (what === step && !once) { once = true; m.save('saved'); } }; };
      test('something saved since, and the web app hadn’t moved yet: it moves, as the backend stays', async () => {
        m.ways[NEW] = { ...raises, api: 2, problems: { live: 1 } };
        saved('restart local.finch-backend');
        // The save has to be in what the new one opened.
        m.meanwhile = ((was) => (n: number, what: string) => { if (what === 'link backend' && m.runs().backend === NEW) was(n, 'restart local.finch-backend'); })(m.meanwhile);
        const said = await refused(m.do(NEW, 'update'));
        expect(said).toContain('So bbbbbbbb goes on');
        expect([m.runs(), m.rows(m.p.data)]).toEqual([{ backend: NEW, web: NEW }, ['a', 'b', 'c', 'saved']]);
      });

      test('something saved since, and the new web app ends: the old one, whose saves would be refused, isn’t put back; and it isn’t said that it went back', async () => {
        m.ways[NEW] = { ...raises, api: 2, webDies: 'live' };
        saved('link web');
        const said = await refused(m.do(NEW, 'update'));
        expect(said).toContain("The backend of bbbbbbbb stays, AND FINCH DOESN'T PASS: the web app: it ends by itself");
        expect(said).not.toContain('Went back');
        expect(readFileSync(join(m.p.code, 'web/fake.json'), 'utf8')).toContain(NEW);
      });
    });

    test('… and doesn’t run either, and doesn’t stop: that is said, and not that it is stopped', async () => {
      m.ways[NEW] = { ...raises, webDies: 'live' };
      let once = false;
      m.meanwhile = (_, step) => { if (step === 'link web' && !once) { once = true; m.save('saved'); m.ways[NEW] = { ...raises, dies: 'live', webDies: 'live' }; m.stays = [m.p.labels.backend]; } };
      expect(await refused(m.do(NEW, 'update'))).toContain("Nothing was put back, and the backend doesn't stop: ");
    });

    test('… and doesn’t run either: neither does, and the copy is named', async () => {
      m.ways[NEW] = { ...raises, webDies: 'live' };
      let once = false;
      m.meanwhile = (_, step) => { if (step === 'link web' && !once) { once = true; m.save('saved'); m.ways[NEW] = { ...raises, dies: 'live', webDies: 'live' }; } };
      const said = await refused(m.do(NEW, 'update'));
      expect(said).toContain('the backend is stopped');
      expect(said).toMatch(/1 change was made since, so the copy from before the update \(finch-.*\) may not have everything/);
      expect([m.serving(), m.rows(m.p.data)]).toEqual([[], ['a', 'b', 'c', 'saved']]);
      // The way out that it names, with a version that is put right.
      const way = 'To install a version that is put right, from its checkout: bun run service:uninstall, then bun run service:install, which goes on with the same ledger and settings';
      expect(said).toEndWith(way);
      m.meanwhile = () => {};
      m.ways[NEWER] = { reads: '2031', raises: '2031' };
      expect(await refused(m.do(NEWER, 'update'))).toEndWith(way);
      expect(await refused(m.do(NEWER, 'install'))).toEndWith(way);
      await m.do(NEWER, 'uninstall');
      await m.do(NEWER, 'install');
      expect([m.runs(), m.rows(m.p.data)]).toEqual([{ backend: NEWER, web: NEWER }, ['a', 'b', 'c', 'saved']]);
    });
  });

  describe('and the copies that updates made', () => {
    const copy = (time: string, before = 'update.kept') => `finch-${time}.${before}.finch.bak`;
    /** Everything there can be in the ledger's folder: what a good update deletes, and what it never does. */
    const DELETED = [copy('2026-12-01T10-00-00Z'), copy('2026-12-02T10-00-00Z'), ...['', '-2', '-3', '-9'].map((n) => copy(`2026-12-03T10-00-00Z${n}`))].sort();
    const NEWEST = [copy('2026-12-03T10-00-00Z-10'), copy('2026-12-04T10-00-00Z')];
    const OTHERS = [
      copy('2026-12-01T09-00-00Z', 'kept'), copy('2026-12-01T09-00-00Z', 'switch.kept'), copy('2026-12-01T09-00-00Z', 'back.kept'),
      'finch-2026-12-01T09-00-00Z.finch.bak', 'finch-2026-12-01T09-00-00Z.sqlite3.bak', 'finch-2026-11-23-before-the-update.kept.finch.bak',
      'finch-2026-11-23-before.update.kept.finch.bak', 'mine.update.kept.finch.bak', `${copy('2026-12-01T10-00-00Z')}.old`, 'finch.sqlite3.backup.json',
    ];
    const fill = () => {
      // The files' own dates say the opposite of their names.
      [...NEWEST, ...DELETED].forEach((name, i) => { const f = join(m.p.data, name); writeFileSync(f, name); utimesSync(f, 1000 + i, 1000 + i); });
      for (const name of OTHERS) writeFileSync(join(m.p.data, name), name);
      // Named like one, and no plain file; and one of another folder.
      mkdirSync(join(m.p.data, copy('2026-11-01T10-00-00Z')));
      symlinkSync(join(m.p.data, OTHERS[0]), join(m.p.data, copy('2026-11-02T10-00-00Z')));
      mkdirSync(join(m.home, 'elsewhere'));
      writeFileSync(join(m.home, 'elsewhere', DELETED[0]), 'x');
    };
    const all = () => readdirSync(m.p.data).filter((n) => /\.bak|\.json/.test(n)).sort();

    test('after a good one the newest three stay, by the time in their names, and nothing else is touched', async () => {
      fill();
      const before = all();
      const said = await m.do(NEW, 'update');
      const [made] = all().filter((n) => !before.includes(n));
      expect(made).toMatch(/^finch-2026-12-25T.*\.update\.kept\.finch\.bak$/);
      expect(all()).toEqual([...before.filter((n) => !DELETED.includes(n)), made].sort());
      for (const name of [...OTHERS, ...NEWEST]) expect(readFileSync(join(m.p.data, name), 'utf8')).toBe(name);
      expect(readdirSync(join(m.home, 'elsewhere'))).toEqual([DELETED[0]]);
      expect(said).toContain('Deleted 6 older copies of the ledger that updates had made; the last 3 stay');
      expect(said).not.toContain('could not be deleted');
    });


    test('one that can’t be deleted is said, and the update is good all the same', async () => {
      fill();
      m.stuck = [DELETED[1]];
      const said = await m.do(NEW, 'update');
      expect(said).toContain(`An older copy could not be deleted (EPERM): ${join(m.p.data, DELETED[1])}`);
      expect([m.runs(), all().filter((n) => DELETED.includes(n))]).toEqual([{ backend: NEW, web: NEW }, [DELETED[1]]]);
    });

    test('the copy this update made stays, also under a clock that is behind', async () => {
      const ahead = ['2030-01-01', '2030-01-02', '2030-01-03'].map((d) => copy(`${d}T10-00-00Z`));
      for (const name of ahead) writeFileSync(join(m.p.data, name), 'x');
      const said = await m.do(NEW, 'update');
      const made = /Backups list: (\S+)/.exec(said)![1];
      expect(kept(m.p.data).sort()).toEqual([...ahead, made].sort());
    });

    for (const [what, ways] of [['is refused on the copy', { loses: true }], ['goes back', { webDies: 'live' }]] as const) {
      test(`an update that ${what} deletes nothing`, async () => {
        fill();
        const before = all();
        m.ways[NEW] = ways;
        await refused(m.do(NEW, 'update'));
        expect(before.filter((n) => !all().includes(n))).toEqual([]);
      });
    }

    test('taken back because what is installed no longer takes the other half’s saves: deletes nothing', async () => {
      fill();
      const before = all();
      m.ways[NEW] = { deaf: 'live' };
      expect(await refused(m.do(NEW, 'update'))).toContain("the backend doesn't take the web app's saves");
      expect([m.runs(), before.filter((n) => !all().includes(n))]).toEqual([{ backend: OLD, web: OLD }, []]);
    });

    test('cut off before the switch, nothing saved since: the next run leaves the copies alone', async () => {
      fill();
      const before = all();
      m.meanwhile = (step, what) => { if (what === 'link backend') m.cutAt = step; };
      await expect(m.do(NEW, 'update')).rejects.toThrow(PowerCut);
      m.meanwhile = () => {};
      m.login();
      await m.do(OLD, 'update');
      expect([readNote(m.p).unfinished, m.rows(m.p.data), before.filter((n) => !all().includes(n))]).toEqual([null, ['a', 'b', 'c'], []]);
    });

    test('the copy of one that went back stays for good when the ledger wasn’t the same after it; else it counts as any other', async () => {
      const went = async (commit: string, saves: boolean) => {
        m.ways[commit] = { webDies: 'live' };
        let once = !saves;
        m.meanwhile = (_, what) => { if (what === 'link web' && !once) { once = true; m.save(`saved-${commit[0]}`); } };
        const before = kept(m.p.data);
        await refused(m.do(commit, 'update'));
        m.meanwhile = () => {};
        return kept(m.p.data).filter((n) => !before.includes(n))[0];
      };
      const [needed, plain] = [await went(NEW, true), await went(NEWER, false)];
      expect(readNote(m.p).needed).toEqual([needed]);
      for (const c of 'defg') await m.do(c.repeat(40), 'update');
      expect([kept(m.p.data).length, kept(m.p.data).includes(needed), kept(m.p.data).includes(plain)]).toEqual([4, true, false]);
    });

    test('cut off after the switch: the next run sees that it was good, and only then deletes', async () => {
      fill();
      const before = all();
      m.meanwhile = (step, what) => { if (what === 'restart local.finch') m.cutAt = step + 1; };
      await expect(m.do(NEW, 'update')).rejects.toThrow(PowerCut);
      m.meanwhile = () => {};
      m.login();
      expect(before.filter((n) => !all().includes(n))).toEqual([]);
      const { copy: made } = readNote(m.p).unfinished as { copy: string };
      expect(await m.do(NEW, 'update')).toContain('It had come to its end');
      expect(before.filter((n) => !all().includes(n))).toEqual(DELETED);
      expect(all()).toContain(made);
    });

    test('cut off before the switch, with something saved since: its copy is kept for good, and named', async () => {
      m.meanwhile = (step, what) => { if (what === 'link backend') m.cutAt = step; };
      await expect(m.do(NEW, 'update')).rejects.toThrow(PowerCut);
      m.meanwhile = () => {};
      m.login();
      m.save('since');
      const { copy: made } = readNote(m.p).unfinished as { copy: string };
      expect(await m.do(OLD, 'update')).toContain(`The copy from before is ${made}`);
      expect(readNote(m.p)).toMatchObject({ unfinished: null, needed: [made] });
    });
  });

  test('what runs before doesn’t pass: no update, as there would be no way back', async () => {
    await m.mac.unload(m.p.labels.backend);
    m.ways[OLD] = { dies: true };
    expect(await refused(m.do(NEW, 'update'))).toContain("what runs now doesn't pass");
  });

  test('a full disk: said before anything is built or copied', async () => {
    m.freeBytes = 50 * 1024 ** 2;
    expect(await refused(m.do(NEW, 'update'))).toContain('a build needs');
    m.freeBytes = 100 * 1024 ** 3;
    m.meanwhile = (_, what) => { if (what.startsWith('folder trial')) m.freeBytes = 50 * 1024 ** 2; };
    expect(await refused(m.do(NEW, 'update'))).toMatch(/a copy of the ledger needs \d+ MB free, and there are 50 MB. Nothing was changed/);
    expect([m.runs(), kept(m.p.data)]).toEqual([{ backend: OLD, web: OLD }, []]);
  });
});

describe('from one program to two', () => {
  beforeEach(() => { m.withSingle({ FINCH_ALLOWED_HOSTS: 'finch.example' }); });
  const aside = () => readdirSync(m.home).filter((n) => n.startsWith('finch-ledger-before-')).sort();

  test('install alone changes nothing at all, not even a lock: it says what the change does and how to ask for it', async () => {
    const [files, steps, { pid }] = [m.files(), m.steps, m.agents.get('local.finch')!];
    for (const args of [['install'], ['install', '--data', '/somewhere']]) {
      const said = await m.do(NEW, ...args);
      expect(said).toContain('Nothing was changed');
      expect(said).toContain('bun run service:install --switch');
    }
    expect(await refused(m.do(NEW, 'install', '--back'))).toContain('there is nothing to go back to');
    expect(await refused(m.do(NEW, 'update'))).toContain('Nothing was changed');
    expect([m.files().filter((f) => !f.includes('/.local')), m.agents.get('local.finch')!.pid]).toEqual([files, pid]);
    expect(m.steps - steps).toBe(2); // the lock's folder, for the two that refuse
  });

  test('--switch: both run on the moved ledger, the old folder is out of the code, and the route is said first', async () => {
    const said = await m.do(NEW, 'install', '--switch');
    expect([m.runs(), m.rows(m.p.data), existsSync(m.oldData)]).toEqual([{ backend: NEW, web: NEW }, ['a', 'b', 'c'], false]);
    expect(readFileSync(join(m.p.data, 'attachments/receipt.pdf'), 'utf8')).toBe('a receipt');
    expect(aside()).toEqual(['finch-ledger-before-2026-12-25']);
    // Its copy is of another kind than an update's, which later updates delete.
    expect(kept(m.p.data)).toEqual([expect.stringMatching(/Z\.switch\.kept\.finch\.bak$/)]);
    expect([m.rows(join(m.home, aside()[0])), m.mode(join(m.home, aside()[0])), m.mode(m.p.data)]).toEqual([['a', 'b', 'c'], '700', '700']);
    expect(said).toContain('with the same totals and audit as before');
    expect(said.indexOf(routeOn(m.p))).toBeGreaterThan(0);
    expect(said.indexOf(routeOn(m.p))).toBeLessThan(said.indexOf('Done.'));
    // The owner's settings go to the half that has them.
    expect(installed(m.p)).toMatchObject({ kind: 'two', missing: [], data: m.p.data, settings: { FINCH_ALLOWED_HOSTS: 'finch.example' } });
    expect(await refused(m.do(NEW, 'install', '--switch'))).toContain('two programs already');
    expect(await m.do(NEWER, 'update')).toContain('Done');
  });

  test('something saved while it is prepared is there afterwards', async () => {
    m.meanwhile = (_, what) => { if (what === 'unload local.finch' && m.serving().length) m.save('late'); };
    await m.do(NEW, 'install', '--switch');
    expect(m.rows(m.p.data)).toEqual(['a', 'b', 'c', 'late']);
  });

  test('a copy that isn’t the same, byte for byte, is never started: the old finch comes back', async () => {
    m.breaksCopy = true;
    const said = await refused(m.do(NEW, 'install', '--switch'));
    expect(said).toContain('the copy of the ledger folder is not the same as the folder. The finch from before runs again');
    expect([m.runs(), m.rows(m.oldData), aside(), existsSync(m.p.data)]).toEqual([{ backend: null, web: 'single' }, ['a', 'b', 'c'], [], false]);
  });

  test('the old ledger folder gone by the end: nothing starts a new one there', async () => {
    m.ways[NEW] = { dies: 'live' };
    // The new one fails, and the folder the old one is to go back to is gone.
    m.meanwhile = (_, what) => { if (what.startsWith('write ') && what.includes('-backend')) rmSync(m.oldData, { recursive: true }); };
    const said = await refused(m.do(NEW, 'install', '--switch'));
    expect(said).toContain("AND THE FINCH FROM BEFORE DOESN'T COME BACK: there is no ledger in");
    expect(said).toEndWith('To go on: bun run service:install --switch (or --back, to undo it)');
    expect(m.wrong).toEqual([]);
    expect(m.rows(m.p.data)).toEqual(['a', 'b', 'c']);
  });

  test('install, asked itself, never makes two programs of one by accident', async () => {
    const before = m.files();
    await install({ mac: m.mac, p: m.p, build: m.build, commit: NEW, say: (l) => m.said.push(l), mayStop: () => {}, begin: () => {} }, {}, {});
    expect(m.said.join('\n')).toContain('bun run service:install --switch');
    expect(m.files().filter((f) => !f.includes('/.local'))).toEqual(before.filter((f) => !f.includes('/.local')));
  });

  test('the old folder never goes over something that is there', async () => {
    mkdirSync(join(m.home, 'finch-ledger-before-2026-12-25'));
    writeFileSync(join(m.home, 'finch-ledger-before-2026-12-25/mine'), 'x');
    await m.do(NEW, 'install', '--switch');
    expect(aside()).toEqual(['finch-ledger-before-2026-12-25', 'finch-ledger-before-2026-12-25-2']);
    expect(readdirSync(join(m.home, aside()[0]))).toEqual(['mine']);
  });

  test('refused before anything: a folder that isn’t empty or is the old one, a port that is taken, an old finch that isn’t running', async () => {
    mkdirSync(m.p.data, { recursive: true });
    writeFileSync(join(m.p.data, 'mine'), 'x');
    expect(await refused(m.do(NEW, 'install', '--switch'))).toContain('is there already, and not empty');
    expect(await refused(m.do(NEW, 'install', '--switch', '--data', join(m.oldData, 'in')))).toContain('another one than the old');
    rmSync(m.p.data, { recursive: true });
    m.strangers = [{ port: 3001 }];
    expect(await refused(m.do(NEW, 'install', '--switch'))).toContain('port 3001');
    m.strangers = [];
    expect([m.runs().web, m.rows(m.oldData)]).toEqual(['single', ['a', 'b', 'c']]);
    await m.mac.unload('local.finch');
    expect(await refused(m.do(NEW, 'install', '--switch'))).toContain("isn't running");
  });

  for (const [what, ways] of [
    ['doesn’t pass on the copy', { loses: true }], ['ends once it is installed', { dies: 'live' }], ['has a web app that ends once it is installed', { webDies: 'live' }],
  ] as const) {
    test(`a version that ${what}: the old finch runs, on its own folder`, async () => {
      m.ways[NEW] = ways;
      const said = await refused(m.do(NEW, 'install', '--switch'));
      expect(said).toMatch(what === 'doesn’t pass on the copy' ? /Nothing was changed/ : /The finch from before runs again, with the same totals/);
      expect([m.runs(), m.rows(m.oldData), aside(), existsSync(m.p.data), readNote(m.p).unfinished]).toEqual([{ backend: null, web: 'single' }, ['a', 'b', 'c'], [], false, null]);
      expect(readFileSync(join(m.p.agents, 'local.finch.plist'), 'utf8')).toContain(m.tree);
    });
  }

  test('another program with the ledger open once the old finch has stopped: back to the old finch', async () => {
    m.meanwhile = (_, what) => { if (what === 'unload local.finch') m.strangers = [{ ledger: join(m.oldData, 'finch.sqlite3') }]; };
    expect(await refused(m.do(NEW, 'install', '--switch'))).toContain('another program has the ledger open (process 77). The finch from before runs again');
    expect(m.runs().web).toBe('single');
  });

  test('--back after a switch that was cut off, when the old finch doesn’t run: refused, and its folder is where it was', async () => {
    m.meanwhile = (step, what) => { if (what === 'rename .data') m.cutAt = step; };
    await expect(m.do(NEW, 'install', '--switch')).rejects.toThrow(PowerCut);
    m.meanwhile = () => {};
    m.login();
    expect([m.runs(), readNote(m.p).unfinished?.what]).toEqual([{ backend: NEW, web: NEW }, 'switch']);
    m.ways.single = { dies: true };
    expect(await refused(m.do(NEW, 'install', '--back'))).toContain("doesn't run: it ends by itself right after its start. Nothing was changed");
    expect([m.rows(m.oldData), aside(), m.runs()]).toEqual([['a', 'b', 'c'], [], { backend: NEW, web: NEW }]);
  });

  /** The power goes before the step called `what`, and comes back. */
  const cut = async (what: string, ...args: string[]) => {
    m.meanwhile = (step, name) => { if (name === what) m.cutAt = step; };
    await expect(m.do(NEW, ...args)).rejects.toThrow(PowerCut);
    m.meanwhile = () => {};
    m.login();
  };

  test('--switch cut off, then --back, twice: the folder from before the switch is still there', async () => {
    const original = Bun.file(join(m.oldData, 'finch.sqlite3'));
    const bytes = await original.bytes();
    await cut('rename .data', 'install', '--switch');
    m.save('since');
    await cut('rename .data', 'install', '--back');
    expect([readNote(m.p).unfinished?.what, m.rows(m.oldData)]).toEqual(['back', ['a', 'b', 'c']]);
    const said = await m.do(NEW, 'install', '--back');
    expect(said).toContain('There was still a ledger folder in ~/code/finch/frontend/.data, older than the ledger now. It is kept as ~/finch-ledger-before-2026-12-25');
    expect([m.runs(), m.rows(m.oldData)]).toEqual([{ backend: null, web: 'single' }, ['a', 'b', 'c', 'since']]);
    const [first] = aside();
    expect([Buffer.compare(readFileSync(join(m.home, first, 'finch.sqlite3')), bytes), m.mode(join(m.home, first))]).toEqual([0, '700']);
  });

  test('--back that stops as a program doesn’t: what it says to run keeps the folder from before the switch', async () => {
    await cut('rename .data', 'install', '--switch');
    m.save('since');
    m.stays = ['local.finch-backend'];
    expect(await refused(m.do(NEW, 'install', '--back'))).toBe("the backend doesn't stop. The two programs run. But this isn't finished. To go on: bun run service:install --switch (or --back, to undo it)");
    m.stays = [];
    await m.do(NEW, 'install', '--back');
    expect([m.rows(m.oldData), m.rows(join(m.home, aside()[0]))]).toEqual([['a', 'b', 'c', 'since'], ['a', 'b', 'c']]);
  });

  test('--back right after --switch was cut off, at any step: the finch from before runs, with everything saved', async () => {
    for (const ways of [{}, { dies: 'live' }] as const) {
      let [cuts, gone] = [0, 0];
      for (let at = 1; ; at++) {
        const x = new PlayedMac().withSingle();
        try {
          x.ways[NEW] = ways;
          x.cutAt = x.steps + at;
          await x.do(NEW, 'install', '--switch').catch(() => {});
          if (!x.dead) break;
          cuts++;
          x.login();
          const rows = ['a', 'b', 'c'];
          if (x.serving().length > 0) { x.save('zz'); rows.push('zz'); }
          const open = readNote(x.p).unfinished !== null || (readNote(x.p).single !== null);
          const said = await x.do(NEW, 'install', '--back').then(() => 'done', (err: Error) => err.message);
          if (!open) gone++;
          expect([at, said]).toEqual([at, open ? 'done' : "there is nothing to go back to: this finch wasn't made of one from before the split. Nothing was changed"]);
          expect([at, x.runs(), x.serving().map((o) => x.rows(o.data!)), readNote(x.p).unfinished, existsSync(x.p.data), x.wrong]).toEqual([at, { backend: null, web: 'single' }, [rows], null, false, []]);
        } finally { x.remove(); }
      }
      expect(cuts).toBeGreaterThan(20);
      expect(gone).toBeLessThan(cuts / 2);
    }
  });

  for (const [ways, stays, says] of [
    [{ loses: 'live' }, 'the backend', "it doesn't add the ledger up to the same totals, and the backend doesn't stop. The two programs run. But this isn't finished. To go on: bun run service:install --switch (or --back, to undo it)"],
    [{ webDies: 'live' }, 'the backend', "and the backend doesn't stop. AND FINCH DOESN'T RUN: the web app: it ends by itself"],
    [{ loses: 'live' }, 'the web app', "it doesn't add the ledger up to the same totals, and the web app doesn't stop. The two programs run."],
  ] as const) {
    test(`a switch that fails (${Object.keys(ways)}), and ${stays} doesn’t stop: nothing is taken from under it, and the old finch isn’t started beside it`, async () => {
      m.ways[NEW] = ways;
      m.meanwhile = (_, what) => { if (what === 'load local.finch-backend.plist') m.stays = [m.p.labels[stays === 'the backend' ? 'backend' : 'web']]; };
      expect(await refused(m.do(NEW, 'install', '--switch'))).toContain(says);
      expect([m.runs().backend, m.rows(m.p.data), m.rows(m.oldData)]).toEqual([NEW, ['a', 'b', 'c'], ['a', 'b', 'c']]);
      m.save('since');
      m.meanwhile = () => {}; m.stays = [];
      await m.do(NEW, 'install', '--back');
      expect([m.runs(), m.rows(m.oldData)]).toEqual([{ backend: null, web: 'single' }, ['a', 'b', 'c', 'since']]);
    });
  }

  test('a cut-off switch, and a --back that can’t copy: the old folder is still in its place, and the switch is still to be finished', async () => {
    await cut('rename .data', 'install', '--switch');
    m.breaksCopy = true;
    const said = await refused(m.do(NEW, 'install', '--back'));
    expect(readdirSync(dirname(m.oldData)).filter((n) => n.includes('partial'))).toEqual([]);
    expect(said).toContain("The two programs run. But this isn't finished. To go on: bun run service:install --switch");
    expect([m.rows(m.oldData), aside(), readNote(m.p).unfinished?.what]).toEqual([['a', 'b', 'c'], [], 'switch']);
    expect(await m.do(NEW, 'install', '--switch')).toContain('Comparing the ledger with the old one');
  });

  test('installed and running: a plain install says the route again', async () => {
    await m.do(NEW, 'install', '--switch');
    expect(await m.do(NEW, 'install')).toContain(routeOn(m.p));
  });

  for (const [what, ways, says] of [
    ['misreads the moved ledger', { loses: 'live' }, "it doesn't add the ledger up to the same totals"],
    ['finds problems in the moved ledger', { problems: { live: 1 } }, 'it finds 1 more problem in the ledger'],
  ] as const) {
    test(`a version that ${what}: undone, also when something was saved before the old finch stopped`, async () => {
      m.ways[NEW] = ways;
      for (const late of [false, true]) {
        m.meanwhile = (_, step) => { if (late && step === 'unload local.finch' && m.runs().web === 'single' && !m.rows(m.oldData).includes('late')) m.save('late'); };
        const said = await refused(m.do(NEW, 'install', '--switch'));
        expect(said).toStartWith(`${says}. The finch from before runs again`);
        expect([m.runs(), m.rows(m.oldData), existsSync(m.p.data)]).toEqual([{ backend: null, web: 'single' }, ['a', 'b', 'c', ...(late ? ['late'] : [])], false]);
      }
    });
  }

  test('the old finch can’t say any more what its ledger adds up to: undone, never passed over', async () => {
    m.meanwhile = (_, step) => { if (step === 'load local.finch.plist') m.broken = 'port'; };
    expect(await refused(m.do(NEW, 'install', '--switch'))).toBe('port failed. The finch from before runs again, with the same totals');
  });

  describe('cut off with both running, and run again, when the moved ledger doesn’t compare', () => {
    beforeEach(() => cut('rename .data', 'install', '--switch'));
    /** From now on it misreads the ledger; it adds up well for the run that was cut off. */
    const misreads = () => { m.ways[NEW] = { loses: 'live' }; m.login(); };
    const MISREAD = "it doesn't add the ledger up to the same totals";

    test('nothing saved since: undone, as at the first run', async () => {
      misreads();
      expect(await refused(m.do(NEW, 'install', '--switch'))).toBe(`${MISREAD}. The finch from before runs again, on its own ledger. Nothing had been saved since the change`);
      expect([m.runs(), m.rows(m.oldData), existsSync(m.p.data), aside(), readNote(m.p).unfinished, m.wrong]).toEqual([{ backend: null, web: 'single' }, ['a', 'b', 'c'], false, [], null, []]);
      m.ways[NEW] = {};
      expect(await m.do(NEW, 'install', '--switch')).toContain('with the same totals and audit as before');
    });

    for (const [what, change, says, rows] of [
      ['something saved since', () => m.save('since'), '1 change was saved since', ['a', 'b', 'c', 'since']],
      ['more than one thing', () => { m.save('since'); m.save('then'); }, '2 changes were saved since', ['a', 'b', 'c', 'since', 'then']],
      ['another ledger imported', () => { m.save('since'); m.replace(); }, "it can't be told whether something was saved since", ['a', 'b', 'c', 'since']],
      ['something saved as it stops', () => { misreads(); m.meanwhile = (_, step) => { if (step === 'unload local.finch-backend') { m.meanwhile = () => {}; m.save('late'); } }; }, '1 change was saved since', ['a', 'b', 'c', 'late']],
    ] as [string, () => void, string, string[]][]) {
      test(`${what}: both go on, it says so, and the way it names keeps all`, async () => {
        change();
        const said = await refused(m.do(NEW, 'install', '--switch'));
        expect(said).toBe(`${MISREAD}. This wasn't undone, as ${says}. The change isn't finished. This goes back to the finch from before, with everything that was saved: bun run service:install --back. Then --switch can be run again`);
        expect([m.runs(), m.rows(m.p.data), m.rows(m.oldData)]).toEqual([{ backend: NEW, web: NEW }, rows, ['a', 'b', 'c']]);
        m.ways[NEW] = {}; m.login();
        await m.do(NEW, 'install', '--back');
        expect(await m.do(NEW, 'install', '--switch')).toContain('with the same totals and audit as before');
        expect(m.rows(m.p.data)).toEqual(rows);
      });
    }

    for (const [half, rows] of [['web', ['a', 'b', 'c']], ['backend', ['a', 'b', 'c']], ['backend', ['a', 'b', 'c', 'since']]] as const) {
      test(`and the ${half} doesn’t stop, with ${rows.length} saved: nothing is undone under it`, async () => {
        misreads();
        if (rows.length > 3) m.save('since');
        m.stays = [m.p.labels[half]];
        expect(await refused(m.do(NEW, 'install', '--switch'))).toBe(`${MISREAD}, and the ${half === 'web' ? 'web app' : 'backend'} doesn't stop. The two programs run. But this isn't finished. To go on: bun run service:install --switch (or --back, to undo it)`);
        expect([m.runs(), m.rows(m.p.data), m.rows(m.oldData), m.wrong]).toEqual([{ backend: NEW, web: NEW }, [...rows], ['a', 'b', 'c'], []]);
      });
    }

    test('and launchd doesn’t take them back: that is said as well', async () => {
      m.save('since');
      m.meanwhile = (_, step) => { if (step === 'unload local.finch-backend') m.refuses = ['local.finch-backend']; };
      expect(await refused(m.do(NEW, 'install', '--switch'))).toContain("1 change was saved since. launchd doesn't take local.finch-backend. The change isn't finished.");
    });
  });

  test('cut off once the old folder was put aside: it says as what; and a version that doesn’t run then isn’t undone, as there is nothing in its place', async () => {
    for (const ways of [{}, { dies: 'live' }] as const) {
      const x = new PlayedMac().withSingle();
      try {
        let put = false;
        x.meanwhile = (step, what) => { if (what === 'rename .data') put = true; else if (put) x.cutAt = step; };
        await expect(x.do(NEW, 'install', '--switch')).rejects.toThrow(PowerCut);
        x.meanwhile = () => {};
        x.ways[NEW] = ways;
        x.login();
        const said = await x.do(NEW, 'install', '--switch').catch((err: Error) => err.message);
        if (!('dies' in ways)) { expect(said).toContain('The old folder was put aside before, as finch-ledger-before-<date> in your home folder, or beside its old place'); continue; }
        expect(said).toContain("This wasn't undone, as the old folder was put aside already. The change isn't finished.");
        expect([existsSync(x.oldData), x.rows(x.p.data)]).toEqual([false, ['a', 'b', 'c']]);
        await x.do(NEW, 'install', '--back');
        expect([x.runs(), x.rows(x.oldData), x.wrong]).toEqual([{ backend: null, web: 'single' }, ['a', 'b', 'c'], []]);
      } finally { x.remove(); }
    }
  });

  test('a ledger folder on another disk, which nothing can be renamed out of: there, back, and there again', async () => {
    m.otherDisk = join(m.home, 'disk');
    mkdirSync(m.otherDisk);
    const data = join(m.otherDisk, 'ledger');
    await m.do(NEW, 'install', '--switch', '--data', data);
    m.save('since');
    expect(await m.do(NEW, 'install', '--back')).toContain("is kept as ~/disk/finch-ledger-before-2026-12-25 (it can't be moved to your home folder; if this is in a repository, keep it out of git)");
    expect([m.rows(m.oldData), readNote(m.p).unfinished, readdirSync(m.otherDisk)]).toEqual([['a', 'b', 'c', 'since'], null, ['finch-ledger-before-2026-12-25']]);
    await m.do(NEW, 'install', '--switch', '--data', data);
    expect([m.runs(), m.rows(data)]).toEqual([{ backend: NEW, web: NEW }, ['a', 'b', 'c', 'since']]);
  });

  describe('something saved in the made folder by a --switch that failed, and then in the old one', () => {
    beforeEach(async () => {
      m.ways[NEW] = { webDies: 'live' };
      let [loaded, once] = [false, false];
      m.meanwhile = (step, what) => {
        if (what === 'load local.finch.plist' && !once) { once = true; m.save('only in the new'); }
        else if (what === 'load local.finch.plist') loaded = true;
        else if (loaded && what.startsWith('folder trial')) m.cutAt = step;
      };
      await expect(m.do(NEW, 'install', '--switch')).rejects.toThrow(PowerCut);
      m.meanwhile = () => {};
      m.login();
      m.ways[NEW] = {};
      // More changes than the made folder has, on the same timeline.
      m.save('old 1'); m.save('old 2');
      expect([m.runs().web, m.rows(m.p.data)]).toEqual(['single', ['a', 'b', 'c', 'only in the new']]);
    });
    const there = () => aside().map((n) => m.rows(join(m.home, n)));

    for (const args of [['--switch'], ['--switch', '--data', 'other'], ['--back']]) {
      test(`${args.join(' ')} keeps the made folder, and says where`, async () => {
        const said = await m.do(NEW, 'install', ...args.map((a) => (a === 'other' ? join(m.home, 'other') : a)));
        expect(said).toContain('The folder made for the two programs may have something saved in it that the ledger hasn\'t. It is kept as ~/finch-ledger-before-2026-12-25');
        expect(there()).toContainEqual(['a', 'b', 'c', 'only in the new']);
        expect(m.rows(m.serving()[0].data!)).toEqual(['a', 'b', 'c', 'old 1', 'old 2']);
      });
    }
  });

  test('a made folder that nothing was saved in goes, also when the old finch saved since; and one cut off while it was copied', async () => {
    for (const at of ['write local.finch.plist', 'rename .finch-install-finch.partial']) {
      await cut(at, 'install', '--switch');
      m.save(at);
      const said = await m.do(NEW, 'install', '--back');
      expect(said).not.toContain('It is kept as');
      expect([aside(), existsSync(m.p.data), readdirSync(dirname(m.p.data)).filter((n) => n.includes('partial')).length > 0]).toEqual([[], false, false]);
    }
  });

  describe('and back', () => {
    beforeEach(async () => { await m.do(NEW, 'install', '--switch'); });

    test('with everything saved since, also after an update; the route’s end is said first', async () => {
      m.save('since');
      await m.do(NEWER, 'update');
      m.save('later');
      const said = await m.do(NEWER, 'install', '--back');
      expect([m.runs(), m.rows(m.oldData), existsSync(m.p.data)]).toEqual([{ backend: null, web: 'single' }, ['a', 'b', 'c', 'later', 'since'], false]);
      expect(said.indexOf(ROUTE_OFF)).toBeGreaterThan(0);
      expect(said.indexOf(ROUTE_OFF)).toBeLessThan(said.indexOf('Done.'));
      expect(aside()).toHaveLength(2);
      expect(kept(m.oldData).map((n) => n.split('.')[1]).sort()).toEqual(['back', 'switch', 'update']);
      // And there again.
      await m.do(NEWER, 'install', '--switch');
      expect([m.runs(), m.rows(m.p.data)]).toEqual([{ backend: NEWER, web: NEWER }, ['a', 'b', 'c', 'later', 'since']]);
    });

    describe('when the two programs don’t run', () => {
      beforeEach(() => {
        m.ways[NEW] = { dies: 'live' };
        m.login();
        expect(m.runs().backend).toBeNull();
      });
      // What fails at a step is in "an ordinary error, at any step".
      for (const [what, how, says] of [
        ['Ctrl-C', () => { m.stops = true; }, 'stopped'],
        ['no port', () => { m.broken = 'port'; }, 'port failed'],
        ['an old finch that can’t open the ledger', () => { m.ways.single = { reads: '2020' }; }, "the finch from before can't open this ledger any more, or doesn't run: it doesn't answer with its ledger open"],
      ] as const) {
        test(`${what}: both are started again, and that they still don’t run is said`, async () => {
          how();
          const said = await refused(m.do(NEW, 'install', '--back'));
          expect(said).toStartWith(`${says}. AND FINCH DOESN'T RUN: the backend: it ends by itself`);
          expect(said).toEndWith('To go on: bun run service:install --back');
          expect([Object.values(m.p.labels).map((l) => m.agents.has(l)), readNote(m.p).unfinished]).toEqual([[true, true], null]);
          m.broken = null; m.stops = false; m.ways.single = {};
          await m.do(NEW, 'install', '--back');
          expect([m.runs(), m.rows(m.oldData)]).toEqual([{ backend: null, web: 'single' }, ['a', 'b', 'c']]);
        });
      }

      test('they are well after the start: that is said', async () => {
        m.meanwhile = (_, what) => { if (what === 'unload local.finch-backend') m.ways[NEW] = {}; };
        m.stops = true;
        expect(await refused(m.do(NEW, 'install', '--back'))).toBe('stopped. The two programs run.');
        expect(m.runs()).toEqual({ backend: NEW, web: NEW });
      });

      test('launchd doesn’t take one: said loudly, with the command; the other runs, and the command starts it', async () => {
        m.ways[NEW] = {};
        m.login();
        m.refuses = ['local.finch-backend'];
        m.broken = 'copy finch';
        expect(await refused(m.do(NEW, 'install', '--back'))).toEndWith("AND FINCH DOESN'T RUN: launchd doesn't take the backend. To go on: bun run service:install --back");
        expect(m.runs()).toEqual({ backend: null, web: NEW });
        m.refuses = []; m.broken = null;
        await m.do(NEW, 'install');
        expect(m.runs()).toEqual({ backend: NEW, web: NEW });
      });
    });

    test('refused, with nothing stopped, when the old finch can’t open the ledger any more, is gone, or its folder is there again', async () => {
      const pids = [...m.agents.values()].map((x) => x!.pid);
      const same = () => expect([...m.agents.values()].map((x) => x!.pid)).toEqual(pids);
      mkdirSync(m.oldData, { recursive: true });
      expect(await refused(m.do(NEW, 'install', '--back'))).toContain('is there again');
      rmSync(m.oldData, { recursive: true });
      rmSync(join(m.tree, '.next'), { recursive: true });
      expect(await refused(m.do(NEW, 'install', '--back'))).toContain('is gone from');
      same();
      mkdirSync(join(m.tree, '.next')); writeFileSync(join(m.tree, '.next/BUILD_ID'), 'old');
      m.ways.single = { reads: '2020' };
      expect(await refused(m.do(NEW, 'install', '--back'))).toContain("can't open this ledger any more, or doesn't run");
      same();
    });
  });
});

// ---------------------------------------------------------------------------------------
// Every step that changes something goes wrong once: the power goes before it, and the owner logs
// in; or it just fails, as on a full disk; or what is stopped there doesn't stop. Then what the message says to run is run, or
// the same command again.

type Flow = { name: string; begin(m: PlayedMac): Promise<unknown>; args: string[]; commit: string; ends(m: PlayedMac): void; fails?: RegExp };
const FLOWS: Flow[] = [
  { name: 'installing', begin: async (x) => { x.ledger(x.p.data); }, args: ['install'], commit: NEW, ends: (x) => expect(x.runs()).toEqual({ backend: NEW, web: NEW }) },
  { name: 'an update', begin: (x) => x.withTwo(), args: ['update'], commit: NEW, ends: (x) => expect(x.runs()).toEqual({ backend: NEW, web: NEW }) },
  { name: 'an update of one half', begin: (x) => x.withTwo(), args: ['update', 'backend'], commit: NEW, ends: (x) => expect(x.runs()).toEqual({ backend: NEW, web: OLD }) },
  { name: 'an update that goes back', begin: async (x) => { await x.withTwo(); x.ways[NEW] = { webDies: 'live' }; }, args: ['update'], commit: NEW, fails: /aaaaaaaa runs again/, ends: (x) => expect(x.runs()).toEqual({ backend: OLD, web: OLD }) },
  { name: 'an update that goes back after raising the format', begin: async (x) => { await x.withTwo(); x.ways[NEW] = { webDies: 'live', reads: '2031', raises: '2031' }; }, args: ['update'], commit: NEW, fails: /aaaaaaaa runs again|So bbbbbbbb goes on|what runs now doesn't pass|the backend of bbbbbbbb and the web app of aaaaaaaa/,
    // Saved after the cut, in the format only the new one reads: then that goes on.
    ends: (x) => expect(x.runs()).toEqual({ backend: x.rows(x.p.data).includes('zz') && x.format(x.p.data) === '2031' ? NEW : OLD, web: OLD }) },
  { name: 'the change to two programs', begin: async (x) => { x.withSingle(); }, args: ['install', '--switch'], commit: NEW, ends: (x) => expect([x.runs(), existsSync(x.oldData)]).toEqual([{ backend: NEW, web: NEW }, false]) },
  { name: 'that change, for a version that doesn’t run', begin: async (x) => { x.withSingle(); x.ways[NEW] = { dies: 'live' }; }, args: ['install', '--switch'], commit: NEW, fails: /The finch from before runs again/, ends: (x) => expect([x.runs(), existsSync(x.p.data)]).toEqual([{ backend: null, web: 'single' }, false]) },
  { name: 'that change again after a cut, for a version that misreads the ledger', begin: async (x) => {
    x.withSingle();
    x.meanwhile = (step, what) => { if (what === 'rename .data') x.cutAt = step; };
    await x.do(NEW, 'install', '--switch').catch(() => {});
    x.meanwhile = () => {};
    x.ways[NEW] = { loses: 'live' };
    x.login();
  }, args: ['install', '--switch'], commit: NEW, fails: /The finch from before runs again/, ends: (x) => expect([x.runs(), existsSync(x.p.data)]).toEqual([{ backend: null, web: 'single' }, false]) },
  { name: 'the way back', begin: async (x) => { x.withSingle(); await x.do(NEW, 'install', '--switch'); x.save('since'); }, args: ['install', '--back'], commit: NEW, ends: (x) => expect([x.runs(), existsSync(x.p.data)]).toEqual([{ backend: null, web: 'single' }, false]) },
  { name: 'the way back, from two that don’t run', begin: async (x) => { x.withSingle(); await x.do(NEW, 'install', '--switch'); x.ways[NEW] = { dies: 'live' }; x.login(); }, args: ['install', '--back'], commit: NEW, ends: (x) => expect([x.runs(), existsSync(x.p.data)]).toEqual([{ backend: null, web: 'single' }, false]) },
];
const rowsServed = (x: PlayedMac) => { const [at] = x.serving(); return at ? x.rows(at.data!) : null; };
/** The first command that a message names. */
const NAMED = /bun run (service:(?:install(?: --(?:switch|back))?|update|uninstall))/;

for (const how of ['the power goes', 'an ordinary error', 'a program doesn’t stop'] as const) {
  describe(`${how}, at any step`, () => {
    for (const flow of FLOWS) {
      // An update restarts its programs, which launchd does alone.
      if (how === 'a program doesn’t stop' && flow.args[0] === 'update') continue;
      test(`${flow.name}: nothing is lost, no two ledgers are served, and what is said to run brings it to an end`, async () => {
        let hit = 0;
        for (let at = 1; ; at++) {
          const x = new PlayedMac();
          const run = (args: string[]) => x.do(flow.commit, ...args).then(() => 'done', (err: Error) => { if (err instanceof PowerCut) return 'cut'; return err.message; });
          try {
            await flow.begin(x);
            const served = rowsServed(x);
            const rows = served ?? x.rows(existsSync(join(x.p.data, 'finch.sqlite3')) ? x.p.data : x.oldData);
            x[how === 'the power goes' ? 'cutAt' : how === 'an ordinary error' ? 'failAt' : 'stayAt'] = x.steps + at;
            let said = await run(flow.args);
            const done = said;
            if (x.steps < Math.min(x.cutAt, x.failAt, x.stayAt)) {
              expect(at).toBeGreaterThan(5);
              if (flow.fails) expect(said).toMatch(flow.fails); else expect(said).toBe('done');
              break;
            }
            if (how === 'a program doesn’t stop' && x.stays.length === 0) continue; // another step
            x.stays = [];
            hit++;
            const story = [`step ${at}: ${said}`];
            try {
              mkdirSync(x.p.agents, { recursive: true });
              if (said === 'cut') { x.login(); said = `bun run service:${flow.args.join(' ')}`; }
              // An error leaves finch running, or says that it doesn't.
              else if (served && !rowsServed(x)) expect(said).toMatch(/AND FINCH DOESN'T RUN|is stopped|DOESN'T PASS/);
              // Whatever serves has every row; and what is saved from here on is kept, too.
              expect(rowsServed(x) ?? rows).toEqual(rows);
              const more = x.serving().length > 0 ? [...rows, 'zz'] : rows;
              if (more !== rows) x.save('zz');
              if (done !== 'done') {
                // What it says to run, until nothing is unfinished and finch runs; at most three times.
                for (let i = 0; i < 3 && (i === 0 || readNote(x.p).unfinished || !rowsServed(x)); i++) {
                  const [, next] = NAMED.exec(said) ?? [];
                  const args = next ? next.replace('service:', '').split(' ') : flow.args;
                  if (args.join() === flow.args.slice(0, 1).join() ) args.push(...flow.args.slice(1).filter((a) => !a.startsWith('--')));
                  said = await run(args);
                  story.push(`${args.join(' ')}: ${said}`);
                }
                // And then the same command does what it does without an error, or has done it.
                if (rowsServed(x) && !flow.fails) for (let i = 0; i < 2; i++) { said = await run(flow.args); story.push(`${flow.args.join(' ')}: ${said}`); }
              }
              flow.ends(x);
              expect([rowsServed(x), x.wrong, readNote(x.p).unfinished]).toEqual([more, [], null]);
              expect([x.p.code, x.home, dirname(x.p.data), dirname(x.oldData)].flatMap((d) => (existsSync(d) ? readdirSync(d) : [])).filter((n) => /^trial|^lock|partial/.test(n))).toEqual([]);
              if (process.env.STORY) console.log(flow.name, '|', story.join('\n      '));
            } catch (err) { throw new Error(`${story.join('\n')}\n${(err as Error).message}`); }
          } finally {
            x.remove();
          }
        }
        expect(hit).toBeGreaterThan(how === 'a program doesn’t stop' ? 0 : 5);
      }, 120_000);
    }
  });
}

test('older copies go only from the folder of the ledger that is served, not from the usual one', async () => {
  const served = join(m.home, 'my-ledger');
  m.ledger(served);
  await m.do(OLD, 'install', '--data', served);
  const old = ['01', '02', '03'].map((day) => `finch-2026-12-${day}T10-00-00Z.update.kept.finch.bak`);
  mkdirSync(m.p.data, { recursive: true });
  for (const dir of [served, m.p.data]) for (const name of old) writeFileSync(join(dir, name), 'x');
  await m.do(NEW, 'update');
  expect(kept(m.p.data).sort()).toEqual(old);
  expect(kept(served).filter((n) => old.includes(n)).sort()).toEqual(old.slice(1)); // with the new one, three
  expect(kept(served).filter((n) => n.includes('.update.'))).toHaveLength(3);
});

test('the note: kept between runs, and one that can’t be read stops everything', async () => {
  writeNote(m.mac, m.p, { needed: ['x'] });
  expect(writeNote(m.mac, m.p, { data: '/l' })).toMatchObject({ needed: ['x'], data: '/l', unfinished: null });
  writeFileSync(join(m.p.code, 'note.json'), '{');
  expect(() => readNote(m.p)).toThrow("can't be read");
  expect(current(m.p, 'web')).toBeNull();
});
