// A Mac that is played, for the installer (scripts/service/): its files are real, in a temporary
// folder, and so are its ledgers, small SQLite files. launchd, the programs it runs and what they
// answer are played here. It can lose its power before any step that changes something, and
// notes what must never happen, whatever the installer does.
import { Database } from 'bun:sqlite';
import JSZip from 'jszip';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { API_VERSION_HEADER } from '@/shared/api/version';
import { parse } from '../scripts/service/agents';
import type { Answer, Mac } from '../scripts/service/mac';
import { placesOf, type Half } from '../scripts/service/places';
import { folderOf, type Build } from '../scripts/service/versions';
import { command } from '../scripts/service';

export class PowerCut extends Error {}

/** What a commit's programs do. Where nothing is said they are well. */
export interface Ways {
  api?: number;
  /** The backend ends right away; `live` only under launchd, so that the try passes. */
  dies?: boolean | 'live';
  /** It runs and never answers. */
  silent?: boolean | 'live';
  /** The newest format it reads, and the one it makes of a ledger it opens. */
  reads?: string;
  raises?: string;
  /** It misreads the ledger, or finds problems in it. */
  loses?: boolean | 'live';
  problems?: number | { live: number };
  /** It takes no saves. */
  deaf?: boolean | 'live';
  webDies?: boolean | 'live';
}

interface Program {
  pid: number;
  kind: Half | 'single';
  port: number;
  version: string | null;
  ways: Ways;
  /** The ledger's folder; null for the web app. */
  data: string | null;
  state: 'open' | 'refused' | 'none';
  live: boolean;
  alive: boolean;
}

const FORMAT = '2026-12-20';
const on = (way: boolean | 'live' | undefined, live: boolean) => way === true || (way === 'live' && live);

export class PlayedMac {
  readonly home = realpathSync(mkdtempSync(join(tmpdir(), 'finch-played-')));
  readonly p = placesOf(this.home, {});
  readonly tree = join(this.home, 'code/finch-live/frontend');
  readonly oldData = join(this.home, 'code/finch/frontend/.data');
  /** By commit. */
  ways: Record<string, Ways> = {};
  said: string[] = [];
  /** What must never happen. */
  wrong: string[] = [];
  programs: Program[] = [];
  agents = new Map<string, Program | null>();
  off: string[] = [];
  /** Changes done so far, and before which one the power goes. */
  steps = 0;
  cutAt = Infinity;
  dead = false;
  clock = Date.parse('2026-12-25T10:00:00Z');
  freeBytes = 100 * 1024 ** 3;
  /** Called before each step, with its number: something else that happens at that moment. */
  meanwhile: (step: number, what: string) => void = () => {};
  /** The next copy of a ledger folder comes out damaged. */
  breaksCopy = false;
  /** The step, by how it begins, that fails, as on a full disk. `port` and `start` as well. */
  broken: string | null = null;
  /** One step, by its number, that fails so: no power cut, just an error, and only once. */
  failAt = Infinity;
  /** Agents that launchd doesn't take. */
  refuses: string[] = [];
  /** Agents that don't stop. */
  stays: string[] = [];
  /** The step from which on what is stopped there doesn't stop. */
  stayAt = Infinity;
  /** A folder that is on another disk: nothing is renamed out of it, or into it. */
  otherDisk: string | null = null;
  /** The settings of whoever runs the command. */
  env: Record<string, string> = {};
  /** Ctrl-C was pressed: it is heard where nothing has been changed yet. */
  stops = false;
  /** Files that can't be deleted. */
  stuck: string[] = [];
  /** Processes of others: number and when it began. */
  others = new Map<number, string>();
  strangers: { port?: number; ledger?: string }[] = [];
  private nextPid = 1000;
  private copies = 0;

  remove(): void { rmSync(this.home, { recursive: true, force: true }); }

  // --- ledgers ---------------------------------------------------------------------------

