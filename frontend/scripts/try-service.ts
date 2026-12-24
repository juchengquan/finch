// `bun run service:try`: the installer on this Mac for real, beside whatever finch is installed: real
// launchd agents, real builds, a real old finch. macOS only, about five minutes, and not in CI.
//
// It can't reach the real one: its agents are `local.finch-test-<pid>`, its ports are above
// 3090, its home is a temporary folder, and the installer refuses anything else for a try
// (service/places.ts). All of it is taken away at the end, also after a failure or Ctrl-C;
// what one that was killed left goes at the next.
//
//   FINCH_TRY_LEDGER=<finch.sqlite3>   start from a copy of this one, instead of the sample
//   bun run service:try --fail-at <n>  fail on purpose at the n-th check: to see it clean up
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { totalsAt } from './service/check';
import { thisMac } from './service/mac';
import { readNote } from './service/note';
import { agentFile, HALVES, linkOf, placesOf, type Half } from './service/places';
import { current, short } from './service/versions';

/** The last version from before the split that was in use: what the first change starts from. */
const OLD = '21b9ebdf';
const PREFIX = 'finch-try-';
const LABEL = 'local.finch-test-';

const mac = thisMac();
const repo = join(import.meta.dir, '../..');
const temp = realpathSync(tmpdir());
const args = process.argv.slice(2);
const failAt = args[0] === '--fail-at' ? Number(args[1]) : Infinity;
const real = () => mac.pid('local.finch');

const labels = (id: number | string): string[] => [`${LABEL}${id}`, `${LABEL}${id}-backend`];
const alive = (pid: number) => mac.born(pid) !== null;

/** Takes away the agents, the processes and the folder of one try. */
async function clean(id: number, dir: string | null): Promise<string[]> {
  for (const l of labels(id)) await mac.unload(l);
  if (dir) {
    // Whatever still runs from the folder, by its number: its path is in the command, or it is where it runs.
    for (const line of mac.run(['/usr/sbin/lsof', '-d', 'cwd', '-Fpn', '-u', String(process.getuid!())]).out.split('\np')) {
      const [pid, , cwd] = line.replace(/^p/, '').split('\n');
      if (cwd?.slice(1).startsWith(`${dir}/`) && Number(pid) !== process.pid) try { process.kill(Number(pid), 'SIGKILL'); } catch { /* gone */ }
    }
    rmSync(dir, { recursive: true, force: true });
  }
  return [...labels(id).filter((l) => mac.loaded(l)), ...(dir && existsSync(dir) ? [dir] : [])];
}

/** What a try that was killed left, if any. */
async function cleanBefore(): Promise<void> {
  const ids = new Set<number>();
  for (const m of mac.run(['/bin/launchctl', 'list']).out.matchAll(/local\.finch-test-(\d+)/g)) ids.add(Number(m[1]));
  for (const n of readdirSync(temp)) { const m = /^finch-try-(\d+)-/.exec(n); if (m) ids.add(Number(m[1])); }
  for (const id of ids) if (!alive(id)) await clean(id, readdirSync(temp).filter((n) => n.startsWith(`${PREFIX}${id}-`)).map((n) => join(temp, n))[0] ?? null);
}

if (process.platform !== 'darwin') { console.error('service:try: launchd is only on a Mac'); process.exit(1); }
await cleanBefore();
const realBefore = real();
const dir = mkdtempSync(join(temp, `${PREFIX}${process.pid}-`));
const home = join(dir, 'home');
mkdirSync(home);
const ports: number[] = [];
for (let port = 3091; ports.length < 2; port++) if (!(await mac.taken(port))) ports.push(port);
const env: Record<string, string> = {
  ...Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && !e[0].startsWith('FINCH_'))),
  // Nothing listens there: whatever asks this machine through a proxy fails.
  http_proxy: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', no_proxy: '', NO_PROXY: '',
  FINCH_TRY_HOME: home, FINCH_TRY_NAME: `${LABEL}${process.pid}`, FINCH_TRY_PORTS: ports.join(','),
};
const p = placesOf(homedir(), env);
const [API, WEB] = [`http://127.0.0.1:${ports[0]}`, `http://127.0.0.1:${ports[1]}`];

