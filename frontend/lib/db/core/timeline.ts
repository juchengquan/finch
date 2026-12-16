// The overwrite warning's model (plans/2026-12-15-contract-and-versions-design.md
// §7): a never-reset count of the user's changes per timeline, and the lineage
// of how much of every other timeline a ledger contains. FinchCore's
// LedgerTimeline.swift is the same code; contract/fixtures/overwrite-examples.json
// holds both to the same verdicts.
//
// A *timeline* is one live file between two replacements, named by
// db_metadata.instance_id: new on a fresh file, on every import or restore (on
// the staged copy, before the swap), and when an older build's visit ends it.
// An export never changes it.
//
// vec(file) = lineage + { instance_id: change_count } when that count isn't 0:
// what the file contains. An import is safe exactly when the pack holds at
// least as much of every timeline as the live ledger does.

import type { Exec } from './repo';
import { canonicalJson } from './contract-dump';

/** A lineage count meaning "that timeline ended, and this file holds all of it" (§7.1). */
export const SENTINEL = 2 ** 53;

export type Vec = Readonly<Record<string, number>>;

export interface Timeline {
  instanceId: string;
  changeCount: number;
  lineage: Vec;
  /** 1 only on a ledger that existed before the timeline step: its next import warns, once. */
  historyUnknown: boolean;
}

export type Verdict = { kind: 'ok' } | { kind: 'warn'; count: number | null };

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= SENTINEL;

/** A lineage as stored: a JSON object of whole counts from 0 to the sentinel. Null when it isn't one. */
export function parseLineage(raw: unknown): Vec | null {
  if (typeof raw !== 'string') return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
    if (!isCount(n)) return null;
    if (n > 0) out[k] = n;
  }
  return out;
}

/**
 * The ledger's timeline. Null for a ledger from before the timeline step (no
 * columns: a pack like that holds nothing this model can vouch for), and
 * 'unreadable' when its columns hold something no finch writes.
 */
export async function readTimeline(exec: Exec): Promise<Timeline | null | 'unreadable'> {
  const cols = new Set((await exec(`SELECT name FROM pragma_table_info('db_metadata')`)).map((r) => String(r.name)));
  if (!['instance_id', 'change_count', 'lineage', 'history_unknown'].every((c) => cols.has(c))) return null;
  const row = (await exec('SELECT instance_id, change_count, lineage, history_unknown FROM db_metadata WHERE id = 1'))[0];
  if (!row) return null;
  const lineage = parseLineage(row.lineage);
  const count = Number(row.change_count);
  if (lineage === null || !isCount(count) || typeof row.instance_id !== 'string') return 'unreadable';
  return { instanceId: row.instance_id, changeCount: count, lineage, historyUnknown: Number(row.history_unknown) === 1 };
}

/** What a file contains: its lineage, plus its own timeline when it has changes. */
export function vecOf(t: Timeline | null | 'unreadable'): Vec {
  if (t === null || t === 'unreadable') return {};
  return t.changeCount > 0 ? { ...t.lineage, [t.instanceId]: Math.max(t.changeCount, t.lineage[t.instanceId] ?? 0) } : t.lineage;
}

/**
 * §7.4. `live` is the ledger the import would replace: 'unopened' when this
 * build refused or holds it (a copy of it is kept on replace), 'unreadable'
 * when its timeline can't be read. `pack` is vec() of the staged copy, read
 * after its upgrade; a pack from before the timeline step gives {}.
 */
export function verdict(live: Timeline | null | 'unopened' | 'unreadable', pack: Vec): Verdict {
  if (live === 'unopened') return { kind: 'ok' }; // 1
  if (live === 'unreadable' || live === null) return { kind: 'warn', count: null };
  if (live.historyUnknown) return { kind: 'warn', count: null }; // 2
  const L = vecOf(live); // 3
  const keys = Object.keys(L);
  if (keys.length === 0) return { kind: 'ok' }; // 4
  if (keys.some((k) => L[k] === SENTINEL && (pack[k] ?? 0) < SENTINEL)) return { kind: 'warn', count: null }; // 5
  const missing = keys.reduce((sum, k) => sum + Math.max(0, L[k] - (pack[k] ?? 0)), 0); // 6
  return missing === 0 ? { kind: 'ok' } : { kind: 'warn', count: missing }; // 7
}

const hasTimeline = async (exec: Exec): Promise<boolean> =>
  (await exec(`SELECT 1 FROM pragma_table_info('db_metadata') WHERE name = 'change_count'`)).length > 0;

/** One user change on this timeline (§7.2). The caller decides that it was one. A
 *  ledger without the columns (only a file no finch writes: a newer one would have
 *  run this build's steps) has nowhere to count it, and its imports always warn. */
export async function noteUserChange(exec: Exec): Promise<void> {
  if (!(await hasTimeline(exec))) return;
  await exec('UPDATE db_metadata SET change_count = change_count + 1 WHERE id = 1');
}

/** `total_changes()` of the connection: rows changed since it opened. */
export async function totalChanges(exec: Exec): Promise<number> {
  return Number(Object.values((await exec('SELECT total_changes() AS n'))[0] ?? {})[0] ?? 0);
}

/**
 * Run a user action and count it when it changed rows (§7.2): `total_changes()`
 * read immediately before and after `body` alone. An UPDATE that writes the same
 * values, or a trigger's row, can only overcount, which gives a needless warning,
 * never a missed one. Ambient actions don't come through here.
 */
export async function countingUserChange<T>(exec: Exec, body: () => Promise<T>): Promise<T> {
  const before = await totalChanges(exec);
  const out = await body();
  if ((await totalChanges(exec)) > before) await noteUserChange(exec);
  return out;
}

const write = (exec: Exec, t: Omit<Timeline, 'historyUnknown'>, historyUnknown?: boolean) =>
  exec(
    `UPDATE db_metadata SET instance_id = ?, change_count = ?, lineage = ?${historyUnknown === undefined ? '' : ', history_unknown = ?'} WHERE id = 1`,
    [t.instanceId, t.changeCount, canonicalJson(t.lineage), ...(historyUnknown === undefined ? [] : [historyUnknown ? 1 : 0])],
  );

/**
 * End the timeline, once per older build's visit (§2.6.2 step 0): its edits
 * weren't counted, so the lineage records the current timeline at the sentinel
 * and a new one starts at 0. A ledger without the columns has no timeline yet;
 * the timeline step starts it with history_unknown anyway.
 */
export async function endTimeline(exec: Exec, newInstanceId: string): Promise<void> {
  const t = await readTimeline(exec);
  if (t === null) return;
  const lineage = t === 'unreadable' ? {} : { ...t.lineage };
  if (t !== 'unreadable') lineage[t.instanceId] = SENTINEL;
  await write(exec, { instanceId: newInstanceId, changeCount: 0, lineage });
  // A lineage nobody can read can't say what this file holds: warn at its next import.
  if (t === 'unreadable') await exec('UPDATE db_metadata SET history_unknown = 1 WHERE id = 1');
}

/** An import's staged copy, before the swap (§7.1): a new timeline, holding the
 *  pack's. A copy without the columns has no timeline to renew (see noteUserChange). */
export async function startImportedTimeline(exec: Exec, newInstanceId: string, packVec: Vec): Promise<void> {
  if (!(await hasTimeline(exec))) return;
  await write(exec, { instanceId: newInstanceId, changeCount: 0, lineage: packVec }, false);
}
