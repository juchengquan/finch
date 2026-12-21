// Currency conversion via the USD-pivoted exchange_rates table (mirrors the
// server-side queries/rates.ts logic for client-side display). Pure functions
// — `useMoney` calls these against the projected store rates.

import type { ExchangeRate } from '@/lib/db/domain/_app/system.types';

/** The universal pivot currency. exchange_rates.rate is always vs this. */
export const HUB_CURRENCY = 'USD';

// Static last-resort map (USD per 1 unit of currency). Shared with the write
// path (queries/rates.ts): used only when the rates table has no rows at all
// for a currency. Any other currency has no fallback.
export const FALLBACK_USD_PER_UNIT: Record<string, number> = {
  USD: 1,
  EUR: 1.087,
  GBP: 1.266,
  JPY: 0.0064,
  SGD: 0.741,
  CNY: 0.138,
};

/**
 * Latest USD-per-1-unit rate per currency. USD always = 1 (the hub).
 *
 * 'derived' rows are skipped, as the write path's lookup skips them
 * (queries/rates.ts): they are copies older versions saved of the rate each
 * conversion used, so the newest one can be a copy of a rate since corrected.
 * A currency with only derived rows is absent, like one with no rows.
 */
export function latestRateMap(rates: ExchangeRate[]): Map<string, number> {
  const latest = new Map<string, { date: string; rate: number }>();
  for (const r of rates) {
    if (r.source === 'derived') continue;
    const prev = latest.get(r.currency);
    if (!prev || r.date > prev.date) latest.set(r.currency, { date: r.date, rate: r.rate });
  }
  const m = new Map<string, number>();
  for (const [cur, v] of latest) m.set(cur, v.rate);
  m.set(HUB_CURRENCY, 1);
  return m;
}

/**
 * Convert `amount` from `from`-currency into `to`-currency via the USD pivot.
 * Returns `null` when either currency has no rate (callers fall back to the
 * static table so a value is always produced).
 */
export function convertViaRates(
  amount: number,
  from: string,
  to: string,
  rateMap: Map<string, number>,
): number | null {
  if (from === to) return amount;
  const rf = rateMap.get(from);
  const rt = rateMap.get(to);
  if (rf == null || rt == null || rt === 0) return null;
  return (amount * rf) / rt;
}

/**
 * USD-per-1-unit of `currency` at `date`, matching the write path's
 * `rateToHub`: nearest stored rate on or before `date`, else nearest stored
 * rate on or after it, else the static fallback, else null. 'derived' rows are
 * never rates. Reads only.
 */
export function rateToHubAt(rates: ExchangeRate[], currency: string, date: string): number | null {
  if (currency === HUB_CURRENCY) return 1;
  let before: { date: string; rate: number } | null = null;
  let after: { date: string; rate: number } | null = null;
  for (const r of rates) {
    if (r.currency !== currency || r.source === 'derived') continue;
    if (r.date <= date) {
      if (!before || r.date > before.date) before = { date: r.date, rate: r.rate };
    } else if (!after || r.date < after.date) {
      after = { date: r.date, rate: r.rate };
    }
  }
  if (before) return before.rate;
  if (after) return after.rate;
  return FALLBACK_USD_PER_UNIT[currency] ?? null;
}

/** Latest stored USD-per-1-unit for `currency`, then the static fallback. */
export function latestRateToHub(rates: ExchangeRate[], currency: string): number | null {
  if (currency === HUB_CURRENCY) return 1;
  let latest: { date: string; rate: number } | null = null;
  for (const r of rates) {
    if (r.currency !== currency || r.source === 'derived') continue;
    if (!latest || r.date > latest.date) latest = { date: r.date, rate: r.rate };
  }
  return latest?.rate ?? FALLBACK_USD_PER_UNIT[currency] ?? null;
}

function convertWith(
  amount: number,
  from: string,
  to: string,
  rf: number | null,
  rt: number | null,
): number | null {
  if (from === to) return amount;
  if (rf == null || rt == null || rt === 0) return null;
  return (amount * rf) / rt;
}

/** Convert at `date`, resolving each currency's rate as the posting write path
 *  does; null when either side has neither a stored nor a static rate. */
export function convertAtDate(
  amount: number,
  from: string,
  to: string,
  rates: ExchangeRate[],
  date: string,
): number | null {
  if (from === to) return amount;
  return convertWith(amount, from, to, rateToHubAt(rates, from, date), rateToHubAt(rates, to, date));
}

/** Convert using each currency's latest stored rate (then static fallback). */
export function convertLatest(
  amount: number,
  from: string,
  to: string,
  rates: ExchangeRate[],
): number | null {
  if (from === to) return amount;
  return convertWith(amount, from, to, latestRateToHub(rates, from), latestRateToHub(rates, to));
}
