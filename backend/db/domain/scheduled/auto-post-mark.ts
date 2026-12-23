// What the generator remembers between runs, in app_state, so it travels in a
// `.finch` backup. The native app wrote the first two before the web did; with
// them neither app books what the other has settled. Mirrors FinchCore's
// `AutoPostMark`, `AutoPostSince` and `ScheduledRefused`.

import type { Exec } from '../../core/repo';
import { getAppState, setAppState } from '../../queries/appState';

/** The last day the generator ran, a JSON string 'YYYY-MM-DD'. */
const MARK_KEY = 'scheduledAutoPostThrough';
/** The first day the generator covered each auto-post template, a JSON
 *  `{ templateId: 'YYYY-MM-DD' }` with sorted keys. No date before it counts as
 *  missed (`missedFloor`): it was never going to be added. */
const SINCE_KEY = 'scheduledAutoPostSince';
/** The dates the web's generator had no exchange rate for, a JSON
 *  `{ templateId: ['YYYY-MM-DD', …] }`, sorted. The mark moves on past them and a
 *  later date's booking makes them `lapsed`, so without this nothing would say they
 *  were never added. (The native app sends a notification instead.) */
const REFUSED_KEY = 'scheduledRefused';

export const isYMD = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

async function loadJson(exec: Exec, key: string): Promise<unknown> {
  const raw = await getAppState(exec, key);
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null; // unreadable reads as absent
  }
}

function dayAfter(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** The first day a run on `today` may book, from the mark the last one left; null
 *  with no mark, when it catches up from each template's start.
 *
 *  A run on a later day starts the day after the mark. One on the mark's own day
 *  covers that day again, so an item added after the first run still gets it; what
 *  is booked already is not booked twice. */
export async function loadFloor(exec: Exec, today: string): Promise<string | null> {
  const mark = await loadJson(exec, MARK_KEY);
  if (!isYMD(mark)) return null;
  return mark < today ? dayAfter(mark) : today;
}

/** Record a run on `today` that booked from `floor` on. The mark never moves back,
 *  so a clock set back can't open settled days again. */
export async function recordRun(exec: Exec, today: string, floor: string | null): Promise<void> {
  const mark = await loadJson(exec, MARK_KEY);
  if (!isYMD(mark) || mark < today) await setAppState(exec, MARK_KEY, JSON.stringify(today));

  // A template newly covered (added or switched on since the last run) starts from
  // this run's floor, or its own start when there was none; one no longer covered
  // is dropped, so switching it on again starts afresh.
  const before = await loadAutoPostSince(exec);
  const covered = await exec('SELECT id, start_date FROM scheduled_templates WHERE is_active = 1 AND auto_post = 1');
  const since: Record<string, string> = {};
  for (const { id, start_date } of covered.sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))) {
    const start = String(start_date ?? '').slice(0, 10);
    since[String(id)] = before[String(id)] ?? floor ?? (isYMD(start) ? start : today);
  }
  const ids = Object.keys(since);
  if (ids.length !== Object.keys(before).length || ids.some((id) => before[id] === undefined)) {
    await setAppState(exec, SINCE_KEY, JSON.stringify(since));
  }
}

export async function loadAutoPostSince(exec: Exec): Promise<Record<string, string>> {
  const map = await loadJson(exec, SINCE_KEY);
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  return Object.fromEntries(Object.entries(map).filter(([, day]) => isYMD(day)));
}

export async function loadRefused(exec: Exec): Promise<Record<string, string[]>> {
  const map = await loadJson(exec, REFUSED_KEY);
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  const out: Record<string, string[]> = {};
  for (const [id, dates] of Object.entries(map)) {
    const days = Array.isArray(dates) ? dates.filter(isYMD) : [];
    if (days.length) out[id] = days;
  }
  return out;
}

/** Add a run's refused dates to the ones before, less those posted or skipped since
 *  and those of a deleted template. */
export async function recordRefused(exec: Exec, refused: Record<string, string[]>, skips: Record<string, string[]>): Promise<void> {
  const before = await loadRefused(exec);
  const after: Record<string, string[]> = {};
  for (const id of [...new Set([...Object.keys(before), ...Object.keys(refused)])].sort()) {
    if (!(await exec('SELECT 1 FROM scheduled_templates WHERE id = ?', [id])).length) continue;
    const posted = await exec('SELECT COALESCE(occurrence_date, date) AS d FROM entries WHERE source_template_id = ?', [id]);
    const settled = new Set([...posted.map((r) => String(r.d)), ...(skips[id] ?? [])]);
    const left = [...new Set([...(before[id] ?? []), ...(refused[id] ?? [])])].filter((d) => !settled.has(d)).sort();
    if (left.length) after[id] = left;
  }
  if (JSON.stringify(after) !== JSON.stringify(before)) await setAppState(exec, REFUSED_KEY, JSON.stringify(after));
}
