// Trying a version on a copy of the ledger before it gets the real one, and the copy that is made
// first. What is copied is the owner's real data: it is for this user only, inside finch's own
// folder, and gone at the end whatever happens. What a cut-off run left goes at the next one.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { intoOneFile, savedSince, markOf, type Mark } from './changes';
import { checkBackend, checkWeb, hasEnded, startHere, takesSaves, type Totals } from './check';
import type { Mac } from './mac';
import type { Places } from './places';
import { updateCopy } from '@/shared/update-copy';
import { size, type Version } from './versions';

const PREFIX = 'trial-';

export function removeTrials(mac: Mac, p: Places): void {
  for (const name of existsSync(p.code) ? readdirSync(p.code) : []) if (name.startsWith(PREFIX)) mac.remove(join(p.code, name));
}

export async function withTrial<T>(mac: Mac, p: Places, fn: (dir: string) => Promise<T>): Promise<T> {
  removeTrials(mac, p);
  const dir = join(p.code, `${PREFIX}${process.pid}`);
  mac.folder(dir);
  try { return await fn(dir); } finally { mac.remove(dir); }
}

/** What a file or folder is called while it is still being copied. A name that only finch uses, as
 *  one that is there goes: whatever else is beside a ledger is somebody's. */
export const partialOf = (path: string): string => join(dirname(path), `.finch-install-${basename(path)}.partial`);

/** Bytes in a folder with all in it, or of a file. */
export function bytesIn(path: string): number {
  const s = statSync(path, { throwIfNoEntry: false });
  if (!s) return 0;
  return s.isDirectory() ? readdirSync(path).reduce((n, name) => n + bytesIn(join(path, name)), 0) : s.size;
}

export function needRoom(mac: Mac, where: string, bytes: number, what: string): void {
  const [need, free] = [Math.ceil(bytes * 1.1) + 100 * 1024 ** 2, mac.free(where)];
  if (free < need) throw new Error(`${what} needs ${size(need)} free, and there are ${size(free)}. Nothing was changed`);
}

/** Have the finch at `url` write a copy that stays in the Backups list, and give it a name that
 *  says what it was made before: `finch-<time>.update.kept.finch.bak`. finch prunes no `.kept.`
 *  one. Only those of updates are ever deleted here (`removeOldCopies`). Gives the file. */