  ledger(dir: string, rows: string[] = ['a', 'b', 'c']): void {
    mkdirSync(join(dir, 'attachments'), { recursive: true });
    writeFileSync(join(dir, 'attachments/receipt.pdf'), 'a receipt');
    const db = new Database(join(dir, 'finch.sqlite3'));
    db.run('CREATE TABLE db_metadata (id INTEGER, instance_id TEXT, change_count INTEGER, lineage TEXT, history_unknown INTEGER, min_reader_version TEXT)');
    db.run('CREATE TABLE entries (id TEXT)');
    db.run('INSERT INTO db_metadata VALUES (1, ?, 5, \'{}\', 0, ?)', [`file-${++this.copies}`, FORMAT]);
    for (const row of rows) db.run('INSERT INTO entries VALUES (?)', [row]);
    db.close();
  }
  private db<T>(dir: string, fn: (db: Database) => T): T {
    const db = new Database(join(dir, 'finch.sqlite3'));
    try { return fn(db); } finally { db.close(); }
  }
  rows = (dir: string): string[] => this.db(dir, (db) => (db.query('SELECT id FROM entries ORDER BY id').all() as { id: string }[]).map((r) => r.id));
  format = (dir: string): string => this.db(dir, (db) => (db.query('SELECT min_reader_version v FROM db_metadata').get() as { v: string }).v);

  /** What the owner's pages reach: the old finch, or the backend. */
  serving(): Program[] { return this.programs.filter((x) => x.alive && x.live && x.data !== null && x.state === 'open'); }
  /** The owner saves something, in whatever serves. */
  save(row: string): void {
    const [at] = this.serving();
    if (!at) throw new Error('nothing serves');
    this.db(at.data!, (db) => { db.run('INSERT INTO entries VALUES (?)', [row]); db.run('UPDATE db_metadata SET change_count = change_count + 1'); });
  }
  /** The owner imports or restores something: another ledger in its place. */
  replace(): void { this.db(this.serving()[0].data!, (db) => db.run("UPDATE db_metadata SET instance_id = 'another'")); }

  // --- programs --------------------------------------------------------------------------

