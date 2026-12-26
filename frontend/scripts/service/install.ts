// `bun run service:install`: finch's two programs as launchd agents. Three cases:
//
// - Nothing is installed: both are, on a ledger that is there (or a new one, with `--new`).
// - finch is there as one program, from before the split: nothing is changed, and what the change
//   would do is said. Only `--switch` does it, so that nobody moves the live ledger by accident.
// - Both are there: what isn't loaded is loaded.
//
// `--back` undoes a `--switch`, with everything saved since.
//
// The order of the steps is what makes a power cut harmless. launchd starts whatever files it
// finds at the next login, so at no point may both the old finch and the new backend have
// one: they would each serve a ledger, and one of them would be wrong. And the old finch makes a
// sample ledger where it finds none, so its folder goes only once its file is gone.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { agentOf, installed, render, settingsIn, type Installed } from './agents';
import { markOf, savedSince, type Mark } from './changes';
import { hasEnded, singleServes, singleUrl, totalsAt, type Totals } from './check';
import { PATH, type Mac } from './mac';
import { goOn, readNote, Told, writeNote, type Note, type Single, type Unfinished } from './note';
import { agentFile, CALLED, HALVES, type Places } from './places';
import { bytesIn, copyFiles, keepCopy, needRoom, partialOf, putInPlace, readsCopy, tryBackend, tryWeb, unpack, withTrial, worse } from './trial';
import { bothFail, START_OVER, urlOf, type Job } from './update';
import { current, obtain, pointTo, short } from './versions';

const LEDGER = 'finch.sqlite3';

export interface Asked { data?: string; switch?: boolean; back?: boolean; new?: boolean }

/** The commands for Tailscale's route, for whoever reads this to run: finch never does. */
export const routeOn = (p: Places) => `tailscale serve --bg --https=8443 --set-path /finch/api http://127.0.0.1:${p.ports.backend}/api`;
export const ROUTE_OFF = 'tailscale serve --https=8443 --set-path /finch/api off';

const tilde = (p: Places, path: string) => (path.startsWith(`${p.home}/`) ? `~/${relative(p.home, path)}` : path);

/** Both, also when the first of them isn't taken. */
const loadBoth = async (mac: Mac, p: Places): Promise<string | null> => {
  let why: string | null = null;
  for (const h of HALVES) if (!mac.loaded(p.labels[h]) && !(await mac.load(agentFile(p, h)))) why ??= `launchd doesn't take ${p.labels[h]}`;
  return why;
};

/** Both, or it throws: with one still up nothing may be taken from under it, or started beside it. */
const stopBoth = async (mac: Mac, p: Places): Promise<void> => {
  for (const h of ['web', 'backend'] as const) if (!(await mac.unload(p.labels[h]))) throw new Error(`${CALLED[h]} doesn't stop`);
};

/** Settings, as they are said: by name, never with what is in them. */
const named = (names: string[]): string => [...names].sort().join(', ');

const writeAgents = (mac: Mac, p: Places, data: string, settings: Record<string, string>) => {
  mac.folder(p.logs);
  // The web app's first: it is harmless alone. The backend's makes it whole.
  mac.write(agentFile(p, 'web'), render(agentOf(p, 'web', data, settings)));
  mac.write(agentFile(p, 'backend'), render(agentOf(p, 'backend', data, settings)));
};

/** Every file of `from` is in `to`, byte for byte, and nothing else. */
export function sameFolder(from: string, to: string): boolean {
  const names = readdirSync(from).sort();
  if (names.join('\n') !== readdirSync(to).sort().join('\n')) return false;
  return names.every((name) => {
    const [a, b] = [statSync(join(from, name)), statSync(join(to, name))];
    if (a.isDirectory() || b.isDirectory()) return a.isDirectory() && b.isDirectory() && sameFolder(join(from, name), join(to, name));
    return a.size === b.size && (a.size === 0 || sum(join(from, name)) === sum(join(to, name)));
  });
}
const sum = (file: string) => new Bun.CryptoHasher('sha256').update(readFileSync(file)).digest('hex');