let checks = 0;
class Failed extends Error {}
const check = (ok: boolean, what: string, more: unknown = '') => {
  checks += 1;
  console.log(`${ok && checks !== failAt ? 'ok ' : 'NOT'} ${String(checks).padStart(2)} ${what}${more === '' ? '' : ` (${more})`}`);
  if (checks === failAt) throw new Failed('failed on purpose');
  if (!ok) throw new Failed(what);
};
const must = (argv: string[], cwd: string, more: Record<string, string> = {}) => {
  const r = mac.run(argv, { cwd, env: { ...env, ...more }, stops: true });
  if (!r.ok) throw new Failed(`${argv.join(' ')}:\n${r.out.trim().split('\n').slice(-15).join('\n')}`);
  return r.out;
};

const clone = join(dir, 'repo');
let running: ReturnType<typeof Bun.spawn> | null = null;
/** Ctrl-C in a terminal: it reaches the command and all it started, but not what has a group of its own. */
const ctrlC = (signal: NodeJS.Signals = 'SIGINT') => { try { if (running) process.kill(-running.pid, signal); } catch { /* it has ended */ } };
/** The command, as the owner runs it, from a checkout of `commit`. */
async function service(...what: string[]): Promise<{ ok: boolean; said: string }> {
  const child = Bun.spawn([process.execPath, 'scripts/service.ts', ...what], { cwd: join(clone, 'frontend'), env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', detached: true });
  running = child;
  const said = (await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])).join('');
  const ok = (await child.exited) === 0;
  if (running === child) running = null;
  console.log(said.trim().replace(/^/gm, '        | '));
  return { ok, said };
}
/** One more commit in the clone, with a change of the backend's or the web app's start. */
function commitWith(message: string, changes: Record<string, (text: string) => string>): string {
  must(['git', 'checkout', '-q', base], clone);
  for (const [file, change] of Object.entries(changes)) {
    const [was, now] = [readFileSync(join(clone, file), 'utf8'), change(readFileSync(join(clone, file), 'utf8'))];
    if (was === now) throw new Failed(`the fault for "${message}" doesn't fit into ${file}`);
    writeFileSync(join(clone, file), now);
  }
  must(['git', '-c', 'user.name=try', '-c', 'user.email=try@example.com', 'commit', '-qam', message, '--allow-empty'], clone);
  return must(['git', 'rev-parse', 'HEAD'], clone).trim();
}
const act = (url: string, action: string, a: object, ms?: number) => mac.ask(`${url}/api/mutate`, { ms, method: 'POST', headers: { 'content-type': 'application/json', 'x-finch-request': '1' }, body: JSON.stringify({ action, args: a }) });
const up = async (url: string, seconds = 30) => { const from = Date.now(); while ((await mac.ask(url, { ms: 1000 }))?.status !== 200) { if (Date.now() - from > seconds * 1000) return null; await Bun.sleep(50); } return `${((Date.now() - from) / 1000).toFixed(1)} s`; };
const pid = (half: Half) => mac.pid(p.labels[half]);
const HEALTH = `${API}/api/health`;
/** The longest time nothing answered at `url`, while `during` ran. */
async function away<T>(url: () => string, during: () => Promise<T>): Promise<[T, string]> {
  let [longest, since] = [0, 0];
  // Not a plain variable: in bun 1.3.10 the loop below went on for minutes after one was set.
  const over = new AbortController();
  const watch = (async () => {
    while (!over.signal.aborted) {
      if ((await mac.ask(url(), { ms: 1000 }))?.status === 200) since = 0;
      else longest = Math.max(longest, Date.now() - (since ||= Date.now()));
      await Bun.sleep(30);
    }
  })();
  const got = await during();
  over.abort();
  await watch;
  return [got, `${(longest / 1000).toFixed(1)} s without it`];
}
let base = '';

