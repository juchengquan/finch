// `bun run service:install` and `service:uninstall`: finch as a launchd agent (local.finch),
// started at login and restarted if it exits.
//
// Installing is refused until #1072: since #1071 finch is two programs, and the agent below
// starts only the web app (`command`). `install` is kept, and tested, as what #1072 builds on:
//
//   bun run service:install [--data <folder>] [--port <port>]
//
// It runs the build of the checkout it is installed from. Installing again from another checkout
// moves finch there: so an update is built in a folder of its own while the old one runs, and
// installing from the old folder is the way back. What isn't given stays as the installed agent
// has it, the ledger above all. A version that doesn't serve that very ledger is taken back.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export const LABEL = 'local.finch';
const LEDGER = 'finch.sqlite3';

export interface Service {
  tree: string;
  data: string;
  port: number;
  /** FINCH_* settings besides the ledger's folder. */
  env: Record<string, string>;
}

/** What answers on a port: nothing, something that doesn't reply in time, or a reply. `ledger` is
 *  the file it serves; `why` is what finch says when it serves none. */
export type Answer = { kind: 'none' } | { kind: 'silent' } | { kind: 'reply'; ledger?: string; why?: string };

/** The Mac, as far as installing needs it. */
export interface Machine {
  home: string;
  /** The agent's file as it is now, null when there is none. */
  read(): string | null;
  write(plist: string): void;
  remove(): void;
  loaded(): boolean;
  /** Switched off with `launchctl disable`: launchd would load nothing under this name. */
  disabled(): boolean;
  load(): boolean;
  /** Ends when the agent and everything it started is gone. */
  unload(): Promise<void>;
  answer(port: number): Promise<Answer>;
  /** Processes that have this ledger open. */
  holders(ledger: string): number[];
  /** Other finch servers answering on this machine: every listening port of a process whose
   *  folder is a finch, with the ledger folder it was started with (`FINCH_DB_DIR`), where it can
   *  be told. A server started by hand opens its ledger on the first request only, so `holders`
   *  misses it; and it isn't asked, since finch makes a ledger where it finds none. */
  servers(except: number): Promise<{ pid: number; port: number; data: string | null }[]>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const text = (s: string) => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

export function renderPlist({ tree, data, port, env }: Service, home: string): string {
  const settings = Object.entries(env).map(([k, v]) => `\n\t\t<key>${xml(k)}</key>\n\t\t<string>${xml(v)}</string>`).join('');
  const values: Record<string, string> = { TREE: xml(tree), DATA: xml(data), PORT: String(port), HOME: xml(home), SETTINGS: settings };
  // In one pass, so that a folder called __HOME__ stays what it is.
  return readFileSync(join(import.meta.dir, 'local.finch.plist'), 'utf8').replace(/__([A-Z]+)__/g, (_, key: string) => values[key]);
}

/** What an agent file written by `renderPlist` runs. */
export function readPlist(plist: string): Service {
  const after = (key: string) => text(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)<`).exec(plist)?.[1] ?? '');
  const env = Object.fromEntries([...plist.matchAll(/<key>(FINCH_[A-Z_]+)<\/key>\s*<string>([^<]*)</g)].map((m) => [m[1], text(m[2])]));
  const { FINCH_DB_DIR: data = '', ...rest } = env;
  return { tree: after('WorkingDirectory'), data, port: Number(/<string>-p<\/string>\s*<string>(\d+)</.exec(plist)?.[1]), env: rest };
}

export function parseArgs(args: string[]): { data?: string; port?: number } {
  const out: { data?: string; port?: number } = {};
  for (let i = 0; i < args.length; i += 2) {
    const value = args[i + 1];
    if (args[i] === '--data' && value) out.data = resolve(value);
    else if (args[i] === '--port' && /^[1-9]\d{1,4}$/.test(value ?? '') && Number(value) < 65536) out.port = Number(value);
    else throw new Error(`can't read "${[args[i], value].join(' ').trim()}"`);
  }
  return out;
}

/** Its real path, also for one that isn't there yet. */
function real(file: string): string {
  try { return realpathSync(file); } catch { /* not there */ }
  try { return join(realpathSync(dirname(file)), basename(file)); } catch { return file; }
}

