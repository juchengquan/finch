// Asking finch's programs how they are: whether the right version answers, with the ledger open,
// and what the ledger adds up to.
import { join } from 'node:path';
import type { Answer, Mac, Started } from './mac';
import { PATH } from './mac';
import { programOf } from './agents';
import type { Half, Places } from './places';
import { folderOf, type Version } from './versions';

/** What a ledger adds up to. Two versions that read the same one give the same text; `audit`
 *  is apart, as a newer one may check more. */
export interface Totals { text: string; entries: number; audit: number }

const json = <T>(a: Answer | null): T | null => { try { return a ? (JSON.parse(a.text) as T) : null; } catch { return null; } };

interface State {
  transactions: { id: string; amount: number; pending?: boolean }[];
  accounts: { id: string; balance: number }[];
  budgets: { id: string }[];
  scheduled: { id: string }[];
  ledgers: { id: string }[];
}

/** From /api/state and /api/db-info at `url`. Null when either isn't had. Only counts and a
 *  checksum leave here: no name and no amount is kept or said. */
export async function totalsAt(mac: Mac, url: string): Promise<Totals | null> {
  const [s, info] = [await mac.ask(`${url}/api/state`, { ms: 30_000 }), await mac.ask(`${url}/api/db-info`, { ms: 30_000 })];
  const state = s?.status === 200 ? json<State>(s) : null;
  const audit = info?.status === 200 ? json<{ audit?: { problemCount?: number } }>(info)?.audit?.problemCount : undefined;
  if (!state || !Array.isArray(state.transactions) || !Array.isArray(state.accounts) || audit === undefined) return null;
  const sum = (rows: (string | number | boolean | undefined)[][]) => new Bun.CryptoHasher('sha256').update(JSON.stringify(rows.map((r) => r.map(String)).sort((a, b) => (a[0] < b[0] ? -1 : 1)))).digest('hex').slice(0, 16);
  const ids = (rows: { id: string }[] | undefined) => sum((rows ?? []).map((r) => [r.id]));
  return {
    entries: state.transactions.length, audit,
    text: [
      `${state.transactions.length} transactions ${sum(state.transactions.map((t) => [t.id, t.amount, t.pending]))}`,
      `${state.accounts.length} accounts ${sum(state.accounts.map((a) => [a.id, a.balance]))}`,
      `ledgers ${ids(state.ledgers)}`, `budgets ${ids(state.budgets)}`, `scheduled ${ids(state.scheduled)}`,
    ].join(', '),
  };
}

export interface Health { build?: string; apiVersion?: number; ledger?: { state: string; code?: string; message?: string } }
export const healthAt = async (mac: Mac, url: string): Promise<Health | null> => json<Health>(await mac.ask(`${url}/api/health`, { ms: 5000 }));

export type Checked = { ok: true; totals: Totals } | { ok: false; why: string; refused: boolean };

export const LIMIT_S = 60;

/** Wait until `done` gives something, or `ended` says that waiting is no use, or the limit. */
async function wait<T>(mac: Mac, done: () => Promise<T | null>, ended: () => string | null, silent: string, limit = LIMIT_S): Promise<T | string> {
  for (const end = mac.now() + limit * 1000; ;) {
    const got = await done();
    if (got !== null) return got;
    const over = ended();
    if (over !== null) return over;
    if (mac.now() >= end) return silent;
    await mac.sleep(250);
  }
}

/** The finch from before the split, asked as its own pages ask it. */
export const singleUrl = (port: number) => `http://127.0.0.1:${port}/finch`;
export const singleServes = (mac: Mac, port: number, ended: () => string | null = () => null): Promise<Totals | string> =>
  wait(mac, () => totalsAt(mac, singleUrl(port)), ended, "it doesn't answer with its ledger open");

/** Says so when launchd's program under this name has ended by itself: seen gone for a while,
 *  as launchd starts it again only after a pause. */
export function goneFor(mac: Mac, p: Places, half: Half): () => string | null {
  let since: number | null = null;
  return () => {
    if (mac.pid(p.labels[half]) !== null) since = null;
    else since ??= mac.now();
    return since !== null && mac.now() - since >= 3000 ? `it ends by itself right after its start (where, is at the end of ${join(p.logs, `${half}.log`)})` : null;
  };
}

/** Whether version `id` answers at `url` with the ledger open and readable. */
export async function checkBackend(mac: Mac, url: string, id: string, ended: () => string | null): Promise<Checked> {
  const health = await wait(mac, async () => {
    const h = await healthAt(mac, url);
    return h?.build === id && h.ledger && !['notOpen', 'busy'].includes(h.ledger.state) ? h : null;
  }, ended, "it doesn't answer, or not with the ledger open");
  if (typeof health === 'string') return { ok: false, why: health, refused: false };
  if (health.ledger!.state !== 'open') return { ok: false, why: `it won't open the ledger (${health.ledger!.code ?? health.ledger!.state})`, refused: health.ledger!.state === 'refused' };
  const totals = await totalsAt(mac, url);
  return totals ? { ok: true, totals } : { ok: false, why: "it has the ledger open and can't read it", refused: false };
}

/** Whether this very build of the web app answers, with the prefix and as Tailscale asks,
 *  which cuts it off. Null when it does. */
export async function checkWeb(mac: Mac, url: string, version: Version, ended: () => string | null): Promise<string | null> {
  const page = async (path: string) => { const a = await mac.ask(url + path, { ms: 5000 }); return a?.status === 200 && a.text.includes(version.web); };
  const got = await wait(mac, async () => ((await page('/finch/accounts')) && (await page('/accounts')) ? true : null), ended, "its pages don't answer");
  return got === true ? null : got;
}

/** Whether the backend takes a save from the web app that is installed: it looks at the version
 *  a save names before it reads what is saved, and this one can't be read, so nothing is. */
export async function takesSaves(mac: Mac, url: string, api: number): Promise<boolean> {
  const a = await mac.ask(`${url}/api/mutate`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-finch-request': '1', 'x-finch-api': String(api) }, body: 'not a save' });
  return a?.status === 400;
}

/** Start one half of a version beside what runs, on a free port, until `stop`. */
export async function startHere(mac: Mac, p: Places, half: Half, v: Version, data?: string): Promise<Started & { url: string }> {
  const port = await mac.freePort();
  const root = folderOf(p, v.id);
  const { args, folder } = programOf(root, half, port);
  const [node, , , ...rest] = args;
  const env: Record<string, string> = { PATH, HOME: process.env.HOME ?? p.home, NODE_ENV: 'production' };
  const program = mac.start([node, '--import', join(import.meta.dir, '../stop-with-parent.mjs'), ...rest], {
    cwd: folder,
    env: half === 'backend' ? { ...env, FINCH_DB_DIR: data!, FINCH_PORT: String(port), FINCH_FETCH_RATES: '0' } : { ...env, NODE_OPTIONS: '--dns-result-order=ipv4first' },
  });
  return { ...program, url: `http://127.0.0.1:${port}` };
}

export const hasEnded = (s: Started) => () => (s.ended() === null ? null : 'it ends by itself right after its start');
