// backend/db/domain/_shared/clock.ts — the time the engine stamps on the rows it
// writes (`created_at`, `updated_at`, `confirmed_at`, …) from TypeScript.
//
// It is the wall clock everywhere except the parity-fixture export
// (scripts/export-fixtures.ts), which runs on a fixed time so two exports write
// the same files. Stamps the SQL takes from `datetime('now')` do not pass
// through here; the export restamps those itself.
import { localToday } from '@/shared/local-today';

let fixed: string | null = null;

/** Now, as an ISO-8601 UTC string (`2026-06-14T00:00:00.000Z`). */
export function nowIso(): string {
  return fixed ?? new Date().toISOString();
}

/** The day it is where finch runs, 'YYYY-MM-DD': a budget's period is over at midnight
 *  there, as on the user's calendar, not at midnight UTC. */
export function today(): string {
  return fixed?.slice(0, 10) ?? localToday();
}

/** Stamp `iso` instead of the wall clock while `fn` runs, then go back to the
 *  wall clock — even when `fn` throws. For the parity-fixture export only; the
 *  app and server never call it. Nesting throws: an inner call would restore
 *  the outer time out of order. */
export async function withFixedClock<T>(iso: string, fn: () => Promise<T>): Promise<T> {
  if (fixed !== null) throw new Error('withFixedClock: a fixed clock is already active; nesting would leave one set');
  const prev = fixed;
  fixed = new Date(iso).toISOString();
  try {
    return await fn();
  } finally {
    fixed = prev;
  }
}
