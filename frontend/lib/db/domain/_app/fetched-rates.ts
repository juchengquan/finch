// Automatic exchange rates in the ledger: which currencies to fetch, and storing what
// was fetched (lib/rates/). Not actions of /api/mutate: only the server stores a fetched
// rate, so a client can't pass a typed one off as fetched. They write past the
// dispatcher, so like iOS's they are ambient: not counted for the overwrite warning
// (design §7.2).

import type { Exec } from '../../core/repo';
import type { FetchedRate } from '@/lib/rates/fetch-rates';
import { effectiveTrackedCurrencies, normalizeTrackedCurrencies } from '@/lib/currencies';
import { MANUAL_SOURCE } from '@/lib/rate-entry';
import { readTrackedCurrencies } from '../../state';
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
}

/** What of `fetched` to store, by what the ledger holds now. A rate typed by hand is
 *  never replaced; nor is one without a source, which is from before sources were
 *  recorded. A typed rate on another day holds nothing back. */
export async function planFetchedRates(exec: Exec, fetched: readonly FetchedRate[]): Promise<RatePlan> {
  const on = new Set(await currenciesToFetch(exec));
  const plan: RatePlan = { write: [], same: 0, kept: 0 };
  for (const r of fetched) {
    if (!on.has(r.currency)) continue; // switched off while the services were asked
    const [there] = await exec('SELECT rate, source FROM exchange_rates WHERE date = ? AND currency = ?', [r.date, r.currency]);
    if (there && (there.source == null || there.source === MANUAL_SOURCE)) plan.kept++;
    else if (there && Number(there.rate) === r.rate && there.source === r.source) plan.same++;
    else plan.write.push(r);
  }
  return plan;
}

export async function storeFetchedRates(exec: Exec, rates: readonly FetchedRate[]): Promise<void> {
  for (const r of rates) await setExchangeRate(exec, r);
}
