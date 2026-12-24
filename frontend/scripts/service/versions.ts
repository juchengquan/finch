// The versions of finch that are installed: each a whole build of one commit in a folder of its
// own, with the Node that runs it. Made from the commit, not from the checkout's files, and
// complete once version.json is there: that is written last.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Mac } from './mac';
import { pointsAt, textOf } from './mac';
import { HALVES, linkOf, versionsIn, type Half, type Places } from './places';

export interface Version {
  /** The folder's name: when it was built, and of which commit. */
  id: string;
  commit: string;
  /** What shared/api/version.ts said: two halves with different ones refuse each other's writes. */
  api: number;
  node: string;
  /** The web build's own name, which its pages carry. */
  web: string;
}

export const short = (v: { commit: string } | null) => (v ? v.commit.slice(0, 8) : 'none');
export const folderOf = (p: Places, id: string) => join(versionsIn(p), id);

export function versionAt(p: Places, id: string): Version | null {
  try { return { ...(JSON.parse(readFileSync(join(folderOf(p, id), 'version.json'), 'utf8')) as Version), id }; } catch { return null; }
}

/** What a half runs, or would at the next start. */
export function current(p: Places, half: Half): Version | null {
  const to = pointsAt(linkOf(p, half));
  return to === null ? null : versionAt(p, basename(to));
}

export const pointTo = (mac: Mac, p: Places, half: Half, id: string) => mac.link(linkOf(p, half), join('versions', id));

/** Room for a build: its packages are mostly shared with bun's cache, but need not be. */
export const ROOM_TO_BUILD = 2 * 1024 ** 3;

/** How a version is made. The tests have a quicker way. */
export type Build = (mac: Mac, p: Places, commit: string, dir: string, say: (line: string) => void) => Promise<Omit<Version, 'id'>>;

/** The version of `commit`: the one that is there, or a new one. */
export async function obtain(mac: Mac, p: Places, commit: string, build: Build, say: (line: string) => void): Promise<Version> {
  const ids = existsSync(versionsIn(p)) ? readdirSync(versionsIn(p)) : [];
  const there = ids.map((id) => versionAt(p, id)).find((v) => v?.commit === commit);
  if (there) return there;
  const free = mac.free(p.code);
  if (free < ROOM_TO_BUILD) throw new Error(`a build needs ${size(ROOM_TO_BUILD)} free, and there are ${size(free)}`);
  const stamp = new Date(mac.now()).toISOString().replace(/[-:]|\.\d+Z/g, '').replace('T', '-');
  const id = `${stamp}-${commit.slice(0, 8)}`;
  const dir = folderOf(p, id);
  mac.folder(dir);
  try {
    const made = await build(mac, p, commit, dir, say);
    mac.write(join(dir, 'version.json'), `${JSON.stringify({ id, ...made }, null, 2)}\n`);
  } catch (err) {
    mac.remove(dir);
    throw err;
  }
  return versionAt(p, id)!;
}