/** `from` as `to`: copied under another name, compared, and only then named. A folder that is
 *  there still is put aside just before that. */
function copyFolder(job: Job, from: string, to: string): void {
  const { mac, p, say } = job;
  const partial = partialOf(to);
  mac.remove(partial);
  needRoom(mac, dirname(to), bytesIn(from), 'copying the ledger folder');
  if (!existsSync(dirname(to))) mac.folder(dirname(to));
  try {
    mac.copy(from, partial);
    mac.folder(partial); // for this user only
    if (!sameFolder(from, partial)) throw new Error('the copy of the ledger folder is not the same as the folder');
    if (existsSync(to)) say(`There was still a ledger folder in ${tilde(p, to)}, older than the ledger now. It is kept as ${putAside(job, to)}`);
    mac.rename(partial, to);
  } catch (err) { mac.remove(partial); throw err; }
}

/** A ledger folder that nothing uses any more, out of the way, under a name that nothing has: in
 *  the home folder, as git would clean it out of the code folder or take it in. Beside
 *  where it was when it can't go there, as from another disk. Gives where it is, to be said. */
function putAside({ mac, p }: Job, dir: string): string {
  const d = new Date(mac.now());
  const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  const free = (where: string) => { for (let i = 1; ; i++) { const at = join(where, `finch-ledger-before-${day}${i === 1 ? '' : `-${i}`}`); if (!existsSync(at)) return at; } };
  mac.folder(dir); // for this user only
  const [aside, near] = [free(p.home), free(dirname(dir))];
  try { mac.rename(dir, aside); return tilde(p, aside); } catch { mac.rename(dir, near); }
  return `${tilde(p, near)} (it can't be moved to your home folder; if this is in a repository, keep it out of git)`;
}

/** The ledger's files of `from`, which nobody has open, in the folder `to`. */
function copyLedger(mac: Mac, from: string, to: string): void {
  mac.folder(to);
  for (const end of ['', '-wal']) if (existsSync(join(from, LEDGER + end))) mac.copy(join(from, LEDGER + end), join(to, LEDGER + end));
}

/** The finch from before, on a copy of a ledger, until it has said what that adds up to. */
export async function askOld(mac: Mac, s: Single, copy: string): Promise<Totals> {
  const port = await mac.freePort();
  // The shell in between ends it when this one is gone, in whatever way: left behind, it would
  // go on beside a finch that runs. Its own finch knows no such thing.
  const old = mac.start(['/bin/sh', '-c', 'exec 3<&0; (cat <&3 >/dev/null; kill -TERM 0) & exec "$0" "$@" </dev/null 3<&-', process.execPath, 'run', 'start', '-p', String(port)], {
    cwd: s.tree, env: { PATH: `${dirname(process.execPath)}:/opt/homebrew/bin:${PATH}`, HOME: process.env.HOME ?? '', NODE_ENV: 'production', FINCH_DB_DIR: copy, FINCH_FETCH_RATES: '0' },
  });
  try {
    const got = await singleServes(mac, port, hasEnded(old));
    if (typeof got === 'string') throw new Error(`the finch from before can't open this ledger any more, or doesn't run: ${got}`);
    return got;
  } finally { await old.stop(); }
}

/** What the note has when finch is one program: nothing to go back to, nothing to go on with. */
const ONE: Partial<Note> = { unfinished: null, single: null, data: null, settings: {}, before: null };

/** What a single finch's port, tree and ledger must be for a start of it to be no risk. */
const startSingle = async (mac: Mac, p: Places, s: Pick<Single, 'data' | 'port'>): Promise<Totals | string> => {
  if (!existsSync(join(s.data, LEDGER))) return `there is no ledger in ${s.data}`; // it would make a new one
  if (!mac.loaded(p.labels.web) && !(await mac.load(agentFile(p, 'web')))) return "launchd doesn't take it";
  return singleServes(mac, s.port);
};