/** Install `tree`'s build. Throws with what is running now when it doesn't come to that. */
export async function install(m: Machine, tree: string, args: string[], env: Record<string, string | undefined>): Promise<Service> {
  const given = parseArgs(args);
  const plist = m.read();
  const before = plist === null ? null : readPlist(plist);
  const wasLoaded = m.loaded();
  const settings = Object.entries(env).filter((e): e is [string, string] => /^FINCH_/.test(e[0]) && e[1] !== undefined);
  const fromEnv = env.FINCH_DB_DIR ? resolve(env.FINCH_DB_DIR) : undefined;
  const service: Service = {
    tree,
    data: given.data ?? before?.data ?? fromEnv ?? join(tree, '.data'),
    port: given.port ?? before?.port ?? 3000,
    env: { ...before?.env, ...Object.fromEntries(settings.filter(([k]) => k !== 'FINCH_DB_DIR')) },
  };
  // A ledger named on this computer, rather than one finch would make.
  const named = given.data !== undefined || (!before && fromEnv !== undefined);
  const ledger = join(service.data, LEDGER);

  if (!existsSync(join(tree, '.next', 'BUILD_ID'))) throw new Error(`${tree} has no build: run bun run build there first`);
  // finch makes a ledger where it finds none. That is for a Mac that has had no finch; here it
  // would look as if everything was gone.
  if ((before || named) && !existsSync(ledger)) throw new Error(`there is no ledger in ${service.data}`);
  if (m.disabled()) throw new Error(`${LABEL} is switched off: launchctl enable gui/${process.getuid!()}/${LABEL}`);

  const until = async (what: () => Promise<boolean>, seconds: number) => {
    for (const end = m.now() + seconds * 1000; ;) {
      if (await what()) return true;
      if (m.now() >= end) return false;
      await m.sleep(250);
    }
  };
  let last: Answer = { kind: 'none' };
  const start = async (text: string, serves: Service) => {
    m.write(text);
    const wanted = real(join(serves.data, LEDGER));
    return m.load() && until(async () => {
      last = await m.answer(serves.port);
      return last.kind === 'reply' && last.ledger !== undefined && real(last.ledger) === wanted;
    }, 30);
  };
  const failed = async (why: string): Promise<never> => {
    await m.unload();
    if (plist === null || before === null) {
      // The file this run wrote: left behind, launchd would load it at the next login.
      m.remove();
      throw new Error(`${why}. Nothing is installed`);
    }
    if (!wasLoaded) { m.write(plist); throw new Error(`${why}. The agent is as it was: not running`); }
    throw new Error(`${why}. ${(await start(plist, before)) ? 'The version before runs again' : 'THE VERSION BEFORE DOESN\'T ANSWER EITHER'}`);
  };

  await m.unload();
  // Looked at only now: until here it may have been the agent itself.
  const free = await until(async () => (await m.answer(service.port)).kind === 'none' && m.holders(ledger).length === 0, 5);
  if (!free) {
    const by = m.holders(ledger);
    return failed(by.length > 0 ? `another program has the ledger open (process ${by.join(', ')}): stop it first` : `something else answers on port ${service.port}: stop it first`);
  }
  // A finch started by hand that hasn't opened its ledger yet, or another finch on this one. Told
  // from its folder, never by asking: a finch with no ledger yet would make one.
  // One that can't be told (null) counts as serving it: never two servers on one ledger.
  const all = await m.servers(service.port);
  const same = all.filter((s) => s.data === null || (real(join(s.data, LEDGER)) === real(ledger) && existsSync(join(s.data, LEDGER))));
  if (same.length > 0) {
    const cannotTell = same.some((s) => s.data === null);
    return failed(`another finch (process ${same.map((s) => s.pid).join(', ')}) ${cannotTell ? 'is running and cannot be told which ledger it uses' : 'serves this ledger'}: stop it first`);
  }
  if (!(await start(renderPlist(service, m.home), service))) {
    const said = last as Answer;
    return failed(`finch from ${tree} doesn't serve the ledger${said.kind === 'reply' && said.why ? `: ${said.why}` : said.kind === 'silent' ? ': it doesn\'t reply' : ''}`);
  }
  if (m.holders(ledger).length === 0) return failed(`finch from ${tree} answers without having the ledger open`);
  return service;
}

const plistPath = (home: string) => join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);