export const size = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`);

interface PinnedNode { version: string; sha256: Record<string, string> }

/** finch's own Node, below node/. Homebrew's needs some twenty other Homebrew packages, and
 *  better-sqlite3 loads only in the version it was made for: a `brew upgrade` would stop finch. */
export async function nodeFor(mac: Mac, p: Places, pin: PinnedNode, say: (line: string) => void, from = 'https://nodejs.org/dist'): Promise<string> {
  const dir = join(p.code, 'node', pin.version);
  const program = join(dir, 'bin/node');
  if (existsSync(program)) return program;
  const machine = `${process.platform}-${process.arch}`;
  const sha256 = pin.sha256[machine];
  if (!sha256) throw new Error(`there is no checksum for Node ${pin.version} on ${machine} in frontend/scripts/service/node.json`);
  const name = `node-v${pin.version}-${machine}`;
  say(`Fetching Node ${pin.version} for finch, once (50 MB)`);
  const partial = `${dir}.partial`;
  mac.remove(partial);
  mac.folder(partial);
  const failed = (why: string): Error => { mac.remove(partial); return new Error(`Node ${pin.version} could not be fetched from nodejs.org (${why}), and finch has none of its own yet. Nothing was changed: try again when there is a connection`); };
  let bytes: Uint8Array;
  try {
    const res = await fetch(`${from}/v${pin.version}/${name}.tar.gz`, { signal: AbortSignal.timeout(300_000) });
    if (!res.ok) throw new Error(`it answered ${res.status}`);
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch (err) { throw failed((err as Error).message); }
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw failed("what came doesn't have the checksum in frontend/scripts/service/node.json");
  await Bun.write(join(partial, 'node.tar.gz'), bytes);
  const { ok } = mac.run(['/usr/bin/tar', '-xzf', join(partial, 'node.tar.gz'), '-C', partial, '--strip-components', '1', `${name}/bin/node`, `${name}/LICENSE`]);
  mac.remove(join(partial, 'node.tar.gz'));
  if (!ok || mac.run([join(partial, 'bin/node'), '--version']).out.trim() !== `v${pin.version}`) throw failed("it doesn't run");
  mac.rename(partial, dir);
  return program;
}

/** The real build: the commit's files, its packages from the lock file, both programs. Done in
 *  the version's final folder, as Next.js writes that into what it builds. */
export const buildCommit = (repo: string): Build => async (mac, p, commit, dir, say) => {
  const must = (what: string, r: { ok: boolean; out: string; code: number | null }) => {
    if (r.code === null) throw new Error('stopped. Nothing was changed');
    if (!r.ok) throw new Error(`${what} failed for ${commit.slice(0, 8)}. Nothing was changed. Its last lines:\n${r.out.trim().split('\n').slice(-12).join('\n')}`);
  };
  say(`Building ${commit.slice(0, 8)} (about half a minute)`);
  const tar = join(dir, 'commit.tar');
  must('reading the commit', mac.run(['/usr/bin/git', '-C', repo, 'archive', '-o', tar, commit]));
  must('reading the commit', mac.run(['/usr/bin/tar', '-xf', tar, '-C', dir]));
  mac.remove(tar);
  const pin = JSON.parse(readFileSync(join(dir, 'frontend/scripts/service/node.json'), 'utf8')) as PinnedNode;
  const node = await nodeFor(mac, p, pin, say);
  mac.link(join(dir, 'node'), join('../../node', pin.version, 'bin/node'));
  // Its own Node first: better-sqlite3 is fetched for the one that is found. Nothing of the
  // shell's settings gets into the build.
  const env = { HOME: process.env.HOME ?? p.home, PATH: `${dirname(node)}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: process.env.TMPDIR ?? '/tmp', NEXT_TELEMETRY_DISABLED: '1' };
  const bun = process.execPath;
  must('installing the packages', mac.run([bun, 'install', '--frozen-lockfile'], { cwd: dir, env, stops: true }));
  must('building the backend', mac.run([bun, 'run', 'build'], { cwd: join(dir, 'backend'), env, stops: true }));
  must('building the web app', mac.run([bun, 'run', 'build'], { cwd: join(dir, 'frontend'), env, stops: true }));
  mac.remove(join(dir, 'frontend/.next/cache'));
  const api = Number(/export const API_VERSION = (\d+);/.exec(textOf(join(dir, 'shared/api/version.ts')) ?? '')?.[1]);
  const web = textOf(join(dir, 'frontend/.next/BUILD_ID'))?.trim();
  if (!api || !web || !existsSync(join(dir, 'backend/dist/main.js'))) throw new Error(`the build of ${commit.slice(0, 8)} isn't complete. Nothing was changed`);
  return { commit, api, node: pin.version, web };
};

/** Folders of a build or a download that was cut off. */
export function removePartial(mac: Mac, p: Places): void {
  for (const id of existsSync(versionsIn(p)) ? readdirSync(versionsIn(p)) : []) if (!versionAt(p, id)) mac.remove(folderOf(p, id));
  const nodes = join(p.code, 'node');
  for (const name of existsSync(nodes) ? readdirSync(nodes) : []) if (name.endsWith('.partial')) mac.remove(join(nodes, name));
}

/** Keep what runs and what ran before it. */
export function removeOld(mac: Mac, p: Places, previous: Partial<Record<Half, string>>): void {
  const keep = new Set(HALVES.flatMap((h) => [current(p, h)?.id, previous[h]]));
  const nodes = new Set<string>();
  for (const id of readdirSync(versionsIn(p))) {
    if (!keep.has(id)) mac.remove(folderOf(p, id));
    else try { nodes.add(basename(dirname(dirname(readlinkSync(join(folderOf(p, id), 'node')))))); } catch { /* it has none of finch's */ }
  }
  const all = join(p.code, 'node');
  if (nodes.size > 0 && existsSync(all)) for (const name of readdirSync(all)) if (!nodes.has(name)) mac.remove(join(all, name));
}