export async function install(job: Job, asked: Asked, env: Record<string, string | undefined>): Promise<void> {
  const { mac, p, say } = job;
  const there = installed(p);
  if (there.kind === 'unknown') throw new Error(`${there.file} isn't one that finch wrote. Nothing was changed`);
  const { unfinished, kept } = readNote(p);
  if (asked.switch) return switchOver(job, there, asked.data);
  if (asked.back) return back(job, there);
  if (unfinished?.what === 'switch' || unfinished?.what === 'back') throw new Error(`the change ${unfinished.what === 'switch' ? 'to two programs' : 'back to one program'} was cut off. To go on: ${goOn(unfinished)}`);
  if (there.kind === 'single') return explain(p, there, asked.data ?? p.data, say);
  if (kept) say(`The last install didn't come to a good end. The ledger from before it is kept as ${tilde(p, kept)}`);
  if (there.kind === 'two' && there.missing.length === 0) {
    if (asked.data && asked.data !== there.data) throw new Error(`finch is installed on the ledger in ${there.data}. Nothing was changed`);
    const why = await loadBoth(mac, p);
    const now = why !== null ? { why } : await bothFail(mac, p);
    if ('why' in now) throw new Error(`both programs are installed, but ${now.why}. ${START_OVER}`);
    if (kept) writeNote(mac, p, { kept: null });
    const other = Object.entries(settingsIn(env)).filter(([k, v]) => (there.settings[k] ?? '') !== v).map(([k]) => k);
    if (other.length > 0) return say(`Both programs are installed and run, and not with what was given for ${named(other)}. To change that: bun run service:uninstall, then bun run service:install with it. Nothing was changed`);
    return say(`Both programs are installed and run. Updates are bun run service:update. Nothing was changed.\nThe pages need this route, once:\n\n  ${routeOn(p)}\n`);
  }
  await fresh(job, there, asked, settingsIn(env));
}

/** Whether this only tells what a switch would do: then nothing at all is written, not even a lock. */
export const onlyExplains = (p: Places, asked: Asked): boolean => !asked.switch && !asked.back && installed(p).kind === 'single' && readNote(p).unfinished === null;

export function explain(p: Places, there: Installed, data: string, say: (line: string) => void): void {
  if (there.kind !== 'single') return;
  say(`Nothing was changed. This Mac has finch as one program, in ${tilde(p, there.tree)}, with the ledger in ${tilde(p, there.data)}.`);
  say(`To make it the two programs of this version, finch would
  - build this version, try it on a copy of the ledger, and keep that copy in the Backups list
  - stop, for a few seconds
  - copy the ledger folder to ${tilde(p, data)}, compare it, and start both programs there
  - put the old folder aside in your home folder, as ~/finch-ledger-before-<date>
From then on the pages need one more route in Tailscale; its command is printed at the end. Until it is run they can't reach finch.`);
  say('The command that does it:\n\n  bun run service:install --switch\n\nThe way back, with everything saved until then: bun run service:install --back');
}

