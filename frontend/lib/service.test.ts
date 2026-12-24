// finch as a launchd agent: what is written for it, and installing it on a Mac that is played
// here, with one ledger that must never be swapped for an empty one or opened twice.
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { command, install, NOT_YET, parseArgs, readPlist, renderPlist, type Answer, type Machine, type Service } from '../scripts/service';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'finch-service-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const at = (name: string) => join(root, name);
const folder = (name: string, file?: string) => {
  mkdirSync(at(name), { recursive: true });
  if (file) { mkdirSync(join(at(name), file, '..'), { recursive: true }); writeFileSync(join(at(name), file), 'x'); }
  return at(name);
};
const [old, next, ledgers, empty] = [folder('old', '.next/BUILD_ID'), folder('next', '.next/BUILD_ID'), folder('ledger', 'finch.sqlite3'), folder('empty')];

describe('the agent’s file', () => {
  const odd: Service = { tree: '/a/R&D <1>', data: '/b/__HOME__/.data', port: 3005, env: { FINCH_ALLOWED_HOSTS: 'a&b' } };
  const plist = renderPlist(odd, '/Users/x');

  test('runs the start script, which answers this machine only, comes back after a crash and has time to finish', async () => {
    const args = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist)![1];
    expect([...args.matchAll(/<string>(.*?)</g)].map((m) => m[1])).toEqual(['/opt/homebrew/bin/bun', 'run', 'start', '-p', '3005']);
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>ExitTimeOut<\/key>\s*<integer>30</);
    const { scripts } = await Bun.file(join(import.meta.dir, '../package.json')).json();
    expect(scripts.start).toMatch(/ipv4first next start -H localhost$/);
  });

  test('names are written as they are and read back the same', () => {
    expect(readPlist(plist)).toEqual(odd);
    expect(plist).toContain('<string>/a/R&amp;D &lt;1&gt;</string>');
    expect(plist.replace('/b/__HOME__', '')).not.toMatch(/__[A-Z]+__|undefined/);
  });
});

