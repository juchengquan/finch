// finch as launchd agents: its two programs, started at login and restarted when they exit.
//
//   bun run service:install [--data <folder>] [--new]   install both
//   bun run service:install --switch [--data <folder>]  make two of the finch from before the split
//   bun run service:install --back                      undo that, with everything saved since
//   bun run service:update [backend|web]                this checkout's commit, or back by itself
//   bun run service:uninstall
//
// What is where: service/places.ts. frontend/README.md says it for whoever uses it.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { installed } from './service/agents';
import { explain, install, onlyExplains, uninstall, type Asked } from './service/install';
import { thisMac, type Mac } from './service/mac';
import { afterError } from './service/after-error';
import { lock, Told } from './service/note';
import { HALVES, placesOf, type Half } from './service/places';
import { update, type Job } from './service/update';
import { removeTrials } from './service/trial';
import { buildCommit, removePartial, type Build } from './service/versions';

const USAGE = 'usage: bun run service:install [--data <folder>] [--new | --switch | --back], service:update [backend|web], or service:uninstall';

export type Command = { do: 'install'; asked: Asked } | { do: 'update'; halves: readonly Half[] } | { do: 'uninstall' };

export function parseArgs([action, ...rest]: string[]): Command {
  if (action === 'uninstall' && rest.length === 0) return { do: 'uninstall' };
  if (action === 'update' && rest.length === 0) return { do: 'update', halves: HALVES };
  if (action === 'update' && rest.length === 1 && (rest[0] === 'backend' || rest[0] === 'web')) return { do: 'update', halves: [rest[0]] };
  if (action !== 'install') throw new Error(USAGE);
  const asked: Asked = {};
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--data' && rest[i + 1] && !rest[i + 1].startsWith('--')) asked.data = resolve(rest[++i]);
    else if (rest[i] === '--switch' || rest[i] === '--back' || rest[i] === '--new') asked[rest[i].slice(2) as 'switch' | 'back' | 'new'] = true;
    else throw new Error(`can't read "${rest[i]}". ${USAGE}`);
  }
  if (Number(!!asked.switch) + Number(!!asked.back) + Number(!!asked.new) > 1 || (asked.back && asked.data)) throw new Error(USAGE);
  return { do: 'install', asked };
}

export interface Around { mac: Mac; build: Build; commit: string; home: string; env: Record<string, string | undefined>; say(line: string): void; mayStop(): void; begin(): void }

/** Does it, one run at a time. Throws when it can't or won't, with what is so then. */
export async function command(args: string[], { mac, build, commit, home, env, say, mayStop, begin }: Around): Promise<void> {
  const what = parseArgs(args);
  const p = placesOf(home, env);
  if (what.do === 'install' && onlyExplains(p, what.asked)) return explain(p, installed(p), what.asked.data ?? p.data, say);
  const ran = HALVES.filter((h) => mac.loaded(p.labels[h]));
  const stillRun = () => { try { return ran.every((h) => mac.loaded(p.labels[h])); } catch { return false; } };
  const unlock = lock(mac, p);
  let begun = false;
  try {
    // What a run that was cut off left: copies of the ledger first of all.
    removeTrials(mac, p);
    removePartial(mac, p);
    const job: Job = { mac, p, build, commit, say, mayStop, begin: () => { begin(); begun = true; } };
    if (what.do === 'install') await install(job, what.asked, env);
    else if (what.do === 'update') await update(job, what.halves);
    else await uninstall(job);
  } catch (err) {
    if (err instanceof Told || (!begun && stillRun())) throw err;
    throw await afterError(mac, p, err as Error, `bun run service:${args.map((a) => (/\s/.test(a) ? `'${a}'` : a)).join(' ')}`);
  } finally {
    unlock();
  }
}

if (import.meta.main) {
  let stop = false;
  let safe = true;
  // Ctrl-C: before anything is changed it ends there; after that it goes on to a good end, as
  // stopping halfway would leave what the next run has to put right.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      if (!stop) console.error(safe ? 'Stopping' : 'One moment: something is being changed, and this first sees it through');
      stop = true;
    });
  }
  try {
    const mac = thisMac();
    const repo = join(import.meta.dir, '../..');
    const git = (...argv: string[]) => mac.run(['/usr/bin/git', '-C', repo, ...argv]);
    const commit = git('rev-parse', 'HEAD').out.trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`${repo} is not a checkout of finch`);
    if (process.argv[2] !== 'uninstall' && git('status', '--porcelain').out.trim() !== '') console.log(`Only what is committed is installed (${commit.slice(0, 8)}): this checkout has other changes too.`);
    await command(process.argv.slice(2), {
      mac, commit, build: buildCommit(repo), home: homedir(), env: process.env,
      say: (line) => console.log(line),
      mayStop: () => { if (stop) throw new Error('stopped. Nothing was changed'); },
      begin: () => { if (stop) throw new Error('stopped. Nothing was changed'); safe = false; },
    });
  } catch (err) {
    console.error(`service: ${(err as Error).message}`);
    process.exit(1);
  }
}
