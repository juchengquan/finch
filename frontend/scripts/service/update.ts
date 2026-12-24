// `bun run service:update [backend|web]`: the installed finch gets the checkout's commit, and goes
// back by itself when that doesn't pass.
//
// launchd starts whatever the link of a half points at. So an update builds the new version
// beside the old one, tries it on a copy of the ledger, moves the link and restarts that agent.
// launchd starts the new program only once the old one has ended, and the backend holds the
// ledger alone: the two never have it open together.
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { installed, ledgerIn } from './agents';
import { checkBackend, checkWeb, goneFor, takesSaves, type Checked, type Totals } from './check';
import type { Mac } from './mac';
import { goOn, readNote, Told, writeNote, type Unfinished } from './note';
import { agentFile, CALLED, HALVES, type Half, type Places } from './places';
import { keepCopy, markOfCopy, readsCopy, removeOldCopies, savedSince, tryBackend, tryWeb, unpack, withTrial, worse } from './trial';
import { markOf } from './changes';
import { current, obtain, removeOld, pointTo, short, versionAt, type Build, type Version } from './versions';

export interface Job {
  mac: Mac;
  p: Places;
  build: Build;
  /** The commit to install. */
  commit: string;
  say(line: string): void;
  /** Throws when the person asked to stop: called where nothing has been changed yet. */
  mayStop(): void;
  /** The same, for the last time: from here on it is seen through to a good end. */
  begin(): void;
}

/** What to do when nothing that is installed is well, so that no update can start from it. */
export const START_OVER = 'To install a version that is put right, from its checkout: bun run service:uninstall, then bun run service:install, which goes on with the same ledger and settings';

export const urlOf = (p: Places, half: Half) => `http://127.0.0.1:${p.ports[half]}`;
const both = (halves: readonly Half[]) => halves.map((h) => CALLED[h]).join(' and ');
const upper = (s: string) => s[0].toUpperCase() + s.slice(1);

export const checkInstalled = (mac: Mac, p: Places, v: Version): Promise<Checked> => checkBackend(mac, urlOf(p, 'backend'), v.id, goneFor(mac, p, 'backend'));
const webFails = (mac: Mac, p: Places, v: Version) => checkWeb(mac, urlOf(p, 'web'), v, goneFor(mac, p, 'web'));

/** Both halves as they are linked, and that one takes the other's saves. Null when all is well. */
export async function bothFail(mac: Mac, p: Places): Promise<{ why: string } | { totals: Totals }> {
  const [backend, web] = [current(p, 'backend'), current(p, 'web')];
  if (!backend || !web) return { why: `${CALLED[backend ? 'web' : 'backend']} has no version` };
  const got = await checkInstalled(mac, p, backend);
  if (!got.ok) return { why: `the backend: ${got.why}` };
  const why = await webFails(mac, p, web);
  if (why !== null) return { why: `the web app: ${why}` };
  if (!(await takesSaves(mac, urlOf(p, 'backend'), web.api))) return { why: "the backend doesn't take the web app's saves" };
  return { totals: got.totals };
}

const restart = (mac: Mac, p: Places, half: Half) => mac.restart(p.labels[half], agentFile(p, half));
const switchTo = async (mac: Mac, p: Places, half: Half, id: string) => {
  pointTo(mac, p, half, id);
  await restart(mac, p, half);
};

type Change = Extract<Unfinished, { what: 'update' }>;

/** All of `change` runs and is well. Only now can older copies go: none that it, or an update that
 *  went back, may still be needed for. */
function finish(mac: Mac, p: Places, change: Change, say: (line: string) => void, text: string): void {
  const note = writeNote(mac, p, { unfinished: null, previous: { ...readNote(p).previous, ...change.from } });
  say(text);
  const ledger = ledgerIn(installed(p));
  if (ledger === null) return;
  try {
    removeOldCopies(mac, dirname(ledger), [...note.needed, ...(change.copy ? [change.copy] : [])], say);
  } catch (err) {
    say(`The older copies of the ledger could not be looked at (${(err as Error).message}). They stay`);
  }
}

/** Put back what ran before, and say what is so then. Never says that nothing was lost without
 *  having looked. Always throws: the update didn't come to what was asked. */