test('arguments: a folder and a port; anything else is refused', () => {
  expect(parseArgs(['--port', '3005', '--data', '/l'])).toEqual({ data: '/l', port: 3005 });
  for (const wrong of [['--data'], ['--port', 'x'], ['--port', '70000'], ['--dta', '/l'], ['/l']]) expect(() => parseArgs(wrong)).toThrow(/can't read/);
});

describe('installing', () => {
  let file: string | null;
  let running: Service | null;
  /** Servers that aren't the agent: port and ledger. */
  let others: { port: number; ledger: string; idle?: boolean; why?: string }[];
  /** What a folder's build does once it runs; it serves its ledger unless said here. */
  let builds: Record<string, Answer>;
  let clock: number;
  let disabled: boolean;
  let otherFinch: { pid: number; port: number; data: string | null }[];
  /** The ledgers that had two servers at once. */
  let shared: string[];
  /** The agent's server answers without holding the ledger open. */
  let noHold = false;
  const mac: Machine = {
    home: '/Users/x',
    read: () => file,
    write: (p) => { file = p; },
    remove: () => { file = null; },
    loaded: () => running !== null,
    disabled: () => disabled,
    load: () => {
      running = readPlist(file!);
      if (others.some((o) => o.ledger === `${running!.data}/finch.sqlite3`)) shared.push(running.data);
      return true;
    },
    unload: async () => { running = null; },
    answer: async (port) => {
      const other = others.find((o) => o.port === port);
      if (other) return { kind: 'reply', ledger: other.ledger, why: other.why };
      if (running?.port !== port) return { kind: 'none' };
      if (builds[running.tree]?.kind === 'silent') clock += 5000;
      return builds[running.tree] ?? { kind: 'reply', ledger: `${running.data}/finch.sqlite3` };
    },
    servers: async (except) => otherFinch.filter((s) => s.port !== except),
    holders: (l) => (noHold && running && `${running.data}/finch.sqlite3` === l ? [] : [...others.filter((o) => o.ledger === l && !o.idle).map(() => 77), ...(running && `${running.data}/finch.sqlite3` === l ? [88] : [])]),
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
  };
  const before = { tree: old, data: ledgers, port: 3000, env: { FINCH_FETCH_RATES: '0' } };
  beforeEach(() => {
    [file, running, others, builds, clock, disabled, shared, otherFinch, noHold] = [renderPlist(before, '/Users/x'), before, [], {}, 0, false, [], [], false];
  });
  const update = (args: string[] = [], env = {}) => install(mac, next, args, env);

  test('another version takes over, on the same ledger, port and settings', async () => {
    expect(await update()).toEqual({ ...before, tree: next });
    expect(running).toEqual({ ...before, tree: next });
    expect((await update([], { FINCH_FETCH_RATES: '1', FINCH_DB_DIR: empty, PATH: '/x' })).env).toEqual({ FINCH_FETCH_RATES: '1' });
    expect(running!.data).toBe(ledgers);
  });

  test('also from an agent that isn’t loaded', async () => {
    running = null;
    expect((await update()).data).toBe(ledgers);
  });

  test('a folder without a ledger is refused before anything stops', async () => {
    await expect(update(['--data', empty])).rejects.toThrow('there is no ledger');
    await expect(update(['--data', at('nowhere')])).rejects.toThrow('there is no ledger');
    expect(running).toEqual(before);
  });

  test('only a Mac without finch gets a new ledger', async () => {
    [file, running] = [null, null];
    expect(await update()).toEqual({ tree: next, data: join(next, '.data'), port: 3000, env: {} });
  });

  test('no build, or an agent that is switched off: refused before anything stops', async () => {
    await expect(install(mac, empty, [], {})).rejects.toThrow('has no build');
    disabled = true;
    await expect(update()).rejects.toThrow('switched off');
    expect(running).toEqual(before);
  });

  for (const [what, does, says] of [
    ['doesn’t answer', { kind: 'none' }, /doesn't serve the ledger\. The version before runs again/],
    ['never replies', { kind: 'silent' }, /doesn't reply\. The version before runs again/],
    ['refuses the ledger', { kind: 'reply', why: 'made by a newer finch' }, /made by a newer finch\. The version before runs again/],
    ['serves another ledger', { kind: 'reply', ledger: '/tmp/finch.sqlite3' }, /The version before runs again/],
  ] as [string, Answer, RegExp][]) {
    test(`a version that ${what} is taken back`, async () => {
      builds[next] = does;
      await expect(update()).rejects.toThrow(says);
      expect([running, readPlist(file!)]).toEqual([before, before]);
      expect(clock).toBeLessThan(60_000);
    });
  }

  test('when the one before doesn’t answer either, it says so', async () => {
    builds = { [next]: { kind: 'none' }, [old]: { kind: 'silent' } };
    await expect(update()).rejects.toThrow('DOESN\'T ANSWER EITHER');
  });

  test('a finch that cannot be told which ledger it uses is refused, never skipped', async () => {
    [file, running] = [null, null];
    // Its folder could be anything; without knowing it, count it as using this ledger.
    otherFinch = [{ pid: 57, port: 3094, data: null }];
    await expect(update(['--data', ledgers])).rejects.toThrow('another finch (process 57) is running and cannot be told which ledger it uses: stop it first');
    // One known to serve it and one unknown: both named, the unknown still says why.
    otherFinch = [{ pid: 58, port: 3095, data: ledgers }, { pid: 57, port: 3094, data: null }];
    await expect(update(['--data', ledgers])).rejects.toThrow('another finch (process 58, 57) is running and cannot be told which ledger it uses: stop it first');
    expect([file, running]).toEqual([null, null]);
    otherFinch = [];
  });

  test('a failed first install leaves no agent file behind', async () => {
    [file, running] = [null, null];
    builds[next] = { kind: 'none' };
    await expect(update(['--data', ledgers])).rejects.toThrow("Nothing is installed");
    expect([file, running]).toEqual([null, null]);
    // With nothing given, a Mac without finch gets a new ledger; this one fails to serve it and is removed.
    await expect(update()).rejects.toThrow("doesn't serve the ledger. Nothing is installed");
    expect(file).toBeNull();
    delete builds[next];
    expect(await update(['--data', ledgers])).toEqual({ tree: next, data: ledgers, port: 3000, env: {} });
  });

  test('FINCH_DB_DIR in the environment names the ledger, as --data does', async () => {
    [file, running] = [null, null];
    expect((await update([], { FINCH_DB_DIR: ledgers, FINCH_FETCH_RATES: '0' })).data).toBe(ledgers);
    [file, running] = [null, null];
    await expect(update([], { FINCH_DB_DIR: empty })).rejects.toThrow('there is no ledger');
    expect(await update(['--data', ledgers], { FINCH_DB_DIR: empty })).toMatchObject({ data: ledgers, env: {} });
  });

  test('a finch started by hand that hasn’t opened its ledger is found too, without asking it', async () => {
    otherFinch = [{ pid: 55, port: 3091, data: ledgers }];
    [file, running] = [null, null];
    others = [{ port: 3091, ledger: `${ledgers}/finch.sqlite3`, idle: true }];
    let asked = 0;
    const answer = mac.answer; mac.answer = async (p) => { if (p === 3091) asked++; return answer(p); };
    try {
      await expect(update(['--data', ledgers])).rejects.toThrow('another finch (process 55) serves this ledger: stop it first');
      expect(asked).toBe(0);
      // A folder with no ledger yet: that finch would make one, it isn't ours, and it isn't asked.
      otherFinch = [{ pid: 56, port: 3092, data: empty }];
      others = [];
      expect((await update(['--data', ledgers])).data).toBe(ledgers);
      expect(existsSync(`${empty}/finch.sqlite3`)).toBe(false);
      expect(asked).toBe(0);
    } finally { mac.answer = answer; otherFinch = []; }
  });

  test('the installed agent’s ledger is gone, and it isn’t loaded: refused, the file kept', async () => {
    rmSync(`${ledgers}/finch.sqlite3`); running = null;
    await expect(update()).rejects.toThrow('there is no ledger');
    expect(readPlist(file!)).toEqual(before);
    writeFileSync(`${ledgers}/finch.sqlite3`, 'x');
  });

  test('a failed update from an agent that wasn’t running leaves it not running', async () => {
    running = null; builds[next] = { kind: 'none' };
    await expect(update()).rejects.toThrow('The agent is as it was: not running');
    expect([running, readPlist(file!)]).toEqual([null, before]);
  });

  test('a finch that answers without having the ledger open is not taken for it', async () => {
    otherFinch = [];
    noHold = true;
    await expect(update()).rejects.toThrow('answers without having the ledger open');
    expect(running).toEqual(before);
  });

  test('a server started by hand on the same ledger: never two at once', async () => {
    others = [{ port: 3091, ledger: `${ledgers}/finch.sqlite3` }];
    [file, running] = [null, null];
    await expect(update(['--data', ledgers])).rejects.toThrow('another program has the ledger open (process 77)');
    expect([running, shared]).toEqual([null, []]);
  });

  test('something else on the port: its answer is not taken for finch’s', async () => {
    others = [{ port: 3000, ledger: '/other/finch.sqlite3' }];
    await expect(update(['--port', '3000'])).rejects.toThrow('port 3000');
    others = [{ port: 4000, ledger: '/other/finch.sqlite3' }];
    await expect(update(['--port', '4000'])).rejects.toThrow('something else answers on port 4000: stop it first. The version before runs again');
    expect(running).toEqual(before);
  });
});

describe('the command, until both programs can be installed (#1072)', () => {
  /** A Mac that notes whatever is asked of it. */
  const watched = () => {
    const asked: string[] = [];
    const m = new Proxy({} as Machine, { get: (_, name) => async () => { asked.push(String(name)); } });
    return { m, asked };
  };

  test('install refuses, says why, and doesn’t even look at the Mac', async () => {
    for (const args of [['install'], ['install', '--data', ledgers, '--port', '3000']]) {
      const { m, asked } = watched();
      await expect(command(m, args)).rejects.toThrow(NOT_YET);
      expect(asked).toEqual([]);
    }
    expect(NOT_YET).toContain('#1072');
  });

  test('uninstall still removes the agent; anything else does nothing', async () => {
    const { m, asked } = watched();
    expect(await command(m, ['uninstall'])).toContain('removed local.finch');
    expect(asked).toEqual(['unload', 'remove']);
    const other = watched();
    for (const args of [[], ['update']]) await expect(command(other.m, args)).rejects.toThrow('usage');
    expect(other.asked).toEqual([]);
  });
});
