// The Mac, as far as installing finch needs it. Everything that changes something goes through
// here, so that the tests can play a Mac, and cut its power between any two steps.
import { spawn } from 'bun';
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readlinkSync, renameSync, rmSync, statfsSync, symlinkSync, unlinkSync, writeSync } from 'node:fs';
import net from 'node:net';
import { basename, dirname } from 'node:path';

export interface Answer { status: number; text: string }

/** A program started for a try. */
export interface Started {
  /** Null while it runs. */
  ended(): number | null;
  /** What it said last. */
  said(): string;
  stop(): Promise<void>;
}

export interface Mac {
  // launchd, by the agent's name or its file
  loaded(label: string): boolean;
  pid(label: string): number | null;
  /** Switched off with `launchctl disable`: launchd would load nothing under this name. */
  disabled(label: string): boolean;
  load(file: string): Promise<boolean>;
  /** Ends when the agent and what it started is gone; false when it doesn't go. */
  unload(label: string): Promise<boolean>;
  /** Stops what runs, waits for it, and starts it again; one that isn't loaded is loaded. */
  restart(label: string, file: string): Promise<boolean>;

  // files
  /** The whole text, or what was there before: never half of it. */
  write(file: string, text: string): void;
  /** Point the link at `target`, in one step. */
  link(link: string, target: string): void;
  /** Made with all above it, for this user only. */
  folder(dir: string): void;
  /** Never over something that is there. */
  rename(from: string, to: string): void;
  /** Over the file that is there, in one step. */
  replace(from: string, to: string): void;
  /** A copy of a folder with all in it, or of a file. */
  copy(from: string, to: string): void;
  remove(path: string): void;
  /** One plain file; throws when it stays. */
  removeFile(file: string): void;

  // the rest
  /** `code` is null for one that was killed. It has a process group of its own, so that a Ctrl-C
   *  in the terminal doesn't reach it: a copy or an answer of launchd's would be cut off. With
   *  `stops` it does, for what takes long and changes nothing that runs. */
  run(argv: string[], opts?: { cwd?: string; env?: Record<string, string>; stops?: boolean }): { ok: boolean; out: string; code: number | null };
  ask(url: string, opts?: { method?: string; headers?: Record<string, string>; body?: string; ms?: number }): Promise<Answer | null>;
  start(argv: string[], opts: { cwd: string; env: Record<string, string> }): Started;
  freePort(): Promise<number>;
  /** Whether anything listens there on this machine. */
  taken(port: number): Promise<boolean>;
  /** Processes that have the file open. */
  holders(file: string): number[];
  /** Bytes free where `dir` is, or will be. */
  free(dir: string): number;
  /** When the process began, in the same words whoever asks; null when there is none. */
  born(pid: number): string | null;
  sleep(ms: number): Promise<void>;
  now(): number;
}

/** What every program finch starts gets, and nothing else of the shell's. */
export const PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

