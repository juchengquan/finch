// Keeping the ledger's exchange rates up to date: when the services are asked
// (fetch-rates.ts), and what happens to their answer. Server only. Follows the native
// app's RateAutoUpdater: about once a day, when finch is opened, today's rates only.
// Past days are never filled in, and stored transactions keep the rate they were booked
// at: a new rate counts for what is converted from then on.
//
// The ledger's lock is held to read which currencies are on, and again to store the
// answer. Never while the services are asked: that can take a minute, and every request
// would wait.

import { withDb, withWrite } from '@/backend/db/core/server';
import { stateStampOf } from '@/backend/db/core/state-stamp';
import { formatStateStamp } from '@/shared/state-stamp';
import type { ExchangeRate } from '@/shared/types/exchangeRates';
import { currenciesToFetch, planFetchedRates, stillHeld, storeFetchedRates } from '@/backend/db/domain/_app/fetched-rates';
import { askableCodes, collectRates, httpTransport, type Transport } from './fetch-rates';
import { readRateSettings, writeRateSettings } from './settings-file';
import type { RateStatus, RefreshResult } from '@/shared/types/rates';
import { logFault } from '@/backend/log';

/** iOS's "once a day": 20 hours, so that opening finch a little earlier than yesterday
 *  still counts as the next day, daylight saving or not. */
const MIN_INTERVAL_MS = 20 * 60 * 60 * 1000;
/** After the services couldn't be reached. A browser tab comes to the front far more
 *  often than an app is opened, and each try could be three timeouts. */
const RETRY_AFTER_MS = 30 * 60 * 1000;

export interface RateDeps {
  now: () => Date;
  transport: Transport;
}

const real: RateDeps = {
  now: () => new Date(),
  // Tests pass their own; one that forgets must not reach the network.
  transport: process.env.NODE_ENV === 'test' ? async () => null : httpTransport((url, init) => fetch(url, init)),
};
let live: RateDeps = real;

/** Test-only: what the route asks with, as when the services answer. Null puts it back. */
export function _setLiveRateDepsForTests(deps: RateDeps | null): void {
  live = deps ?? real;
}

/** FINCH_FETCH_RATES=0 turns every outside call off, "Refresh now" too. Any value that
 *  doesn't clearly say yes counts as no. */
export function outsideCallsAllowed(): boolean {
  const v = process.env.FINCH_FETCH_RATES?.trim().toLowerCase();
  return !v || ['1', 'true', 'yes', 'on'].includes(v);
}

/** The day, to a day either way: services east and west of here have another. */
const dayOf = (at: Date) => at.toISOString().slice(0, 10);

export async function rateStatus(at: Date = new Date()): Promise<RateStatus> {
  const { held, ...settings } = readRateSettings();
  // The switch and the times can be read also while the ledger can't.
  const named = Object.keys(held).length === 0 ? [] : await withDb(({ exec }) => stillHeld(exec, held, dayOf(at))).catch(() => []);
  return { allowed: outsideCallsAllowed(), ...settings, held: named };
}

export interface Refresh {
  result: RefreshResult;
  /** Every stored rate, when some were written. */
  rates?: ExchangeRate[];
  /** The stamp of the state `rates` came from (shared/state-stamp.ts). */
  stamp?: string;
  /** The currencies the services were asked for. */
  asked: string[];
}

// On globalThis, as in core/server.ts: a dev reload makes a second copy of this module,
// which must see a refresh the first one started.
interface ProcessRates {
  running: Promise<Refresh> | null;
  /** When the services were last asked, ms. Also holds when the settings can't be written. */
  lastTry: number | null;
}
const PROCESS_RATES = Symbol.for('finch.rates.process');
const proc = ((globalThis as Record<symbol, unknown>)[PROCESS_RATES] ??= { running: null, lastTry: null } satisfies ProcessRates) as ProcessRates;

/** Test-only: forget the last try. */
export function _resetRatesForTests(): void {
  proc.running = null;
  proc.lastTry = null;
}

/** Whether `ms` have passed since `then`. A time ahead of the clock was a wrong clock. */
const passed = (now: number, then: number | null, ms: number) => then === null || now < then || now - then >= ms;
const ms = (iso: string | null) => (iso === null ? null : Date.parse(iso));

/**
 * Fetch rates if it is time to (`auto`, finch was opened), or because someone asked,
 * whatever the switch and the time say. One refresh runs at a time: an opening that
 * finds one running gets its answer, and so does a request, unless it is about a
 * currency that one wasn't asked for (just switched on).
 */
export async function refreshRates({ auto }: { auto: boolean }, deps: RateDeps = live): Promise<Refresh> {
  if (!outsideCallsAllowed()) return { result: { kind: 'off' }, asked: [] };
  while (proc.running) {
    const other = await proc.running;
    if (auto) return other;
    if (other.asked.length === 0) continue;
    const wanted = askableCodes(await withDb(({ exec }) => currenciesToFetch(exec)));
    if (wanted.every((c) => other.asked.includes(c))) return other;
  }
  const run = refresh(auto, deps);
  const clear = () => {
    if (proc.running === run) proc.running = null;
  };
  proc.running = run;
  run.then(clear, clear);
  return run;
}

async function refresh(auto: boolean, { now, transport }: RateDeps): Promise<Refresh> {
  if (auto) {
    const settings = readRateSettings();
    if (!settings.auto) return { result: { kind: 'off' }, asked: [] };
    const t = now().getTime();
    const due = passed(t, ms(settings.lastUpdated), MIN_INTERVAL_MS)
      && passed(t, ms(settings.lastFailed), RETRY_AFTER_MS)
      && passed(t, proc.lastTry, RETRY_AFTER_MS);
    if (!due) return { result: { kind: 'notDue' }, asked: [] };
  }
  const asked = askableCodes(await withDb(({ exec }) => currenciesToFetch(exec)));
  if (asked.length === 0) return { result: { kind: 'skipped' }, asked };

  proc.lastTry = now().getTime();
  const { rates: fetched, missing } = await collectRates(asked, now(), transport);
  if (fetched.length === 0) {
    remember({ lastFailed: now().toISOString() });
    return { result: { kind: 'failed' }, asked };
  }
  // Compared with the ledger as it is now: a rate may have been typed in meanwhile.
  // Looked at first, because a write with nothing in it would still touch the ledger.
  const { held } = readRateSettings();
  const today = dayOf(now());
  let plan = await withDb(({ exec }) => planFetchedRates(exec, fetched, held, today));
  let rates: ExchangeRate[] | undefined;
  let stamp: string | undefined;
  if (plan.write.length > 0) {
    const state = await withWrite(async (exec) => {
      plan = await planFetchedRates(exec, fetched, held, today);
      await storeFetchedRates(exec, plan.write);
    });
    rates = state.exchangeRates;
    const s = stateStampOf(state);
    if (s) stamp = formatStateStamp(s);
  }
  // Also when some are missing: asking again in an hour wouldn't find more. What was held
  // back is noted too, for the page to say and the next fetches to compare with.
  remember({ lastUpdated: now().toISOString(), lastFailed: null, held: plan.heldRates });
  return { result: { kind: 'done', written: plan.write.length, same: plan.same, kept: plan.kept, held: plan.held, missing }, rates, stamp, asked };
}

/** The rates are stored by now, so failing to note it mustn't look like a failure. */
function remember(patch: Parameters<typeof writeRateSettings>[0]): void {
  try {
    writeRateSettings(patch);
  } catch (err) {
    logFault('Could not note when exchange rates were fetched', err);
  }
}