async function goBack({ mac, p, say }: Job, change: Change, why: string): Promise<never> {
  const from = Object.fromEntries(change.halves.map((h) => [h, versionAt(p, change.from[h] ?? '')])) as Partial<Record<Half, Version | null>>;
  const to = versionAt(p, change.to);
  // Its copy may be needed for as long as the ledger wasn't seen to be the same as before.
  let same = false;
  const done = (text: string): never => {
    const { needed } = readNote(p);
    writeNote(mac, p, { unfinished: null, needed: change.copy === null || same ? needed : [...needed, change.copy] });
    throw new Told(text);
  };
  say(`${short(to)} doesn't pass: ${why}. Going back`);
  const said: string[] = [];
  let backendStays = false;
  if (change.halves.includes('backend')) {
    const older = from.backend;
    if (!older) return done(`${upper(why)}, and the version before is gone. Nothing was put back`);
    await switchTo(mac, p, 'backend', older.id);
    let got = await checkInstalled(mac, p, older);
    if (!got.ok && got.refused) {
      // The new version raised the ledger's format. The copy from before can take its place
      // only when it has everything that is in the ledger.
      const ledger = ledgerIn(installed(p));
      const copy = change.copy !== null && ledger !== null ? join(dirname(ledger), change.copy) : null;
      const since = copy === null || !existsSync(copy) ? null
        : await withTrial(mac, p, async (dir) => savedSince(await markOfCopy(mac, copy, dir), await markOf(mac, ledger!, dir)));
      if (since === 0) {
        const a = await mac.ask(`${urlOf(p, 'backend')}/api/restore-backup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-finch-request': '1' }, body: JSON.stringify({ name: change.copy, confirmOverwrite: true }), ms: 300_000 });
        got = a?.status === 200 ? await checkInstalled(mac, p, older) : { ok: false, refused: false, why: "it couldn't put the copy back" };
        if (got.ok) said.push(`It had changed the ledger's format, so the copy from before the update was put back (${change.copy}). Nothing had been saved since that copy.`);
      } else {
        const what = since === null ? "it can't be told whether something was saved since" : `${since} change${since === 1 ? ' was' : 's were'} made since`;
        await switchTo(mac, p, 'backend', change.to);
        const again = to ? await checkInstalled(mac, p, to) : null;
        backendStays = again?.ok === true;
        if (!backendStays) {
          const stopped = await mac.unload(p.labels.backend);
          return done(`Nothing was put back, and the backend ${stopped ? 'is stopped' : "doesn't stop"}: ${short(older)} can't open the ledger any more, as ${short(to)} changed its format, and ${short(to)} doesn't run. The ledger is as it was left; ${what}, so the copy from before the update (${change.copy}) may not have everything. ${START_OVER}`);
        }
        said.push(`Nothing was put back: ${short(older)} can't open the ledger any more, as ${short(to)} changed its format, and ${what}. So ${short(to)} goes on, although it didn't pass, because it has everything. The copy from before the update is ${change.copy}.`);
      }
    }
    if (!got.ok && !backendStays) return done(`${upper(why)}. ${upper(CALLED.backend)} is on ${short(older)} again, AND THAT DOESN'T PASS EITHER: ${got.why}. ${START_OVER}`);
    if (got.ok && change.totals !== null) {
      same = got.totals.text === change.totals;
      said.push(same
        ? "The ledger's totals are the same as before the update."
        : `The ledger's totals aren't those from before the update: something was saved meanwhile, or is missing. The copy from before is ${change.copy}.`);
    }
  }
  // The web app goes back as well, unless the backend that stays wouldn't take its saves.
  if (change.halves.includes('web') && from.web && (!backendStays || from.web.api === to?.api)) await switchTo(mac, p, 'web', from.web.id);
  else if (backendStays && to && current(p, 'web')?.api !== to.api) await switchTo(mac, p, 'web', to.id);
  const now = await bothFail(mac, p);
  if ('why' in now) {
    same = false;
    return done([`${upper(why)}. ${backendStays ? `The backend of ${short(to)} stays, AND FINCH DOESN'T PASS` : "Went back, AND WHAT RAN BEFORE DOESN'T PASS EITHER"}: ${now.why}.`, ...said, START_OVER].join(' '));
  }
  return done(`${upper(both(change.halves))} ${change.halves.length > 1 ? 'are' : 'is'} not updated: ${why}. ${backendStays ? '' : `${short(from.backend ?? from.web ?? null)} runs again. `}${said.join(' ')}`.trim());
}

/** An update that was cut off, by a power cut or a kill: what runs is looked at before anything
 *  else. All of it moved and well: it is done. Otherwise back to before. */
async function settle(job: Job): Promise<void> {
  const { mac, p, say } = job;
  const { unfinished } = readNote(p);
  if (unfinished === null) return;
  if (unfinished.what !== 'update') throw new Error(`the change from one program to two was cut off. First: ${goOn(unfinished)}`);
  job.begin();
  say('The last update was cut off. Looking at what runs first');
  const on = unfinished.halves.map((h) => current(p, h)?.id);
  for (const h of HALVES) await restart(mac, p, h);
  const now = await bothFail(mac, p);
  if (on.every((id) => id === unfinished.to) && 'totals' in now) {
    finish(mac, p, unfinished, say, `It had come to its end: ${both(unfinished.halves)} on ${short(versionAt(p, unfinished.to))}, and all is well`);
  } else if (on.every((id, i) => id === unfinished.from[unfinished.halves[i]]) && 'totals' in now) {
    // Before the switch, or after going back: whether the ledger is as it was says only the ledger.
    const same = unfinished.copy === null || now.totals.text === unfinished.totals;
    const { needed } = readNote(p);
    writeNote(mac, p, { unfinished: null, needed: same ? needed : [...needed, unfinished.copy!] });
    say(`${upper(both(unfinished.halves))} run${unfinished.halves.length > 1 ? '' : 's'} the version from before, and all is well${same ? '' : `. The ledger's totals aren't those from before that update: something was saved since, or is missing. The copy from before is ${unfinished.copy}`}`);
  } else {
    await goBack(job, unfinished, 'why' in now ? `the last update was cut off, and ${now.why}` : 'the last update was cut off halfway');
  }
}

export async function update(job: Job, asked: readonly Half[]): Promise<void> {
  const { mac, p, say, commit } = job;
  const there = installed(p);
  if (there.kind === 'single') throw new Error('this Mac has finch as one program, from before it became two. `bun run service:install` says what to do. Nothing was changed');
  if (there.kind !== 'two') throw new Error("finch isn't installed here: bun run service:install. Nothing was changed");
  if (there.missing.length > 0) throw new Error(`the agent of ${both(there.missing)} is missing: bun run service:install. Nothing was changed`);
  await settle(job);

  const v = await obtain(mac, p, commit, job.build, say);
  job.mayStop();
  const halves = asked.filter((h) => current(p, h)?.id !== v.id);
  if (halves.length === 0) { say(`${upper(both(asked))} already run${asked.length > 1 ? '' : 's'} ${short(v)}. Nothing was changed`); return; }
  const other = HALVES.find((h) => !halves.includes(h));
  if (other && current(p, other)?.api !== v.api) throw new Error(`this version needs both halves: ${CALLED[halves[0]]} of ${short(v)} and ${CALLED[other]} of ${short(current(p, other))} would refuse each other's saves. Run: bun run service:update. Nothing was changed`);
  const before = await bothFail(mac, p);
  if ('why' in before) throw new Error(`what runs now doesn't pass: ${before.why}. An update could not go back to it. Nothing was changed. bun run service:install starts what is only stopped. ${START_OVER}`);

  const from = Object.fromEntries(halves.map((h) => [h, current(p, h)!.id])) as Partial<Record<Half, string>>;
  const change: Change = { what: 'update', halves, from, to: v.id, copy: null, totals: null };
  let audit = 0;
  await withTrial(mac, p, async (dir) => {
    if (halves.includes('backend')) {
      say('Copying the ledger, and trying the new backend on the copy');
      const copy = await keepCopy(mac, urlOf(p, 'backend'), there.data!, 'update');
      change.copy = basename(copy);
      // The version that runs, on the same copy: the ledger itself may be saved to meanwhile.
      const then = await readsCopy(mac, p, current(p, 'backend')!, unpack(mac, copy, join(dir, 'old')));
      change.totals = then.text;
      audit = then.audit;
      const why = await tryBackend(mac, p, v, copy, dir, then);
      if (why !== null) throw new Error(`${short(v)} didn't pass on a copy of the ledger: ${why}. Nothing was changed`);
    }
    if (halves.includes('web')) {
      const why = await tryWeb(mac, p, v);
      if (why !== null) throw new Error(`the web app of ${short(v)} didn't pass beside the one that runs: ${why}. Nothing was changed`);
    }
  });
  job.begin();

  writeNote(mac, p, { unfinished: change });
  let why: string | null = null;
  for (const h of halves) {
    say(`Switching ${CALLED[h]}`);
    await switchTo(mac, p, h, v.id);
    if (h === 'backend') {
      const got = await checkInstalled(mac, p, v);
      // Its totals were compared on the copy. Here something may have been saved since.
      why = !got.ok ? got.why : got.totals.audit > audit ? worse(got.totals, { ...got.totals, audit }) : null;
    } else why = await webFails(mac, p, v);
    if (why !== null) return goBack(job, change, why);
  }
  const now = await bothFail(mac, p);
  if ('why' in now) return goBack(job, change, now.why);

  finish(mac, p, change, say, `Done: ${both(halves)} now run${halves.length > 1 ? '' : 's'} ${short(v)} (before: ${halves.map((h) => short(versionAt(p, from[h]!))).filter((s, i, all) => all.indexOf(s) === i).join(', ')})${change.copy ? `. The copy from before is in the Backups list: ${change.copy}` : ''}`);
  removeOld(mac, p, readNote(p).previous);
}
