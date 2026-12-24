// Installing finch's two programs, updating them, and going back (scripts/service/), on a Mac that
// is played (played-mac.fixtures.ts). After every step that changes something the power goes once.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
const kept = (dir: string) => readdirSync(dir).filter((n) => n.includes('.kept.'));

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
    // So a second run, from another shell, sees that the first is alive.
    set({ LC_ALL: 'C', TZ: 'UTC' });
    const release = lock(mac, m.p);
    set({ LC_ALL: 'en_SG.UTF-8', TZ: 'Asia/Singapore' });
    expect(() => lock(mac, m.p)).toThrow('another run is at it');
    release();
  } finally { set(was); }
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
    expect(said).toBe(`the backend: it ends by itself right after its start (where, is at the end of ${m.p.logs}/backend.log). Nothing is installed. Nothing had been saved since the copy from before, so that took the ledger's place again (${name}).`);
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
    expect(await refused(m.do(NEW, 'install', '--new'))).toContain(`A new ledger was begun in ${m.p.data}: the next install goes on with it, without --new.`);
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
          expect([at, readdirSync(x.p.data).filter((n) => /partial|\.before/.test(n)), x.rows(x.p.data), x.wrong]).toEqual([at, [], ['a', 'b', 'c'], []]);
        } finally { x.remove(); }
      }
      expect(cuts).toBeGreaterThan(15);
    });
  });

  test('the version of one that is installed is gone: built and tried again; one that fails names the settings that go', async () => {
    m.ledger(m.p.data);
    await m.do(OLD, 'install');
    writeFileSync(join(m.p.agents, 'local.finch-backend.plist'), render(agentOf(m.p, 'backend', m.p.data, { FINCH_ALLOWED_HOSTS: 'secret.example' })));
    rmSync(join(m.p.agents, 'local.finch.plist'));
    rmSync(join(m.p.code, 'versions'), { recursive: true });
    expect(await refused(m.do(NEW, 'install'))).toMatch(/another program has the ledger open \(process \d+\): stop it first, with bun run service:uninstall if it is finch's own/);
    await m.mac.unload(m.p.labels.backend);
    m.ways[NEW] = { webDies: 'live' };
    const said = await refused(m.do(NEW, 'install'));
    expect(said).toContain('Its setting is gone with it: FINCH_ALLOWED_HOSTS.');
    expect(said).not.toContain('secret.example');
    await m.do(OLD, 'install');
    expect([m.runs(), m.rows(m.p.data)]).toEqual([{ backend: OLD, web: OLD }, ['a', 'b', 'c']]);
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
    expect(said).toContain(m.p.data);
    expect(said).not.toContain('setting');
    expect([m.agents.size, readdirSync(m.p.agents), m.rows(m.p.data)]).toEqual([0, [], ['a', 'b', 'c']]);
  });
});