/** On a Mac without finch, or with one of its two agents gone. */
async function fresh(job: Job, there: Installed, asked: Asked, env: Record<string, string>): Promise<void> {
  const { mac, p, say, commit } = job;
  const note = readNote(p);
  const had = there.kind === 'two' ? there : null;
  const old = had ? null : note.before;
  if (old && !asked.data && !asked.new) throw new Error(`the finch that was uninstalled here was one program, from before the split. Its ledger is in ${tilde(p, old.data)}, and only --switch makes two programs of that one and moves its ledger. For that, install it again, from ${tilde(p, old.tree)}: bun run service:install --data '${old.data}'. Then here: bun run service:install --switch. Or, to use the ledger where it is: bun run service:install --data '${old.data}'. Nothing was changed`);
  // After an uninstall the note still has them. What is asked for now wins, and an empty
  // setting takes one out.
  const data = asked.data ?? had?.data ?? note.data ?? p.data;
  const settings = Object.fromEntries(Object.entries({ ...note.settings, ...had?.settings, ...env }).filter(([, v]) => v !== ''));
  const kept = Object.keys(settings).filter((k) => !(k in env));
  if (!had && asked.new) {
    if (kept.length > 0) say(`The settings of the finch that was installed before are kept: ${named(kept)}`);
  } else if (!had && (note.data || old)) say(`Going on from the finch that was installed before: the ledger in ${tilde(p, data)}${kept.length > 0 ? `, and its settings ${named(kept)}` : ''}`);
  const ledger = join(data, settings.FINCH_DB_FILE ?? LEDGER);
  if (!existsSync(ledger) && !asked.new) throw new Error(`there is no ledger in ${data}. Put finch.sqlite3 there, name its folder with --data, or start a new one with --new. Nothing was changed`);
  if (existsSync(ledger) && asked.new) throw new Error(`there is a ledger in ${data} already. Nothing was changed`);
  // With both versions there, only an agent's file was lost: it is written again.
  const whole = had !== null && HALVES.every((h) => current(p, h) !== null);
  const by = existsSync(ledger) && !whole ? mac.holders(ledger) : [];
  if (by.length > 0) throw new Error(`another program has the ledger open (process ${by.join(', ')}): stop it first${had ? ", with bun run service:uninstall if it is finch's own" : ''}. Nothing was changed`);
  for (const h of HALVES) {
    if (mac.disabled(p.labels[h])) throw new Error(`${p.labels[h]} is switched off: launchctl enable gui/${process.getuid!()}/${p.labels[h]}. Nothing was changed`);
    if (!mac.loaded(p.labels[h]) && (await mac.taken(p.ports[h]))) throw new Error(`something else answers on port ${p.ports[h]}: stop it first. Nothing was changed`);
  }
  const v = whole ? current(p, 'backend')! : await obtain(mac, p, commit, job.build, say);
  job.mayStop();
  // As an update does: this version can change the ledger's format and then not run.
  const before = whole || !existsSync(ledger) ? null : await withTrial(mac, p, async (dir) => {
    say('Copying the ledger, and trying this version on the copy');
    const copy = await copyFiles(mac, ledger, dir);
    const at = join(dir, 'new');
    mac.folder(at);
    mac.copy(copy.file, join(at, LEDGER));
    const why = (await readsCopy(mac, p, v, at).then(() => null, (err: Error) => err.message)) ?? (await tryWeb(mac, p, v));
    if (why !== null) throw new Error(`${short(v)} didn't pass on a copy of the ledger: ${why}. Nothing was changed`);
    job.mayStop();
    const name = copy.keep();
    say(`The ledger as it is now is kept beside it: ${name}`);
    return { name, mark: copy.mark };
  });
  job.begin();
  mac.folder(data);
  if (!whole) { await stopBoth(mac, p); for (const h of HALVES) pointTo(mac, p, h, v.id); }
  writeNote(mac, p, { data, settings, unfinished: null, before: null, kept: note.kept ?? (before && join(dirname(ledger), before.name)) });
  writeAgents(mac, p, data, settings);
  const why = await loadBoth(mac, p);
  const now = why !== null ? { why } : await bothFail(mac, p);
  if ('why' in now) {
    if (whole) throw new Told(`the agents are written again, but ${now.why}. ${START_OVER}`);
    say(`${short(v)} doesn't pass: ${now.why}`);
    // The files this run wrote: left behind, launchd would load them at the next login.
    await stopBoth(mac, p).catch((err: Error) => { throw new Error(`${now.why}, and ${err.message}`); });
    for (const h of HALVES) mac.remove(agentFile(p, h));
    const ledgerNow = before ? await asBefore(job, ledger, before) : existsSync(ledger) ? `A new ledger was begun in ${data}: the next install goes on with it, without --new` : 'No ledger was made';
    throw new Told(`${now.why}. Nothing is installed. ${ledgerNow}`);
  }
  writeNote(mac, p, { kept: null });
  say(`Done: both programs run ${short(v)}, with the ledger in ${tilde(p, data)}, and start with the Mac.\nThe pages need this route, once:\n\n  ${routeOn(p)}\n`);
}

/** After an install that failed: the ledger from before takes its place again, by the rule of an
 *  update, only when nothing was saved since. Gives what is so then. */
