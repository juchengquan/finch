// The files that tell launchd about finch's two programs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentFile, linkOf, type Half, type Places } from './places';
import { PATH, textOf } from './mac';

const xml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const plain = (s: string) => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

export interface Agent {
  label: string;
  args: string[];
  folder: string;
  env: Record<string, string>;
}

/** The program of one half in a folder that has a version, or a link to one. */
export function programOf(root: string, half: Half, port: number): { args: string[]; folder: string } {
  const node = [join(root, 'node'), '--import', join(root, 'frontend/scripts/service/keep-log-small.mjs')];
  return half === 'backend'
    ? { args: [...node, 'dist/main.js'], folder: join(root, 'backend') }
    // As package.json's "start": on localhost by IPv4, where Tailscale connects.
    : { args: [...node, '../node_modules/next/dist/bin/next', 'start', '-H', 'localhost', '-p', String(port)], folder: join(root, 'frontend') };
}

/** `settings`: the owner's FINCH_* settings. All of them are the backend's: the web app has none. */
export function agentOf(p: Places, half: Half, data: string, settings: Record<string, string>): Agent {
  const { args, folder } = programOf(linkOf(p, half), half, p.ports[half]);
  const env = { PATH, NODE_ENV: 'production', FINCH_LOG: join(p.logs, `${half}.log`) };
  return {
    label: p.labels[half], args, folder,
    env: half === 'backend'
      ? { ...settings, ...env, FINCH_DB_DIR: data, FINCH_PORT: String(p.ports.backend) }
      : { ...env, NODE_OPTIONS: '--dns-result-order=ipv4first' },
  };
}

export function render(a: Agent): string {
  const values: Record<string, string> = {
    LABEL: xml(a.label), FOLDER: xml(a.folder), LOG: xml(a.env.FINCH_LOG),
    ARGUMENTS: a.args.map((v) => `\n\t\t<string>${xml(v)}</string>`).join(''),
    SETTINGS: Object.entries(a.env).map(([k, v]) => `\n\t\t<key>${xml(k)}</key>\n\t\t<string>${xml(v)}</string>`).join(''),
  };
  // In one pass, so that a folder called __LABEL__ stays what it is.
  return readFileSync(join(import.meta.dir, 'agents.plist'), 'utf8').replace(/__([A-Z]+)__/g, (_, key: string) => values[key]);
}

/** Reads one that `render` wrote, or the installer from before the split. */
export function parse(text: string): Agent {
  const strings = (part: string) => [...part.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => plain(m[1]));
  const after = (key: string, what: string) => new RegExp(`<key>${key}</key>\\s*<${what}>([\\s\\S]*?)</${what}>`).exec(text)?.[1] ?? '';
  return {
    label: plain(after('Label', 'string')),
    args: strings(after('ProgramArguments', 'array')),
    folder: plain(after('WorkingDirectory', 'string')),
    env: Object.fromEntries([...after('EnvironmentVariables', 'dict').matchAll(/<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g)].map((m) => [plain(m[1]), plain(m[2])])),
  };
}

export type Installed =
  | { kind: 'none' }
  /** finch as one program, from before the split. */
  | { kind: 'single'; text: string; tree: string; data: string; port: number; settings: Record<string, string> }
  /** The two programs; `missing` is a half without its file. */
  | { kind: 'two'; missing: Half[]; data: string | null; settings: Record<string, string> }
  | { kind: 'unknown'; file: string };

/** FINCH_* that say where and how, and aren't the owner's. */
const OURS = ['FINCH_DB_DIR', 'FINCH_PORT', 'FINCH_LOG'];
export const settingsIn = (env: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => /^FINCH_/.test(e[0]) && !/^FINCH_TRY_/.test(e[0]) && !OURS.includes(e[0]) && e[1] !== undefined));

/** The ledger that the backend's agent serves; null when there is none to tell. */
export const ledgerIn = (there: Installed): string | null =>
  (there.kind === 'two' && there.data !== null ? join(there.data, there.settings.FINCH_DB_FILE ?? 'finch.sqlite3') : null);

/** What the agents' files say is installed. */
export function installed(p: Places): Installed {
  const texts = { backend: textOf(agentFile(p, 'backend')), web: textOf(agentFile(p, 'web')) };
  const isOurs = (half: Half) => texts[half] !== null && parse(texts[half]!).folder.startsWith(`${linkOf(p, half)}/`);
  if (texts.backend === null && texts.web === null) return { kind: 'none' };
  if (texts.web !== null && !isOurs('web')) {
    const { args, folder, env } = parse(texts.web);
    if (texts.backend !== null || args.slice(1, 3).join(' ') !== 'run start' || !env.FINCH_DB_DIR) return { kind: 'unknown', file: agentFile(p, 'web') };
    return { kind: 'single', text: texts.web, tree: folder, data: env.FINCH_DB_DIR, port: Number(args[args.indexOf('-p') + 1]), settings: settingsIn(env) };
  }
  if (texts.backend !== null && !isOurs('backend')) return { kind: 'unknown', file: agentFile(p, 'backend') };
  const env = texts.backend === null ? null : parse(texts.backend).env;
  return { kind: 'two', missing: (['backend', 'web'] as const).filter((h) => texts[h] === null), data: env?.FINCH_DB_DIR ?? null, settings: settingsIn(env ?? {}) };
}
