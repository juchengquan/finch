// Fetched rates that were held back as too far from the last one known, kept in the
// settings file beside the ledger (never in it): a rate typed upside down once would
// otherwise hold every right one back for 90 days, with nothing said.
//
// A held rate is believed when the three newest fetched days held in a row are within
// a factor of 3 of each other, the same jump a stored rate is allowed. They are days the
// services gave a rate for, not days of the calendar: Friday and Monday follow each
// other. A rate that is not held back ends the row (`planFetchedRates` forgets it).

/** One fetched rate that was held back, and the day it was for. */
export interface HeldRate {
  date: string;
  rate: number;
}

/** Held rates by currency, oldest first. */
export type HeldRates = Record<string, HeldRate[]>;

/** A currency doesn't become three times as dear in a few weeks. A service that slips a
 *  digit, or turns a rate round, would, and every total with it. */
export const MAX_JUMP = 3;
/** Different fetched days that must agree before a held rate is believed. */
const AGREEING_DAYS = 3;
/** A held rate older than this says nothing about today's. As long as the last rate
 *  stays comparable (fetched-rates.ts, 90 days), so three held days add up even when
 *  finch is opened less than twice a month. */
const HELD_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;

/** A held rate as the settings file has it, or null when it isn't one. */
export function heldRate(v: unknown): HeldRate | null {
  if (!v || typeof v !== 'object') return null;
  const { date, rate } = v as Record<string, unknown>;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return null;
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? { date, rate } : null;
}

/** `history` without the days that no longer count, and with no currency left empty.
 *  Tomorrow counts: it may be that already further east. A later day is a wrong clock's,
 *  and would stay the newest until it came. */
export function pruneHeld(history: HeldRates, today: string): HeldRates {
  const out: HeldRates = {};
  for (const [code, days] of Object.entries(history)) {
    const kept = days.filter(({ date }) => {
      const age = Date.parse(today) - Date.parse(date);
      return age >= -DAY_MS && age <= HELD_DAYS * DAY_MS;
    });
    if (kept.length > 0) out[code] = kept;
  }
  return out;
}

/** `history` with one more held rate for `code`; for the same day it replaces the one
 *  there. */
export function noteHeld(history: HeldRates, code: string, held: HeldRate): HeldRates {
  const others = (history[code] ?? []).filter((d) => d.date !== held.date);
  return { ...history, [code]: [...others, held].sort((a, b) => (a.date < b.date ? -1 : 1)) };
}

/** Whether the newest held days agree with each other. */
export function agreeing(days: readonly HeldRate[]): boolean {
  const rates = days.slice(-AGREEING_DAYS).map((d) => d.rate);
  return rates.length === AGREEING_DAYS && Math.max(...rates) <= Math.min(...rates) * MAX_JUMP;
}
