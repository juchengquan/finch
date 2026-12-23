// Automatic exchange rates in the ledger: which currencies to fetch, and storing what
// was fetched (backend/rates/). Not actions of /api/mutate: only the server stores a fetched
// rate, so a client can't pass a typed one off as fetched. They write past the
// dispatcher, so like iOS's they are ambient: not counted for the overwrite warning
// (design §7.2).

import type { Exec } from '../../core/repo';
import type { FetchedRate } from '@/backend/rates/fetch-rates';
import { effectiveTrackedCurrencies, normalizeTrackedCurrencies } from '@/shared/currencies';
import { MANUAL_SOURCE } from '@/shared/rate-entry';
import { readTrackedCurrencies } from '../../state';
import { agreeing, MAX_JUMP, noteHeld, pruneHeld, type HeldRates } from '@/backend/rates/held';
import { setExchangeRate } from './system';

/** The currencies that are switched on; while nobody has chosen, those in use, as
 *  `useTrackedCurrencies` works them out for the page. */
export async function currenciesToFetch(exec: Exec): Promise<string[]> {
  const inUse = await exec(
    'SELECT currency AS c FROM accounts UNION SELECT base_currency FROM ledgers UNION SELECT currency FROM exchange_rates',
  );
  return effectiveTrackedCurrencies(await readTrackedCurrencies(exec), normalizeTrackedCurrencies(inUse.map((r) => String(r.c))));
}

export interface RatePlan {
  write: FetchedRate[];
  /** Rates the ledger has already, figure and source. */
  same: number;
  /** Rates for a day that has one typed by hand. */
  kept: number;
  /** Currencies whose rate is too far from the last one to be believed. */
  held: string[];
  /** What is held after this fetching, for the settings file beside the ledger. */
  heldRates: HeldRates;
}

/** After this long the last rate says too little about today's. */
const COMPARABLE_DAYS = 90;

/** Whether a fetched rate can be right, going by the last one known for the currency: the
 *  latest up to its day (or `asOf`), typed or fetched. With none that is recent it is
 *  believed. */
async function isPlausible(exec: Exec, r: { currency: string; rate: number }, asOf: string): Promise<boolean> {
  if (!Number.isFinite(r.rate) || r.rate <= 0) return false;
  const [last] = await exec(
    `SELECT rate FROM exchange_rates
      WHERE currency = ? AND date <= ? AND date >= date(?, ?) AND rate > 0 AND COALESCE(source, '') <> 'derived'
      ORDER BY date DESC LIMIT 1`,
    [r.currency, asOf, asOf, `-${COMPARABLE_DAYS} days`],
  );
  return !last || (r.rate <= Number(last.rate) * MAX_JUMP && r.rate >= Number(last.rate) / MAX_JUMP);
}

/** What of `fetched` to store, by what the ledger holds now. A rate typed by hand is
 *  never replaced; nor is one without a source, which is from before sources were
 *  recorded. A typed rate on another day holds nothing back, but is what a fetched one is
 *  compared with (`isPlausible`): one held back leaves the last rate in use, and a person
 *  can type another.
 *
 *  `heldBefore` is what earlier fetches held back (backend/rates/held.ts). A rate held back
 *  for several days in a row is believed after all, so one wrong rate delays the right
 *  ones by days. `today` is the day it is for the refresh. */
export async function planFetchedRates(exec: Exec, fetched: readonly FetchedRate[], heldBefore: HeldRates, today: string): Promise<RatePlan> {
  const on = new Set(await currenciesToFetch(exec));
  let heldRates = pruneHeld(heldBefore, today);
  const plan = { write: [] as FetchedRate[], same: 0, kept: 0, held: [] as string[] };
  for (const r of fetched) {
    if (!on.has(r.currency)) continue; // switched off while the services were asked
    const [there] = await exec('SELECT rate, source FROM exchange_rates WHERE date = ? AND currency = ?', [r.date, r.currency]);
    if (there && (there.source == null || there.source === MANUAL_SOURCE)) plan.kept++;
    else if (there && Number(there.rate) === r.rate && there.source === r.source) plan.same++;
    else if (await isPlausible(exec, r, r.date)) plan.write.push(r);
    else {
      heldRates = noteHeld(heldRates, r.currency, { date: r.date, rate: r.rate });
      if (!agreeing(heldRates[r.currency])) {
        plan.held.push(r.currency);
        continue;
      }
      plan.write.push(r);
    }
    delete heldRates[r.currency]; // nothing is held back any more
  }
  return { ...plan, heldRates };
}

/** The currencies to name as held back: still on, and the newest rate held is still too
 *  far from the one in use. Typing the right one, or deleting the wrong one, settles it
 *  before the next fetch does. */
export async function stillHeld(exec: Exec, held: HeldRates, today: string): Promise<string[]> {
  const on = new Set(await currenciesToFetch(exec));
  const [{ tomorrow }] = await exec("SELECT date(?, '+1 day') AS tomorrow", [today]);
  const out: string[] = [];
  for (const [currency, days] of Object.entries(pruneHeld(held, today))) {
    if (on.has(currency) && !(await isPlausible(exec, { currency, rate: days.at(-1)!.rate }, String(tomorrow)))) out.push(currency);
  }
  return out.sort();
}

export async function storeFetchedRates(exec: Exec, rates: readonly FetchedRate[]): Promise<void> {
  for (const r of rates) await setExchangeRate(exec, r);
}