test('uninstall says which settings go with it, by name only', async () => {
  m.withSingle({ FINCH_ALLOWED_HOSTS: 'secret.example', FINCH_FETCH_RATES: '0' });
  await m.do(NEW, 'install', '--switch');
  const said = await m.do(NEW, 'uninstall');
  expect(said).toContain('Its settings are gone with it: FINCH_ALLOWED_HOSTS, FINCH_FETCH_RATES. Give them again at the next install, as in: FINCH_ALLOWED_HOSTS=… FINCH_FETCH_RATES=… bun run service:install.');
  expect(said).not.toContain('secret.example');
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

    test('… and doesn’t run either: neither does, and the copy is named', async () => {
      m.ways[NEW] = { ...raises, webDies: 'live' };
      let once = false;
      m.meanwhile = (_, step) => { if (step === 'link web' && !once) { once = true; m.save('saved'); m.ways[NEW] = { ...raises, dies: 'live', webDies: 'live' }; } };
      const said = await refused(m.do(NEW, 'update'));
      expect(said).toContain('the backend is stopped');
      expect(said).toMatch(/1 change was made since, so the copy from before the update \(finch-.*\) may not have everything/);
      expect([m.serving(), m.rows(m.p.data)]).toEqual([[], ['a', 'b', 'c', 'saved']]);
      // The way out that it names, with a version that is put right.
      const way = 'To install a version that is put right, from its checkout: bun run service:uninstall, then bun run service:install';
      expect(said).toEndWith(way);
      m.meanwhile = () => {};
      m.ways[NEWER] = { reads: '2031', raises: '2031' };
      expect(await refused(m.do(NEWER, 'update'))).toEndWith(way);
      await m.do(NEWER, 'uninstall');
      await m.do(NEWER, 'install');
      expect([m.runs(), m.rows(m.p.data)]).toEqual([{ backend: NEWER, web: NEWER }, ['a', 'b', 'c', 'saved']]);
    });
  });

  describe('and the copies that updates made', () => {
    const copy = (time: string, before = 'update.kept') => `finch-${time}.${before}.finch.bak`;
    /** Everything there can be in the ledger's folder: what a good update deletes, and what it never does. */
    const DELETED = [copy('2026-12-01T10-00-00Z'), copy('2026-12-02T10-00-00Z'), copy('2026-12-03T10-00-00Z')];
    const NEWEST = [copy('2026-12-03T10-00-00Z-2'), copy('2026-12-04T10-00-00Z')];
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
      expect(said).toContain('Deleted 3 older copies of the ledger that updates had made; the last 3 stay');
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
  const aside = () => readdirSync(m.home).filter((n) => n.startsWith('finch-ledger-before-'));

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
    expect(said).toContain('with the same totals as before');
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

  test('--switch cut off, and then the old folder can’t be put aside by --back: both run, and it is still unfinished', async () => {
    await cut('rename .data', 'install', '--switch');
    m.broken = 'rename .data';
    expect(await refused(m.do(NEW, 'install', '--back'))).toBe('rename .data failed. The two programs run again, as before');
    expect([m.runs(), m.rows(m.oldData), readNote(m.p).unfinished?.what]).toEqual([{ backend: NEW, web: NEW }, ['a', 'b', 'c'], 'switch']);
    m.broken = null;
    await m.do(NEW, 'install', '--switch');
    expect([existsSync(m.oldData), aside(), readNote(m.p).unfinished]).toEqual([false, ['finch-ledger-before-2026-12-25'], null]);
  });

  describe('something saved in the made folder by a --switch that failed, and then in the old one', () => {
    beforeEach(async () => {
      m.ways[NEW] = { webDies: 'live' };
      let [loaded, once] = [false, false];
      m.meanwhile = (step, what) => {
        if (what === 'load local.finch.plist' && !once) { once = true; m.save('only in the new'); }
        else if (what === 'load local.finch.plist') loaded = true;
        else if (loaded && what === 'write note.json') m.cutAt = step;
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
    for (const at of ['write local.finch.plist', 'rename finch.partial']) {
      await cut(at, 'install', '--switch');
      m.save(at);
      const said = await m.do(NEW, 'install', '--back');
      expect(said).not.toContain('It is kept as');
      expect([aside(), existsSync(m.p.data), existsSync(`${m.p.data}.partial`)]).toEqual([[], false, false]);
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
      const loaded = () => Object.values(m.p.labels).map((l) => m.agents.has(l));

      for (const [what, how, says] of [
        ['Ctrl-C', () => { m.stops = true; }, 'stopped'],
        ['a folder that can’t be made', () => { m.broken = 'folder old'; }, 'folder old failed'],
        ['a copy that fails', () => { m.broken = 'copy finch.sqlite3'; }, 'copy finch.sqlite3 failed'],
        ['no port', () => { m.broken = 'port'; }, 'port failed'],
        ['an old finch that can’t be started', () => { m.broken = 'start'; }, 'start failed'],
        ['an old finch that can’t open the ledger', () => { m.ways.single = { reads: '2020' }; }, "the finch from before can't open this ledger any more, or doesn't run"],
        ['a note that can’t be written', () => { m.broken = 'write note.json'; }, 'write note.json failed'],
        ['an old folder that can’t be copied to', () => { m.broken = 'copy finch'; }, 'copy finch'],
      ] as const) {
        test(`${what}: both are started again, and that is said`, async () => {
          how();
          const said = await refused(m.do(NEW, 'install', '--back'));
          expect(said).toContain(says);
          expect(said).toContain('The two programs are started again, and it is as it was before this: the backend: it ends by itself');
          expect(said).not.toContain('Nothing was changed');
          expect([loaded(), readNote(m.p).unfinished?.what ?? null]).toEqual([[true, true], null]);
          // Once what was wrong is put right, it goes back.
          m.broken = null; m.stops = false; m.ways.single = {};
          await m.do(NEW, 'install', '--back');
          expect([m.runs(), m.rows(m.oldData)]).toEqual([{ backend: null, web: 'single' }, ['a', 'b', 'c']]);
        });
      }

      test('they are well after the start: that is said', async () => {
        m.meanwhile = (_, what) => { if (what === 'unload local.finch-backend') m.ways[NEW] = {}; };
        m.stops = true;
        expect(await refused(m.do(NEW, 'install', '--back'))).toBe('stopped. The two programs run again, as before');
        expect(m.runs()).toEqual({ backend: NEW, web: NEW });
      });

      test('launchd doesn’t take one: said loudly, with the command; the other runs, and the command starts it', async () => {
        m.ways[NEW] = {};
        m.login();
        m.refuses = ['local.finch-backend'];
        m.broken = 'copy finch';
        expect(await refused(m.do(NEW, 'install', '--back'))).toEndWith("AND FINCH IS STOPPED: launchd doesn't take local.finch-backend. To start it: bun run service:install");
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
// The power goes before every single step that changes something. Then the owner logs in, and
// runs the same command again.

describe('a power cut, at any step', () => {
  type Flow = { name: string; begin(m: PlayedMac): Promise<unknown>; args: string[]; again?: string[]; commit: string; ends(m: PlayedMac): void; fails?: boolean };
  const rowsServed = (x: PlayedMac) => { const [at] = x.serving(); return at ? x.rows(at.data!) : null; };
  const flows: Flow[] = [
    { name: 'installing', begin: async (x) => { x.ledger(x.p.data); }, args: ['install'], commit: NEW, ends: (x) => expect(x.runs()).toEqual({ backend: NEW, web: NEW }) },
    { name: 'an update', begin: (x) => x.withTwo(), args: ['update'], commit: NEW, ends: (x) => expect(x.runs()).toEqual({ backend: NEW, web: NEW }) },
    { name: 'an update of one half', begin: (x) => x.withTwo(), args: ['update', 'backend'], commit: NEW, ends: (x) => expect(x.runs()).toEqual({ backend: NEW, web: OLD }) },
    { name: 'an update that goes back', begin: async (x) => { await x.withTwo(); x.ways[NEW] = { webDies: 'live' }; }, args: ['update'], commit: NEW, fails: true, ends: (x) => expect(x.runs()).toEqual({ backend: OLD, web: OLD }) },
    { name: 'an update that goes back after raising the format', begin: async (x) => { await x.withTwo(); x.ways[NEW] = { webDies: 'live', reads: '2031', raises: '2031' }; }, args: ['update'], commit: NEW, fails: true,
      // Saved after the cut, in the format only the new one reads: then that goes on.
      ends: (x) => expect(x.runs()).toEqual({ backend: x.rows(x.p.data).includes('zz') && x.format(x.p.data) === '2031' ? NEW : OLD, web: OLD }) },
    { name: 'the change to two programs', begin: async (x) => { x.withSingle(); }, args: ['install', '--switch'], commit: NEW, ends: (x) => expect([x.runs(), existsSync(x.oldData)]).toEqual([{ backend: NEW, web: NEW }, false]) },
    { name: 'that change, for a version that doesn’t run', begin: async (x) => { x.withSingle(); x.ways[NEW] = { dies: 'live' }; }, args: ['install', '--switch'], commit: NEW, fails: true, again: ['install', '--back'], ends: (x) => expect(x.runs()).toEqual({ backend: null, web: 'single' }) },
    { name: 'the way back', begin: async (x) => { x.withSingle(); await x.do(NEW, 'install', '--switch'); x.save('since'); }, args: ['install', '--back'], commit: NEW, ends: (x) => expect([x.runs(), existsSync(x.p.data)]).toEqual([{ backend: null, web: 'single' }, false]) },
  ];

  for (const flow of flows) {
    test(`${flow.name}: nothing is lost, no two ledgers are served, and the same command brings it to an end`, async () => {
      let cuts = 0;
      for (let at = 1; ; at++) {
        const x = new PlayedMac();
        try {
          await flow.begin(x);
          const rows = rowsServed(x) ?? ['a', 'b', 'c'];
          x.cutAt = x.steps + at;
          const how = await x.do(flow.commit, ...flow.args).then(() => 'done', (err: Error) => (err instanceof PowerCut ? 'cut' : 'refused'));
          if (how !== 'cut') {
            expect([at > 5, how]).toEqual([true, flow.fails ? 'refused' : 'done']);
            break;
          }
          cuts++;
          const note = `cut before step ${at}`;
          mkdirSync(x.p.agents, { recursive: true });
          x.login();
          // Whatever serves now has every row; and what was saved from here on is kept, too.
          expect([note, rowsServed(x) ?? rows]).toEqual([note, rows]);
          const more = x.serving().length > 0 ? [...rows, 'zz'] : rows;
          if (more !== rows) x.save('zz');

          for (let i = 0; i < 2; i++) await x.do(flow.commit, ...flow.args).catch((err: Error) => { if (err instanceof PowerCut) throw err; });
          if (flow.again) await x.do(flow.commit, ...flow.again).catch(() => {});
          try { flow.ends(x); } catch (err) { throw new Error(`${note}: ${(err as Error).message}\n${x.said.join('\n')}`); }
          expect([note, rowsServed(x), x.wrong, readNote(x.p).unfinished]).toEqual([note, more, [], null]);
          expect([note, readdirSync(x.p.code).filter((n) => /^trial|^lock|partial/.test(n))]).toEqual([note, []]);
          expect([note, readdirSync(x.home).filter((n) => n.endsWith('.partial'))]).toEqual([note, []]);
        } finally {
          x.remove();
        }
      }
      expect(cuts).toBeGreaterThan(5);
    }, 120_000);
  }
});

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