async function asBefore({ mac, p }: Job, ledger: string, before: { name: string; mark: Mark | null }): Promise<string> {
  let not: string;
  try {
    const open = mac.holders(ledger);
    if (open.length > 0) throw new Error(`the ledger is still open (process ${open.join(', ')})`);
    const since = await withTrial(mac, p, async (dir) => savedSince(before.mark, await markOf(mac, ledger, dir)));
    if (since !== 0) throw new Error(since === null ? "it can't be told whether something was saved since" : `${since} change${since === 1 ? ' was' : 's were'} made since`);
    await putInPlace(mac, join(dirname(ledger), before.name), ledger);
    return `Nothing had been saved since the copy from before, so that took the ledger's place again (${before.name})`;
  } catch (err) { not = (err as Error).message; }
  return `The copy of the ledger from before was not put back: ${not}. The ledger is as this version left it, and an older one may not open it any more. The copy is ${before.name}, beside it`;
}

/** A ledger folder this made, that isn't used: gone when nothing was saved in it since it was
 *  copied, and put aside otherwise. `made` is what it counted then. Comparing it with the
 *  ledger of today would not do: once both were saved to, neither has all of the other. */
async function takeAway(job: Job, dir: string, made: Mark | null): Promise<void> {
  const { mac, p, say } = job;
  mac.remove(partialOf(dir));
  if (!existsSync(dir)) return;
  if (await withTrial(mac, p, async (t) => savedSince(made, await markOf(mac, join(dir, LEDGER), t)) === 0)) return mac.remove(dir);
  say(`The folder made for the two programs may have something saved in it that the ledger hasn't. It is kept as ${putAside(job, dir)}`);
}

/** From one program to two. */
async function switchOver(job: Job, there: Installed, asked: string | undefined): Promise<void> {
  const { mac, p, say, commit } = job;
  const note = readNote(p);
  const cut = note.unfinished;
  if (cut && cut.what !== 'switch') throw new Error(`something else was cut off first (${cut.what}). Nothing was changed`);
  if (there.kind === 'two' && cut) { say('The change was cut off. Going on with it'); job.begin(); return resumeSwitch(job, note.single!, cut); }
  if (there.kind !== 'single') throw new Error(there.kind === 'two' ? 'finch is two programs already. Nothing was changed' : "there is no finch from before the split here: bun run service:install. Nothing was changed");

  const data = asked ?? cut?.data ?? p.data;
  const single: Single = { text: there.text, tree: there.tree, data: there.data, port: there.port };
  const ledger = join(there.data, LEDGER);
  const { labels, ports } = p;
  if (there.settings.FINCH_DB_FILE) throw new Error('the ledger has a name of its own (FINCH_DB_FILE), which this change does not know. Nothing was changed');
  if (there.port !== ports.web) throw new Error(`the old finch answers on port ${there.port}, and the web app will on ${ports.web}. Nothing was changed`);
  if (data === there.data || data.startsWith(`${there.data}/`) || there.data.startsWith(`${data}/`)) throw new Error('the new ledger folder has to be another one than the old. Nothing was changed');
  // Left by a run that was cut off: the old finch may have saved since, so it is made again.
  // Any other folder isn't ours to touch.
  if (cut) await takeAway(job, cut.data, cut.made);
  if (existsSync(data)) {
    if (readdirSync(data).length > 0) throw new Error(`${data} is there already, and not empty. Nothing was changed`);
    else mac.remove(data);
  }
  if (!mac.loaded(labels.web)) throw new Error("the old finch isn't running: start it first, so that it can make a copy of the ledger. Nothing was changed");
  if (await mac.taken(ports.backend)) throw new Error(`something else answers on port ${ports.backend}: stop it first. Nothing was changed`);
  if (mac.disabled(labels.backend)) throw new Error(`${labels.backend} is switched off: launchctl enable gui/${process.getuid!()}/${labels.backend}. Nothing was changed`);
  needRoom(mac, dirname(data), 2 * bytesIn(there.data), 'moving the ledger');

  const v = await obtain(mac, p, commit, job.build, say);
  job.mayStop();
  say('Copying the ledger, and trying this version on the copy');
  const old = singleUrl(there.port);
  const then = await withTrial(mac, p, async (dir) => {
    // The old finch says what the ledger adds up to before and after the copy. Only when both are
    // the same is that also what the copy adds up to.
    for (let i = 0; i < 3; i++) {
      const before = await totalsAt(mac, old);
      if (!before) throw new Error("the old finch doesn't answer with its ledger open. Nothing was changed");
      const copy = await keepCopy(mac, old, there.data, 'switch');
      const after = await totalsAt(mac, old);
      if (after?.text !== before.text) continue; // something was saved in between
      const why = (await tryBackend(mac, p, v, copy, dir, before)) ?? (await tryWeb(mac, p, v));
      if (why !== null) throw new Error(`${short(v)} didn't pass: ${why}. Nothing was changed`);
      return { copy, totals: before };
    }
    throw new Error('something is being saved all the time. Try again in a moment. Nothing was changed');
  });
  job.begin();

  let made: Mark | null = null;
  writeNote(mac, p, { unfinished: { what: 'switch', data, made }, single, data, settings: there.settings });
  // From here on finch is away, until the two programs are up.
  try {
    say('Stopping the old finch');
    if (!(await mac.unload(labels.web))) throw new Error("the old finch doesn't stop");
    const by = mac.holders(ledger);
    if (by.length > 0) throw new Error(`another program has the ledger open (process ${by.join(', ')})`);
    made = await withTrial(mac, p, (dir) => markOf(mac, ledger, dir));
    writeNote(mac, p, { unfinished: { what: 'switch', data, made } });
    copyFolder(job, there.data, data);
    for (const h of HALVES) pointTo(mac, p, h, v.id);
    writeAgents(mac, p, data, there.settings);
    const why = await startMoved(job, single);
    if (why !== null) throw new Error(why);
  } catch (err) {
    return undoSwitch(job, (err as Error).message, single, { data, made }, then);
  }
  finishSwitch(job, single, data);
}

