// Two app_state values the native app wrote first and the web now keeps too, so
// that neither app books what the other has settled. They travel in a `.finch`
// backup like the rest of app_state. Mirrors FinchCore's `AutoPostMark` and
// `AutoPostSince`.

import type { Exec } from '../../core/repo';
import { getAppState, setAppState } from '../../queries/appState';

/** The last day the generator ran, a JSON string 'YYYY-MM-DD'. */
const MARK_KEY = 'scheduledAutoPostThrough';
/** The first day the generator covered each auto-post template, a JSON
 *  `{ templateId: 'YYYY-MM-DD' }` with sorted keys. No date before it counts as
 *  missed (`missedFloor`): it was never going to be added. */
const SINCE_KEY = 'scheduledAutoPostSince';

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