async function story(): Promise<void> {
  must(['git', 'clone', '-q', '--shared', '--no-checkout', repo, clone], dir);
  base = must(['git', 'rev-parse', 'HEAD'], repo).trim();
  must(['git', 'checkout', '-q', base], clone);

  console.log(`\n# The finch from before the split (${OLD}), as its own installer leaves it`);
  const tree = join(home, 'code/finch-live');
  const oldData = join(home, 'code/finch/frontend/.data');
  mkdirSync(tree, { recursive: true }); mkdirSync(oldData, { recursive: true });
  must(['/bin/sh', '-c', `git -C "$0" archive ${OLD} | tar -x -C "$1"`, clone, tree], dir);
  must([process.execPath, 'install', '--frozen-lockfile'], tree); must([process.execPath, 'run', 'build'], join(tree, 'frontend'));
  if (process.env.FINCH_TRY_LEDGER) cpSync(process.env.FINCH_TRY_LEDGER, join(oldData, 'finch.sqlite3'));
  const old = (await import(join(tree, 'frontend/scripts/service.ts'))) as { renderPlist(s: object, home: string): string };
  mkdirSync(p.agents, { recursive: true }); mkdirSync(p.logs, { recursive: true });
  const settings = { FINCH_ALLOWED_HOSTS: 'finch.example', FINCH_FETCH_RATES: '0' };
  writeFileSync(agentFile(p, 'web'), old.renderPlist({ tree: join(tree, 'frontend'), data: oldData, port: ports[1], env: settings }, home).replace('<string>local.finch</string>', `<string>${p.labels.web}</string>`));
  check(await mac.load(agentFile(p, 'web')), 'launchd takes its agent');
  check((await up(`${WEB}/finch/api/state`)) !== null, 'it runs');
  const first = await totalsAt(mac, `${WEB}/finch`);
  check(first !== null && first.entries > 0, 'its ledger', first?.text.replace(/ [0-9a-f]{16}/g, ''));

  console.log('\n# service:install changes nothing, and says what would be done');
  const single = pid('web');
  const files = () => mac.run(['/usr/bin/find', home, '-not', '-path', '*/.next/*', '-not', '-path', '*/node_modules/*', '-newer', join(dir, 'mark')]).out;
  writeFileSync(join(dir, 'mark'), ''); await Bun.sleep(1100);
  const told = await service('install');
  check(told.ok && told.said.includes('service:install --switch') && pid('web') === single && files() === '', 'the same process, and no file is new');

  console.log('\n# --switch');
  const [made, gone] = await away(() => (pid('backend') === null ? `${WEB}/finch/api/db-info` : HEALTH), async () => {
    const switching = service('install', '--switch');
    while (running && readNote(p).unfinished === null) await Bun.sleep(20);
    for (let i = 0; i < 3 && running; i++) { ctrlC(); await Bun.sleep(400); }
    return switching;
  });
  check(made.ok && made.said.includes('One moment: something is being changed') && made.said.includes('with the same totals and audit as before'), 'both programs run, with Ctrl-C pressed three times meanwhile', gone);
  const moved = await totalsAt(mac, API);
  check(moved?.text === first!.text && moved.audit === first!.audit, 'the same totals and audit');
  const aside = readdirSync(home).filter((n) => n.startsWith('finch-ledger-before-'));
  check(!existsSync(oldData) && aside.length === 1 && (statSync(join(home, aside[0])).mode & 0o777) === 0o700 && (statSync(p.data).mode & 0o777) === 0o700, 'the old folder is in the home folder, both for this user only');
  check(made.said.includes(`--set-path /finch/api http://127.0.0.1:${ports[0]}/api`), "the route's command is said, and not run");
  check((await mac.ask(HEALTH, { headers: { host: 'finch.example' } }))?.status === 200, "the owner's setting went along");

  console.log('\n# A crash');
  await Bun.sleep(10_000);
  for (const [half, other, url] of [['backend', 'web', HEALTH], ['web', 'backend', `${WEB}/finch/accounts`]] as const) {
    const [was, stays] = [pid(half)!, pid(other)];
    process.kill(was, 'SIGKILL');
    while (pid(half) === was) await Bun.sleep(20);
    const back = await up(url);
    check(back !== null && pid(other) === stays, `${half} killed: it is back, and the other never stopped`, back);
  }

  console.log('\n# Updates');
  // It has a save that takes until 4 seconds after an update has moved the link: under way when it is stopped.
  const link = JSON.stringify(linkOf(p, 'backend'));
  const slow = `    if (args.id === 'slow-tag') { const { readlinkSync } = await import('node:fs'); const was = readlinkSync(${link}); while (readlinkSync(${link}) === was) await new Promise((r) => setTimeout(r, 20)); await new Promise((r) => setTimeout(r, 4000)); }\n`;
  const good = commitWith('a good one', { 'backend/db/domain/tags/mutations.ts': (t) => t.replace(/( {2}createTag: async .*\n)/, (line) => line + slow) });
  let stays = pid('web');
  const [one, without] = await away(() => HEALTH, () => service('update', 'backend'));
  check(one.ok && pid('web') === stays && short(current(p, 'backend')) === good.slice(0, 8), 'the backend, and the web app never stopped', without);
  stays = pid('backend');
  check((await service('update', 'web')).ok && pid('backend') === stays && short(current(p, 'web')) === good.slice(0, 8), 'the web app, and the backend never stopped');

  const inUse = "process.env.FINCH_LOG";
  commitWith('ends when it is installed', { 'backend/server/main.ts': (t) => t.replace('  const folder = process.env.FINCH_DB_DIR;', `  if (${inUse}) throw new Error('planted');\n  const folder = process.env.FINCH_DB_DIR;`) });
  await act(API, 'createTag', { id: 'try-tag', ledgerId: 'personal', name: 'Zebra Clinic' });
  const before = await totalsAt(mac, API);
  const [faulty, meanwhile] = await away(() => HEALTH, () => service('update'));
  check(!faulty.ok && faulty.said.includes('runs again') && HALVES.every((h) => short(current(p, h)) === good.slice(0, 8)), 'a version with a planted fault is taken back by itself', meanwhile);
  check((await totalsAt(mac, API))?.text === before!.text && !!(await mac.ask(`${API}/api/state`))?.text.includes('try-tag'), 'with the same totals, and what was saved');

  const raises = commitWith('raises the format, and its web app ends', {
    'backend/server/main.ts': (t) => t.replace('    await holdLedgerExclusively();\n', "    await holdLedgerExclusively();\n    await (await getServerDb()).exec(\"UPDATE db_metadata SET min_reader_version = '2031-01-01T00:00:00Z', contract_version = '2031-01-01T00:00:00Z'\");\n").replace('holdLedgerExclusively, ownShutdown }', 'getServerDb, holdLedgerExclusively, ownShutdown }'),
    'frontend/next.config.ts': (t) => `${t}\nif (${inUse}) throw new Error('planted');\n`,
  });
  const raised = await service('update');
  check(!raised.ok && raised.said.includes('was put back') && raised.said.includes('Nothing had been saved since that copy'), 'one that raised the format too, with the copy from before');
  check((await totalsAt(mac, API))?.text === before!.text && !!(await mac.ask(`${API}/api/state`))?.text.includes('try-tag'), 'with the same totals, and what was saved');

  console.log('\n# The copies that updates made');
  const copies = (kind: string) => readdirSync(p.data).filter((n) => n.endsWith(`.${kind}.kept.finch.bak`)).sort();
  const had = copies('update');
  for (const n of [1, 2]) {
    const c = commitWith(`good again ${n}`, { 'backend/version.ts': (t) => `${t}// again ${n}\n` });
    const updating = service('update', 'backend');
    let saved: ReturnType<typeof act> | null = null;
    const log = () => readFileSync(join(p.logs, 'backend.log'), 'utf8');
    const from = log().length;
    if (n === 1) {
      const running = pid('backend');
      // Once the copy is made: a save that is under way holds that up.
      while (copies('update').length === had.length && pid('backend') === running) await Bun.sleep(20);
      saved = act(API, 'createTag', { id: 'slow-tag', ledgerId: 'personal', name: 'Slow Quarry' }, 120_000);
    }
    check((await updating).ok && short(current(p, 'backend')) === c.slice(0, 8), `good update ${n}`);
    if (saved) {
      const lines = log().slice(from).trim().split('\n');
      check((await saved)?.status === 200 && !!(await mac.ask(`${API}/api/state`))?.text.includes('slow-tag'), 'a save that was under way when the backend was stopped was answered, and is there');
      check(lines.join().includes('backend: SIGTERM, stopping,backend: stopped,backend: http'), 'as it was asked to stop, and waited for', lines.join(' | '));
    }
  }
  const left = copies('update');
  const listed = (JSON.parse((await mac.ask(`${API}/api/backups`))!.text) as { backups: { name: string; beforeUpdate?: boolean }[] }).backups;
  const marked = listed.filter((b) => b.beforeUpdate).map((b) => b.name).sort();
  check(had.length >= 3 && left.length === 3 && !left.includes(had[0]) && marked.join() === left.join(), 'the last three stay, and the Backups list marks just those', `${had.length + 2} made`);
  check(copies('switch').length === 1, 'the copy from before the switch stays as well');

  console.log('\n# Ctrl-C, and a second run meanwhile');
  commitWith('one that is stopped', { 'backend/version.ts': (t) => `${t}// stopped\n` });
  const pids = HALVES.map(pid);
  const stopping = service('update');
  const updating = running;
  while (!existsSync(join(p.code, 'lock'))) await Bun.sleep(20);
  const second = await service('update');
  check(!second.ok && second.said.includes('another run is at it since'), 'a second run is told so');
  running = updating;
  // In the middle of its build.
  const versions = join(p.code, 'versions');
  while (running && !readdirSync(versions).some((v) => !existsSync(join(versions, v, 'version.json')) && existsSync(join(versions, v, 'backend/dist/main.js')))) await Bun.sleep(20);
  ctrlC();
  const stopped = await stopping;
  check(!stopped.ok && stopped.said.includes('service: stopped. Nothing was changed') && HALVES.every((h, i) => pid(h) === pids[i]), 'stopped: the same two processes');
  check(readdirSync(p.code).filter((n) => /^(trial|lock)/.test(n)).length === 0 && readNote(p).unfinished === null, 'and nothing of it is left');

  console.log('\n# --back');
  must(['git', 'checkout', '-q', base], clone);
  const now = await totalsAt(mac, API);
  const [back, off] = await away(() => (existsSync(agentFile(p, 'backend')) ? HEALTH : `${WEB}/finch/api/db-info`), () => service('install', '--back'));
  check(back.ok && back.said.includes('--set-path /finch/api off'), 'the finch from before runs', off);
  const then = await totalsAt(mac, `${WEB}/finch`);
  check(then?.text === now!.text && !!(await mac.ask(`${WEB}/finch/api/state`))?.text.includes('try-tag') && !existsSync(p.data) && !mac.loaded(p.labels.backend), 'on its own folder, with everything saved since');

  console.log('\n# What the logs hold');
  const state = (await mac.ask(`${WEB}/finch/api/state`))!.text;
  const names = [...new Set([...state.matchAll(/"(?:merchant|name)":"([^"]{5,})"/g)].map((m) => m[1]))].filter((n) => n !== 'Personal');
  const logs = readdirSync(p.logs).filter((n) => /^(backend|web)\.log/.test(n)).map((n) => readFileSync(join(p.logs, n), 'utf8')).join('\n');
  check(names.includes('Zebra Clinic') && logs.length > 200 && names.filter((n) => logs.includes(n)).length === 0, `none of the ledger's ${names.length} names`);
  const removed = await service('uninstall');
  check(removed.ok && removed.said.includes('This was the finch from before the split') && !HALVES.some((h) => mac.loaded(p.labels[h]) || existsSync(agentFile(p, h))), 'uninstall takes the agents away');
  const plain = await service('install');
  check(!plain.ok && plain.said.includes('only --switch makes two programs of that one') && !HALVES.some((h) => existsSync(agentFile(p, h))), 'a plain install after it makes no two programs of the old one');

  console.log('\n# A first install that raises the format and then fails, and an older version after it');
  must(['git', 'checkout', '-q', raises], clone);
  const failed = await service('install', '--data', oldData);
  const beside = readdirSync(oldData);
  check(!failed.ok && failed.said.includes("took the ledger's place again") && beside.filter((n) => n.endsWith('.install.kept.sqlite3.bak')).length === 1 && !beside.some((n) => /-wal|-shm|\.before|partial/.test(n)), 'the ledger is put back, and its copy is beside it');
  must(['git', 'checkout', '-q', base], clone);
  check((await service('install')).ok && (await mac.ask(HEALTH, { headers: { host: 'finch.example' } }))?.status === 200, 'the older version installs, on the same folder and with the same setting');
  const last = await totalsAt(mac, API);
  check(last?.text === then!.text && last.audit === then!.audit, 'with the same totals and audit');
  check((await service('uninstall')).ok, 'uninstall');
}

let ending = false;
const end = async (code: number) => {
  if (ending) return;
  ending = true;
  ctrlC('SIGKILL');
  const left = await clean(process.pid, dir);
  console.log(`\n${left.length === 0 ? 'Taken away: agents, processes and the folder' : `LEFT BEHIND: ${left.join(', ')}`}. The installed local.finch is ${real() === realBefore ? `the same process as before (${realBefore ?? 'none'})` : `ANOTHER PROCESS: ${realBefore} before, ${real()} now`}.`);
  process.exit(left.length > 0 || real() !== realBefore ? 1 : code);
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void end(130));
try {
  await story();
  console.log(`\n${checks} checks passed`);
  await end(0);
} catch (err) {
  if (!ending) {
    console.error(`\nservice:try: ${(err as Error).message}`);
    for (const h of HALVES) { const log = join(p.logs, `${h}.log`); if (existsSync(log)) console.error(`-- the end of ${h}.log\n${readFileSync(log, 'utf8').slice(-1500)}`); }
  }
  await end(1);
}