/** What was moved: the folder, and what its ledger counted then. */
type Moved = Pick<Extract<Unfinished, { what: 'switch' }>, 'data' | 'made'>;

/** The finch from before again, on its own folder. `then`: what a run that wasn't cut off has from
 *  before the change. */
async function undoSwitch(job: Job, why: string, single: Single, { data, made }: Moved, then?: { copy: string; totals: Totals }): Promise<never> {
  const { mac, p, say } = job;
  say(`${why}. Going back to the finch from before`);
  // Before the agents' files are there, only the old finch can run. After that, one that doesn't
  // stop has the moved ledger open: then all is left as it is, and after-error.ts says so.
  if (installed(p).kind !== 'single') await stopBoth(mac, p).catch((err: Error) => { throw new Error(`${why}, and ${err.message}`); });
  // The backend's first: with it gone, the old finch is the only one with a ledger.
  mac.remove(agentFile(p, 'backend'));
  mac.write(agentFile(p, 'web'), single.text);
  const now = await startSingle(mac, p, single);
  if (typeof now === 'string') throw new Error(`${why}. AND THE FINCH FROM BEFORE DOESN'T COME BACK: ${now}. Its ledger is in ${single.data}`);
  await takeAway(job, data, made);
  writeNote(mac, p, ONE);
  const same = !then ? ', on its own ledger. Nothing had been saved since the change'
    : now.text === then.totals.text ? ', with the same totals'
      : `. Its totals aren't those from before: something was saved meanwhile, or is missing. The copy from before is ${basename(then.copy)}`;
  throw new Told(`${why}. The finch from before runs again${same}`);
}

/** One that was cut off after the agents' files were written: the owner may have used the two
 *  programs since. So it is undone only when nothing was saved in the moved ledger. */
async function resumeSwitch(job: Job, single: Single, moved: Moved): Promise<void> {
  const { mac, p } = job;
  const { data, made } = moved;
  writeAgents(mac, p, data, readNote(p).settings);
  const why = await startMoved(job, single);
  if (why === null) return finishSwitch(job, single, data);
  let not = 'the old folder was put aside already';
  let load: string | null = null;
  if (existsSync(single.data)) {
    // Stopped first: what is counted after that is all there is.
    await stopBoth(mac, p).catch((err: Error) => { throw new Error(`${why}, and ${err.message}`); });
    const since = await withTrial(mac, p, async (dir) => savedSince(made, await markOf(mac, join(data, LEDGER), dir)));
    if (since === 0) return undoSwitch(job, why, single, moved);
    not = since === null ? "it can't be told whether something was saved since" : `${since} change${since === 1 ? ' was' : 's were'} saved since`;
    load = await loadBoth(mac, p);
  }
  throw new Told(`${why}. This wasn't undone, as ${not}${load ? `. ${load}` : ''}. The change isn't finished. This goes back to the finch from before, with everything that was saved: bun run service:install --back. Then --switch can be run again`);
}