export async function keepCopy(mac: Mac, url: string, data: string, before: 'update' | 'switch' | 'back'): Promise<string> {
  needRoom(mac, data, bytesIn(join(data, 'finch.sqlite3')) + bytesIn(join(data, 'attachments')), 'a copy of the ledger');
  const a = await mac.ask(`${url}/api/backups`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-finch-request': '1' }, body: '{"force":true}', ms: 300_000 });
  let made: string | undefined;
  try { made = (JSON.parse(a?.text ?? '') as { path?: string }).path; } catch { /* below */ }
  if (a?.status !== 200 || !made || !existsSync(made)) throw new Error("finch couldn't make a copy of the ledger. Nothing was changed");
  const named = made.replace(/\.kept\.finch\.bak$/, `.${before}.kept.finch.bak`);
  mac.rename(made, named);
  return named;
}

/** The same before an install, when no finch runs that could write one: the ledger as one plain
 *  file, which the Backups list takes as well. Made in the trial's folder `dir`; `keep` puts it
 *  beside the ledger, under a name that no update deletes, and gives that. */
export async function copyFiles(mac: Mac, ledger: string, dir: string): Promise<{ file: string; mark: Mark | null; keep(): string }> {
  // Under its name only once it is whole. One that was cut off, here or in `putInPlace`, goes.
  const partial = partialOf(ledger);
  mac.remove(partial);
  const bytes = bytesIn(ledger) + bytesIn(`${ledger}-wal`);
  needRoom(mac, dir, 3 * bytes, 'trying the ledger');
  const file = join(dir, 'before/finch.sqlite3');
  mac.folder(dirname(file));
  for (const end of ['', '-wal']) if (existsSync(ledger + end)) mac.copy(ledger + end, file + end);
  try { await intoOneFile(file); } catch { throw new Error("the ledger can't be read. Nothing was changed"); }
  return {
    file, mark: await markOf(mac, file, dir),
    keep: () => {
      needRoom(mac, dirname(ledger), 2 * bytes, 'a copy of the ledger');
      const name = `finch-${new Date(mac.now()).toISOString().replace(/[:.]/g, '-').replace(/-\d{3}Z$/, 'Z')}.install.kept.sqlite3.bak`;
      mac.copy(file, partial);
      mac.rename(partial, join(dirname(ledger), name));
      return name;
    },
  };
}

/** Such a copy in the ledger's place; nobody may have that open. */
export async function putInPlace(mac: Mac, copy: string, ledger: string): Promise<void> {
  const next = partialOf(ledger);
  mac.remove(next);
  mac.copy(copy, next);
  // First, so that no -wal of the one that goes is left beside the one that comes.
  await intoOneFile(ledger);
  mac.replace(next, ledger);
}

/** How many of the copies that updates made stay (owner decision, 2026-12-25). */
const COPIES = 3;

/** After a good update: the older copies that updates made go. Only those, told by their whole
 *  name, and only plain files in `data`, the served ledger's folder. The newest by the time in the
 *  name stay, as a folder that was copied may have lost the files' own dates; and so do `needed`.
 *  One that can't be deleted is said, and is no fault of the update. */
export function removeOldCopies(mac: Mac, data: string, needed: readonly string[], say: (line: string) => void): void {
  const copies = readdirSync(data, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => ({ name: f.name, made: updateCopy(f.name) }))
    .filter((c): c is { name: string; made: { at: string; n: number } } => c.made !== null)
    .sort((a, b) => (a.made.at === b.made.at ? b.made.n - a.made.n : a.made.at < b.made.at ? 1 : -1));
  // readdir can give names in either order, and a sort by the file's date reads it wrong
  // once the folder was copied, so the same second is told by the number in the name.
  let gone = 0;
  for (const { name } of copies.slice(COPIES)) {
    if (needed.includes(name)) continue;
    try { mac.removeFile(join(data, name)); gone += 1; } catch (err) { if (!existsSync(join(data, name))) continue; say(`An older copy could not be deleted (${(err as NodeJS.ErrnoException).code ?? 'unknown'}): ${join(data, name)}`); }
  }
  if (gone > 0) say(`Deleted ${gone} older cop${gone === 1 ? 'y' : 'ies'} of the ledger that updates had made; the last ${COPIES} stay`);
}

/** The ledger out of a copy, as a folder finch can be started on. Without the receipts: a try
 *  reads none, and what isn't copied can't be left behind. */
export function unpack(mac: Mac, copy: string, dir: string): string {
  needRoom(mac, dirname(dir), 10 * bytesIn(copy), 'trying the ledger');
  mac.folder(dir);
  const { ok } = mac.run(['/usr/bin/unzip', '-qq', '-o', copy, 'finch.sqlite3', '-d', dir]);
  if (!ok || !existsSync(join(dir, 'finch.sqlite3'))) throw new Error("the copy of the ledger can't be read. Nothing was changed");
  return dir;
}

export const markOfCopy = async (mac: Mac, copy: string, trial: string): Promise<Mark | null> =>
  markOf(mac, join(unpack(mac, copy, join(trial, 'marked')), 'finch.sqlite3'), trial);
export { savedSince };

/** What is worse in `now` than in `then`, or null. */
export const worse = (now: Totals, then: Totals): string | null =>
  now.text !== then.text ? "it doesn't add the ledger up to the same totals" : now.audit > then.audit ? `it finds ${now.audit - then.audit} more problem${now.audit - then.audit === 1 ? '' : 's'} in the ledger` : null;

/** What one version makes of a copy; stops it again. */
export async function readsCopy(mac: Mac, p: Places, v: Version, dir: string): Promise<Totals> {
  const at = await startHere(mac, p, 'backend', v, dir);
  try {
    const got = await checkBackend(mac, at.url, v.id, hasEnded(at));
    if (!got.ok) throw new Error(got.why);
    if (!(await takesSaves(mac, at.url, v.api))) throw new Error("it doesn't take saves");
    return got.totals;
  } finally { await at.stop(); }
}

/** The new backend on a copy of the ledger. Gives why it won't do, or null. `then` is what the
 *  finch that runs makes of the same ledger. */
export async function tryBackend(mac: Mac, p: Places, v: Version, copy: string, trial: string, then: Totals): Promise<string | null> {
  try { return worse(await readsCopy(mac, p, v, unpack(mac, copy, join(trial, 'new'))), then); } catch (err) { return (err as Error).message; }
}

/** The new web app beside the one that runs. */
export async function tryWeb(mac: Mac, p: Places, v: Version): Promise<string | null> {
  const at = await startHere(mac, p, 'web', v);
  try { return await checkWeb(mac, at.url, v, hasEnded(at)); } finally { await at.stop(); }
}