function thisMac(): Machine {
  const home = homedir();
  const domain = `gui/${process.getuid!()}`;
  const run = (...argv: string[]) => {
    const { exitCode, stdout } = Bun.spawnSync(argv, { stdout: 'pipe', stderr: 'ignore' });
    return { ok: exitCode === 0, out: stdout.toString() };
  };
  const m: Machine = {
    home,
    read: () => (existsSync(plistPath(home)) ? readFileSync(plistPath(home), 'utf8') : null),
    write: (plist) => {
      mkdirSync(join(home, 'Library', 'Logs', 'finch'), { recursive: true });
      mkdirSync(dirname(plistPath(home)), { recursive: true });
      writeFileSync(plistPath(home), plist);
    },
    remove: () => rmSync(plistPath(home), { force: true }),
    loaded: () => run('launchctl', 'print', `${domain}/${LABEL}`).ok,
    disabled: () => new RegExp(`"${LABEL.replaceAll('.', '\\.')}" => (disabled|true)`).test(run('launchctl', 'print-disabled', domain).out),
    load: () => run('launchctl', 'bootstrap', domain, plistPath(home)).ok,
    unload: async () => {
      if (!m.loaded()) return;
      run('launchctl', 'bootout', `${domain}/${LABEL}`);
      // It goes on in the background, up to the agent's ExitTimeOut.
      for (const end = Date.now() + 40_000; m.loaded(); await Bun.sleep(250)) {
        if (Date.now() > end) throw new Error(`${LABEL} doesn't stop`);
      }
    },
    answer: async (port) => {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/db-info`, { signal: AbortSignal.timeout(5000) });
        const body = (await res.json().catch(() => ({}))) as { path?: string; error?: { message?: string } };
        return { kind: 'reply', ledger: res.ok ? body.path : undefined, why: body.error?.message };
      } catch (err) {
        return { kind: (err as Error).name === 'TimeoutError' ? 'silent' : 'none' };
      }
    },
    holders: (ledger) => run('/usr/sbin/lsof', '-t', '--', ledger).out.split('\n').filter(Boolean).map(Number),
    servers: async (except) => {
      // Who listens on this machine, and from where.
      const found: { pid: number; port: number; data: string | null }[] = [];
      let pid = 0;
      for (const line of run('/usr/sbin/lsof', '-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn').out.split('\n')) {
        if (line.startsWith('p')) pid = Number(line.slice(1));
        const n = /^n.*:(\d+)$/.exec(line);
        if (!n || Number(n[1]) === except || found.some((f) => f.pid === pid && f.port === Number(n[1]))) continue;
        // Only a finch: its folder is called frontend and holds next.config.ts.
        const dir = run('/usr/sbin/lsof', '-a', '-p', String(pid), '-d', 'cwd', '-Fn').out.split('\n').find((l) => l.startsWith('n'))?.slice(1) ?? '';
        if (basename(dir) !== 'frontend' || !existsSync(join(dir, 'next.config.ts'))) continue;
        // The server (`next-server`) keeps the environment it was started with on the process
        // above it: `bun run start`. `ps eww` prints a value with spaces bare, up to the next
        // NAME=value; a relative folder is relative to the server's own folder.
        let data: string | null = null;
        let seen = false;
        for (let p = pid, depth = 0; p > 1 && !seen && depth < 10; depth++) {
          const out = run('/bin/ps', 'eww', '-p', String(p)).out.trim();
          if (/\sPATH=/.test(out)) {
            const m = /(?:^|\s)FINCH_DB_DIR=(.*?)(?=\s+[A-Za-z_][A-Za-z0-9_]*=|$)/.exec(out.replace(/\n/g, ' '));
            data = m ? resolve(dir, m[1]) : join(dir, '.data');
            seen = true;
          }
          if (!seen) p = Number(run('/bin/ps', '-o', 'ppid=', '-p', String(p)).out.trim()) || 0;
        }
        found.push({ pid, port: Number(n[1]), data });
      }
      return found;
    },
    sleep: (ms) => Bun.sleep(ms),
    now: () => Date.now(),
  };
  return m;
}

/** Why `service:install` does nothing for now: the agent it writes starts the web app alone. */
export const NOT_YET = "service:install can't install this version yet: finch is now two programs, a backend and a web app, and this would start only the web app, without a ledger. Installing both comes with #1072. Nothing was changed";

/** The command: what it has done, to be printed. Throws when it can't or won't. */
export async function command(m: Machine, [action]: string[]): Promise<string> {
  if (action === 'install') throw new Error(NOT_YET); // before anything is asked of the Mac; `install` above is for #1072
  if (action !== 'uninstall') throw new Error('usage: bun run service:uninstall');
  await m.unload();
  m.remove();
  return `removed ${LABEL}. The ledger and the logs stay.`;
}

if (import.meta.main) {
  try {
    console.log(await command(thisMac(), process.argv.slice(2)));
  } catch (err) {
    console.error(`service: ${(err as Error).message}`);
    process.exit(1);
  }
}