/** Start both on the moved ledger, and compare that with the old one, totals and audit. The old
 *  finch is asked, on a copy of the folder as it left it; that both programs run meanwhile keeps
 *  the pause short. Gives what is wrong, or null. */
async function startMoved({ mac, p, say }: Job, single: Single): Promise<string | null> {
  say('Starting both programs');
  const load = await loadBoth(mac, p);
  const now = load !== null ? { why: load } : await bothFail(mac, p);
  if ('why' in now) return now.why;
  if (!existsSync(single.data)) return null; // put aside, which it is only once they were compared
  say('Comparing the ledger with the old one');
  return worse(now.totals, await withTrial(mac, p, (dir) => { copyLedger(mac, single.data, join(dir, 'old')); return askOld(mac, single, join(dir, 'old')); }));
}

/** Both run on the moved ledger, and it is the same: the old folder is put aside. */
function finishSwitch(job: Job, single: Single, data: string): void {
  const { mac, p, say } = job;
  // First of all what is waited for: until then the pages can't reach finch.
  say(`Both programs run, with the same totals and audit as before. NOW THE ROUTE, or the pages can't reach them:\n\n  ${routeOn(p)}\n`);
  const aside = existsSync(single.data) ? `is kept as ${putAside(job, single.data)}` : 'was put aside before, as finch-ledger-before-<date> in your home folder, or beside its old place when that is on another disk';
  writeNote(mac, p, { unfinished: null });
  say(`Done. The ledger is in ${tilde(p, data)}. The old folder ${aside}: nothing uses it.\nThe way back, with everything saved until then: bun run service:install --back`);
}

/** From two programs to the one from before, with the ledger as it is now. */
async function back(job: Job, there: Installed): Promise<void> {
  const { mac, p, say } = job;
  const note = readNote(p);
  const { single, unfinished } = note;
  if (!single || !(there.kind === 'two' || unfinished?.what === 'back' || (there.kind === 'single' && unfinished?.what === 'switch'))) throw new Error("there is nothing to go back to: this finch wasn't made of one from before the split. Nothing was changed");
  if (unfinished?.what === 'update') throw new Error('an update was cut off: bun run service:update first. Nothing was changed');
  const from = note.data!;
  if (there.kind === 'single' && unfinished?.what === 'switch') {
    // Cut off before the old finch's file was replaced: it is what runs, on its own ledger.
    const now = await startSingle(mac, p, single);
    if (typeof now === 'string') throw new Error(`the finch from before doesn't pass: ${now}. Its ledger is in ${single.data}`);
    await takeAway(job, unfinished.data, unfinished.made);
    writeNote(mac, p, ONE);
    return say('The change to two programs had not come that far. The finch from before runs, on its own ledger');
  }
  if (there.kind === 'single') { say('The way back was cut off. Going on with it'); return finishBack(job, single, from, null); }
  if (!existsSync(join(single.tree, '.next/BUILD_ID'))) throw new Error(`the finch from before is gone from ${single.tree}. Nothing was changed`);
  if (existsSync(single.data) && unfinished === null) throw new Error(`${single.data} is there again, and may hold something. Move it away first. Nothing was changed`);
  needRoom(mac, dirname(single.data), bytesIn(from), 'moving the ledger back');
  // Whether the finch from before can still open this ledger is asked of it, on a copy.
  say('Trying the finch from before on a copy of the ledger');
  const before = await bothFail(mac, p);
  const totals = 'totals' in before ? before.totals : null;
  try {
    await withTrial(mac, p, async (dir) => {
      const at = join(dir, 'old');
      if (totals) unpack(mac, await keepCopy(mac, urlOf(p, 'backend'), from, 'back'), at);
      else {
        // The backend doesn't run, which can be why it is to go back: then nobody has the ledger
        // open, and its files are copied. Stopped first, as launchd starts it again and again.
        if (!(await mac.unload(p.labels.backend))) throw new Error("the backend doesn't stop");
        copyLedger(mac, from, at);
      }
      await askOld(mac, single, at).catch((err: Error) => { throw new Error(`${err.message}. Nothing was changed`); });
    });
    job.begin();
    writeNote(mac, p, { unfinished: { what: 'back', data: from } });
    say('Stopping both programs');
    await stopBoth(mac, p);
    // There still from a run that was cut off: a copy this made, or, after a switch that wasn't
    // finished, the folder from before the switch. That one is never deleted, and which of the
    // two it is can't be told for certain: so neither is.
    copyFolder(job, from, single.data);
  } catch (err) {
    // As if it hadn't begun; and with the old folder gone from its place, a switch that wasn't
    // finished is. What was stopped is started again by after-error.ts.
    if (readNote(p).unfinished?.what === 'back') writeNote(mac, p, { unfinished: existsSync(single.data) ? unfinished : null });
    throw err;
  }
  // The backend's file first: with it gone, the old finch is the only one with a ledger.
  mac.remove(agentFile(p, 'backend'));
  mac.write(agentFile(p, 'web'), single.text);
  await finishBack(job, single, from, totals);
}