/** `run` is given only by a test. */
export function thisMac(runs?: Mac['run']): Mac {
  const domain = `gui/${process.getuid!()}`;
  const run: Mac['run'] = runs ?? ((argv, { cwd, env, stops = false } = {}) => {
    const p = Bun.spawnSync(argv, { cwd, env: env ?? process.env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', detached: !stops });
    return { ok: p.exitCode === 0, out: `${p.stdout}${p.stderr}`, code: p.signalCode ? null : p.exitCode };
  });
  /** For what may run twice: what only reads, and launchctl's stop, which gives an agent one signal
   *  however often it is asked. In its first moment a command is in this one's process group
   *  still, and a Ctrl-C then kills it before it did anything: a stop that was never asked for
   *  would be waited for in vain. */
  const again: Mac['run'] = (argv, opts) => {
    let r = run(argv, opts);
    for (let i = 0; i < 4 && r.code === null; i++) r = run(argv, opts);
    return r;
  };
  /** What a program says, or null when it ends with `no`, its way to say that there is none.
   *  Anything else is no answer, and must not be taken for one. */
  const says = (argv: string[], no: (r: { code: number | null; out: string }) => boolean, env?: Record<string, string>): string | null => {
    const r = again(argv, { env });
    if (r.ok) return r.out;
    if (no(r)) return null;
    throw new Error(`${basename(argv[0])} gave no answer (${r.code ?? 'it was stopped'})`);
  };
  const info = (label: string) => says(['/bin/launchctl', 'print', `${domain}/${label}`], (r) => r.code === 113);
  const synced = (path: string) => { const fd = openSync(path, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } };
  const mac: Mac = {
    loaded: (label) => info(label) !== null,
    pid: (label) => Number(/^\tpid = (\d+)$/m.exec(info(label) ?? '')?.[1]) || null,
    disabled: (label) => new RegExp(`"${label.replaceAll('.', '\\.')}" => (disabled|true)`).test(says(['/bin/launchctl', 'print-disabled', domain], () => false)!),
    load: async (file) => {
      // Just after an agent went, launchd refuses the same name for a moment.
      for (let i = 0; i < 20; i++) {
        if (run(['/bin/launchctl', 'bootstrap', domain, file]).ok || mac.loaded(basename(file, '.plist'))) return true;
        await mac.sleep(250);
      }
      return false;
    },
    unload: async (label) => {
      again(['/bin/launchctl', 'bootout', `${domain}/${label}`]);
      // It goes on in the background, up to the agent's ExitTimeOut.
      for (const end = mac.now() + 40_000; mac.loaded(label); await mac.sleep(100)) if (mac.now() > end) return false;
      return true;
    },
    restart: async (label, file) => {
      // One that has just crashed is in launchd's pause, and a kickstart would sit that out.
      if (mac.pid(label) === null) return (await mac.unload(label)) && mac.load(file);
      return again(['/bin/launchctl', 'kickstart', '-k', `${domain}/${label}`]).ok;
    },

    write: (file, text) => {
      mkdirSync(dirname(file), { recursive: true });
      const fd = openSync(`${file}.new`, 'w', 0o600);
      try { writeSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(`${file}.new`, file);
      synced(dirname(file));
    },
    link: (link, target) => {
      rmSync(`${link}.new`, { force: true });
      symlinkSync(target, `${link}.new`);
      renameSync(`${link}.new`, link);
      synced(dirname(link));
    },
    folder: (dir) => { mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700); },
    rename: (from, to) => {
      if (existsSync(to)) throw new Error(`${to} is there already`);
      mac.replace(from, to);
    },
    replace: (from, to) => {
      synced(from);
      renameSync(from, to);
      synced(dirname(to));
    },
    copy: (from, to) => {
      const { ok, out } = run(['/bin/cp', '-Rpc', from, to]);
      if (!ok) throw new Error(`copying ${from} failed: ${out.trim().split('\n').at(-1)}`);
    },
    remove: (path) => rmSync(path, { recursive: true, force: true }),
    removeFile: (file) => unlinkSync(file),

    run,
    ask: async (url, { method, headers, body, ms = 10_000 } = {}) => {
      // Not bun's own fetch: that sends even 127.0.0.1 through the proxy of http_proxy, and with it
      // the whole ledger. It reads the setting at its start, and nothing takes it back.
      const p = spawn(['/usr/bin/curl', '-q', '--noproxy', '*', '-sS', '--globoff', '--max-time', String(ms / 1000), '-w', '\\n%{http_code}',
        ...(method ? ['-X', method] : []), ...Object.entries(headers ?? {}).flatMap(([k, v]) => ['-H', `${k}: ${v}`]), ...(body === undefined ? [] : ['--data-binary', '@-']), url,
      ], { stdin: body === undefined ? 'ignore' : new Blob([body]), stdout: 'pipe', stderr: 'ignore', detached: true });
      const out = await new Response(p.stdout).text();
      if ((await p.exited) !== 0) return null;
      const end = out.lastIndexOf('\n');
      return { status: Number(out.slice(end + 1)), text: out.slice(0, end) };
    },
    start: (argv, { cwd, env }) => {
      let said = '';
      // A group of its own, so that all it starts ends with it; and its input closes when this
      // ends in whatever way, which stops it as well (scripts/stop-with-parent.mjs).
      const p = spawn(argv, { cwd, env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', detached: true });
      for (const stream of [p.stdout, p.stderr]) void (async () => { for await (const part of stream as unknown as AsyncIterable<Uint8Array>) said = (said + new TextDecoder().decode(part)).slice(-4000); })().catch(() => {});
      const signal = (s: NodeJS.Signals) => { try { process.kill(-p.pid, s); } catch { /* gone */ } };
      return {
        ended: () => p.exitCode ?? (p.signalCode ? 1 : null),
        said: () => said.trim(),
        stop: async () => {
          signal('SIGTERM');
          const late = setTimeout(() => signal('SIGKILL'), 10_000);
          await p.exited;
          clearTimeout(late);
          signal('SIGKILL');
        },
      };
    },
    freePort: () => new Promise((done, fail) => {
      const s = net.createServer().once('error', fail).listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => done(port)); });
    }),
    taken: (port) => new Promise((done) => {
      const s = net.connect({ port, host: '127.0.0.1' }).once('connect', () => { s.destroy(); done(true); }).once('error', () => done(false));
    }),
    holders: (file) => (says(['/usr/sbin/lsof', '-w', '-t', '--', file], (r) => r.code === 1 && r.out.trim() === '') ?? '').split('\n').filter((l) => /^\d+$/.test(l)).map(Number),
    free: (dir) => { let at = dir; while (!existsSync(at)) at = dirname(at); const s = statfsSync(at); return s.bavail * s.bsize; },
    // ps writes the time in the language and the time zone of whoever asks, and two runs can have others.
    born: (pid) => says(['/bin/ps', '-o', 'lstart=', '-p', String(pid)], (r) => r.code === 1, { LC_ALL: 'C', TZ: 'UTC' })?.trim() || null,
    sleep: (ms) => Bun.sleep(ms),
    now: () => Date.now(),
  };
  return mac;
}

/** What a link points at, or null. */
export const pointsAt = (link: string): string | null => { try { return readlinkSync(link); } catch { return null; } };
export const textOf = (file: string): string | null => { try { return readFileSync(file, 'utf8'); } catch { return null; } };