  private begin(kind: Half | 'single', at: { root: string; port: number; data: string | null; live: boolean }): Program {
    const file = join(at.root, 'fake.json');
    const fake = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { commit: string }) : null;
    const ways = this.ways[fake?.commit ?? 'single'] ?? {};
    const x: Program = { pid: this.nextPid++, kind, port: at.port, version: fake ? basename(at.root) : null, ways, data: kind === 'web' ? null : at.data, state: 'none', live: at.live, alive: true };
    this.programs.push(x);
    if (this.programs.some((o) => o !== x && o.alive && o.port === x.port)) x.alive = false;
    if (on(kind === 'web' ? ways.webDies : ways.dies, at.live)) x.alive = false;
    if (!x.alive || x.data === null) return x;
    const ledger = join(x.data, 'finch.sqlite3');
    if (!existsSync(ledger)) {
      if (kind === 'backend' && !existsSync(x.data)) { x.alive = false; return x; }
      if (kind === 'single' && at.live) this.wrong.push('the old finch made a new ledger');
      this.ledger(x.data, ['sample']);
    }
    if (this.programs.some((o) => o !== x && o.alive && o.state === 'open' && o.data === x.data)) { this.wrong.push(`two programs on ${x.data}`); x.alive = false; return x; }
    x.state = this.format(x.data) > (ways.reads ?? FORMAT) ? 'refused' : 'open';
    if (x.state === 'open' && ways.raises) this.db(x.data, (db) => db.run('UPDATE db_metadata SET min_reader_version = ?', [ways.raises!]));
    const serving = this.serving();
    if (at.live && serving.some((o) => o.kind === 'single') && serving.some((o) => o.kind === 'backend')) this.wrong.push('the old finch and the new backend both serve');
    return x;
  }
  private startAgent(text: string): Program {
    const { folder, args, env } = parse(text);
    if (folder === this.tree) return this.begin('single', { root: this.tree, port: Number(args.at(-1)), data: env.FINCH_DB_DIR, live: true });
    // As launchd does: the link is followed when the program starts.
    const kind = basename(folder) === 'backend' ? 'backend' : 'web';
    return this.begin(kind, { root: realpathSync(dirname(folder)), port: kind === 'web' ? Number(args.at(-1)) : Number(env.FINCH_PORT), data: env.FINCH_DB_DIR ?? null, live: true });
  }

  /** The power is back and the owner has logged in: launchd starts every file it finds. */
  login(): void {
    this.dead = false; this.cutAt = Infinity;
    for (const x of this.programs) x.alive = false;
    this.agents.clear();
    for (const f of readdirSync(this.p.agents).filter((n) => n.endsWith('.plist')).sort()) {
      const text = readFileSync(join(this.p.agents, f), 'utf8');
      this.agents.set(parse(text).label, this.startAgent(text));
    }
  }

  private async answer(url: string, opts: Parameters<Mac['ask']>[1] = {}): Promise<Answer | null> {
    const { port, pathname } = new URL(url);
    if (this.strangers.some((s) => s.port === Number(port))) return { status: 200, text: 'something else' };
    const x = this.programs.find((o) => o.alive && o.port === Number(port));
    if (!x || (x.kind !== 'web' && on(x.ways.silent, x.live))) return null;
    const path = pathname.replace(/^\/finch(?=\/)/, '');
    const give = (body: unknown, status = 200) => ({ status, text: JSON.stringify(body) });
    if (!path.startsWith('/api/')) return x.kind !== 'backend' && path === '/accounts' ? { status: 200, text: `<html>build of ${x.version}</html>` } : { status: 404, text: '' };
    if (x.kind === 'web') return { status: 404, text: '' };
    const api = this.apiOf(x);
    if (path === '/api/health') return x.kind === 'single' ? { status: 404, text: '' } : give({ build: x.version, apiVersion: api, ledger: x.state === 'open' ? { state: 'open' } : { state: 'refused', code: 'error.ledgerRefused.needsNewerApp' } });
    if (path === '/api/mutate') return on(x.ways.deaf, x.live) ? { status: 500, text: '' } : (opts.headers?.[API_VERSION_HEADER] ?? String(api)) !== String(api) ? { status: 409, text: '' } : { status: 400, text: '' };
    const dir = x.data!;
    if (path === '/api/restore-backup') {
      const { name } = JSON.parse(opts.body!) as { name: string };
      const zip = await JSZip.loadAsync(readFileSync(join(dir, name)));
      writeFileSync(join(dir, 'finch-restored-over.kept.finch.bak'), await this.pack(dir));
      writeFileSync(join(dir, 'finch.sqlite3'), await zip.file('finch.sqlite3')!.async('uint8array'));
      x.state = this.format(dir) > (x.ways.reads ?? FORMAT) ? 'refused' : 'open';
      return give({ ok: true });
    }
    if (x.state !== 'open') return give({ error: { code: 'error.ledgerRefused.needsNewerApp' } }, 409);
    if (path === '/api/backups') {
      // As the backend names it: by the time, and a number for two in one second.
      const at = new Date(this.clock).toISOString().replace(/[:.]/g, '-').replace(/-(\d{3})Z$/, 'Z');
      let file = join(dir, `finch-${at}.kept.finch.bak`);
      for (let n = 2; existsSync(file); n++) file = join(dir, `finch-${at}-${n}.kept.finch.bak`);
      writeFileSync(file, await this.pack(dir));
      return give({ path: file, created: true });
    }
    const rows = this.rows(dir).slice(on(x.ways.loses, x.live) ? 1 : 0);
    if (path === '/api/state') return give({ transactions: rows.map((id) => ({ id, amount: 1 })), accounts: [{ id: 'acc', balance: rows.length }], budgets: [], scheduled: [], ledgers: [{ id: 'l' }] });
    const { problems = 0 } = x.ways;
    if (path === '/api/db-info') return give({ path: join(dir, 'finch.sqlite3'), audit: { problemCount: typeof problems === 'number' ? problems : x.live ? problems.live : 0 } });
    return { status: 404, text: '' };
  }
  private apiOf = (x: Program): number => x.ways.api ?? 1;
  private async pack(dir: string): Promise<Uint8Array> {
    const zip = new JSZip();
    zip.file('finch.sqlite3', readFileSync(join(dir, 'finch.sqlite3')));
    return zip.generateAsync({ type: 'uint8array' });
  }

  // --- what the installer sees -----------------------------------------------------------

  private step(what: string): void {
    this.awake();
    this.steps += 1;
    this.meanwhile(this.steps, what);
    if (this.steps === this.cutAt) { this.dead = true; for (const x of this.programs) x.alive = false; throw new PowerCut(what); }
    if (this.steps === this.failAt) throw new Error(`no space left (${what})`);
    this.fault(what);
  }
  private fault(what: string): void { if (this.broken !== null && what.startsWith(this.broken)) throw new Error(`${what} failed`); }
  private awake(): void { if (this.dead) throw new PowerCut('no power'); }

  readonly mac: Mac = {
    loaded: (l) => { this.awake(); return this.agents.has(l); },
    pid: (l) => { this.awake(); const x = this.agents.get(l); return x?.alive ? x.pid : null; },
    disabled: (l) => this.off.includes(l),
    load: async (file) => {
      this.step(`load ${basename(file)}`);
      if (!existsSync(file)) return false;
      const text = readFileSync(file, 'utf8');
      const { label } = parse(text);
      if (this.refuses.includes(label)) return false;
      if (!this.agents.has(label)) this.agents.set(label, this.startAgent(text));
      return true;
    },
    unload: async (l) => { this.step(`unload ${l}`); if (this.steps === this.stayAt) this.stays.push(l); if (this.stays.includes(l) && this.agents.has(l)) return false; const x = this.agents.get(l); if (x) x.alive = false; this.agents.delete(l); return true; },
    restart: async (l, file) => {
      this.step(`restart ${l}`);
      const x = this.agents.get(l); if (x) x.alive = false;
      this.agents.set(l, this.startAgent(readFileSync(file, 'utf8')));
      return true;
    },
    write: (file, text) => { this.step(`write ${basename(file)}`); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); },
    link: (l, to) => { this.step(`link ${basename(l)}`); rmSync(l, { force: true }); symlinkSync(to, l); },
    folder: (dir) => { this.step(`folder ${basename(dir)}`); mkdirSync(dir, { recursive: true }); chmodSync(dir, 0o700); },
    rename: (from, to) => { this.step(`rename ${basename(from)}`); if (existsSync(to)) throw new Error(`${to} is there already`); if (this.otherDisk && from.startsWith(this.otherDisk) !== to.startsWith(this.otherDisk)) throw new Error('EXDEV: cross-device link not permitted'); renameSync(from, to); },
    replace: (from, to) => { this.step(`replace ${basename(to)}`); renameSync(from, to); },
    copy: (from, to) => { this.step(`copy ${basename(from)}`); cpSync(from, to, { recursive: true }); if (this.breaksCopy) { writeFileSync(join(to, 'finch.sqlite3'), 'damaged'); this.breaksCopy = false; } },
    remove: (path) => { if (!existsSync(path)) { this.awake(); return; } this.step(`remove ${basename(path)}`); rmSync(path, { recursive: true, force: true }); },
    removeFile: (file) => { this.step(`delete ${basename(file)}`); if (this.stuck.includes(basename(file))) throw Object.assign(new Error('no'), { code: 'EPERM' }); unlinkSync(file); },
    run: (argv, opts) => {
      this.awake();
      if (argv[0] !== '/usr/bin/unzip') throw new Error(`the played Mac has no ${argv[0]}`);
      const r = Bun.spawnSync(argv, { cwd: opts?.cwd, stdout: 'pipe', stderr: 'pipe' });
      return { ok: r.exitCode === 0, out: `${r.stdout}${r.stderr}`, code: r.exitCode };
    },
    ask: async (url, opts) => { this.awake(); return this.answer(url, opts); },
    start: (argv, { cwd, env }) => {
      this.awake();
      this.fault('start');
      const kind = cwd === this.tree ? 'single' : basename(cwd) === 'backend' ? 'backend' : 'web';
      const x = this.begin(kind, { root: kind === 'single' ? this.tree : dirname(cwd), port: kind === 'backend' ? Number(env.FINCH_PORT) : Number(argv.at(-1)), data: env.FINCH_DB_DIR ?? null, live: false });
      return { ended: () => (x.alive ? null : 1), said: () => '', stop: async () => { x.alive = false; } };
    },
    freePort: async () => { this.awake(); this.fault('port'); return 20000 + this.nextPid; },
    taken: async (port) => { this.awake(); return this.strangers.some((s) => s.port === port) || this.programs.some((x) => x.alive && x.port === port); },
    holders: (file) => { this.awake(); return [...this.programs.filter((x) => x.alive && x.state === 'open' && join(x.data!, 'finch.sqlite3') === file).map((x) => x.pid), ...this.strangers.filter((s) => s.ledger === file).map(() => 77)]; },
    free: () => this.freeBytes,
    born: (pid) => (pid === process.pid ? 'now' : this.others.get(pid) ?? null),
    sleep: async (ms) => { this.awake(); this.clock += ms; },
    now: () => this.clock,
  };

  readonly build: Build = async (mac, p, commit, dir) => {
    mac.write(join(dir, 'fake.json'), JSON.stringify({ commit }));
    return { commit, api: this.ways[commit]?.api ?? 1, node: '25.9.0', web: `build of ${basename(dir)}` };
  };

  /** One run of the command, on the checkout of `commit`. */
  async do(commit: string, ...args: string[]): Promise<string> {
    this.said = [];
    this.clock += 1000;
    // A cut that was taken for some other failure is still one.
    try { await command(args, { mac: this.mac, build: this.build, commit, home: this.home, env: this.env, say: (l) => this.said.push(l), mayStop: () => {}, begin: () => { if (this.stops) throw new Error('stopped. Nothing was changed'); } }); } finally { this.awake(); }
    return this.said.join('\n');
  }

  // --- how it is set up, and how it stands -------------------------------------------------

  /** finch from before the split, as its own installer left it. */
  withSingle(settings: Record<string, string> = {}): this {
    mkdirSync(join(this.tree, '.next'), { recursive: true });
    writeFileSync(join(this.tree, '.next/BUILD_ID'), 'old');
    if (!existsSync(this.oldData)) this.ledger(this.oldData);
    mkdirSync(this.p.agents, { recursive: true });
    const env = { PATH: '/bin', FINCH_DB_DIR: this.oldData, ...settings };
    writeFileSync(join(this.p.agents, 'local.finch.plist'), `<plist><dict><key>Label</key>\n<string>local.finch</string><key>ProgramArguments</key>\n<array><string>/opt/homebrew/bin/bun</string><string>run</string><string>start</string><string>-p</string><string>3000</string></array><key>WorkingDirectory</key>\n<string>${this.tree}</string><key>EnvironmentVariables</key>\n<dict>${Object.entries(env).map(([k, v]) => `<key>${k}</key><string>${v}</string>`).join('')}</dict></dict></plist>`);
    this.login();
    return this;
  }
  async withTwo(commit = OLD): Promise<this> {
    this.ledger(this.p.data);
    await this.do(commit, 'install');
    // The copy an install makes has tests of its own.
    for (const n of readdirSync(this.p.data)) if (n.includes('.install.kept.')) rmSync(join(this.p.data, n));
    return this;
  }
  /** What each agent runs now: the commit of its version, `single`, or nothing. */
  runs(): Record<Half, string | null> {
    const of = (half: Half) => {
      const x = this.agents.get(this.p.labels[half]);
      if (!x?.alive) return null;
      return x.kind === 'single' ? 'single' : (JSON.parse(readFileSync(join(folderOf(this.p, x.version!), 'fake.json'), 'utf8')) as { commit: string }).commit;
    };
    return { backend: of('backend'), web: of('web') };
  }
  /** Every file with its size and rights, to see that nothing was changed. */
  files(): string[] {
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const s = statSync(join(dir, n)); return s.isDirectory() ? [`${join(dir, n)}/ ${s.mode}`, ...walk(join(dir, n))] : [`${join(dir, n)} ${s.size} ${s.mode} ${s.mtimeMs}`]; });
    return walk(this.home).sort();
  }
  mode = (path: string) => (statSync(path).mode & 0o777).toString(8);
}

export const OLD = 'a'.repeat(40);
export const NEW = 'b'.repeat(40);
export const NEWER = 'c'.repeat(40);