async function finishBack(job: Job, single: Single, from: string, totals: Totals | null): Promise<void> {
  const { mac, p, say } = job;
  const now = await startSingle(mac, p, single);
  if (typeof now === 'string') throw new Told(`THE FINCH FROM BEFORE DOESN'T PASS: ${now}. To try again: bun run service:install --back. The ledger with everything in it is in ${single.data}, and also still in ${from}`);
  say(`The finch from before runs again${totals && totals.text === now.text ? ', with the same totals' : ''}. NOW THE ROUTE has to go, or the pages can't reach it:\n\n  ${ROUTE_OFF}\n`);
  const aside = existsSync(from) ? putAside(job, from) : null;
  writeNote(mac, p, ONE);
  say(`Done. The ledger is in ${tilde(p, single.data)}, with everything saved until now.${totals && totals.text !== now.text ? ` Its totals aren't those from before: something was saved while this ran, or is missing.` : ''}${aside ? ` The two programs' folder is kept as ${aside}: nothing uses it.` : ''}`);
}

export async function uninstall({ mac, p, say }: Job): Promise<void> {
  const there = installed(p);
  if (there.kind === 'none') return say("finch isn't installed. Nothing was changed");
  if (there.kind === 'unknown') throw new Error(`${there.file} isn't one that finch wrote. Nothing was changed`);
  // Without the agents' files nothing could tell any more how far it had come.
  const { unfinished } = readNote(p);
  if (unfinished) throw new Error(`${{ update: 'an update', switch: 'the change to two programs', back: 'the way back to one program' }[unfinished.what]} was cut off. First bring it to its end: ${goOn(unfinished)}. Nothing was changed`);
  // The backend's file has them, unless it is the one that is missing.
  const { data, settings } = there.data === null ? readNote(p) : there;
  const old = there.kind === 'single' ? { data: there.data, tree: there.tree } : null;
  writeNote(mac, p, { data: old ? null : data, settings, before: old });
  await stopBoth(mac, p);
  for (const h of HALVES) mac.remove(agentFile(p, h));
  const names = Object.keys(settings);
  if (old) return say(`Removed. The ledger stays in ${tilde(p, old.data)}, and the logs in ${tilde(p, p.logs)}. This was the finch from before the split: bun run service:install doesn't go on with its ledger by itself, and says what can be done`);
  say(`Removed. The ledger stays in ${tilde(p, data ?? p.data)}, and the logs in ${tilde(p, p.logs)}. The next bun run service:install goes on with that ledger${names.length > 0 ? ` and with the settings ${named(names)}` : ''}`);
}
