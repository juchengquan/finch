// Currency conversion via the USD-pivoted exchange_rates table (mirrors the
// server-side queries/rates.ts logic for client-side display). Pure functions
// — `useMoney` calls these against the projected store rates.

import type { ExchangeRate } from '@/lib/db/domain/_app/system.types';

/** The universal pivot currency. exchange_rates.rate is always vs this. */
export const HUB_CURRENCY = 'USD';

// Static last-resort map (USD per 1 unit of currency), the only one. Shared by
// the display and the write path (queries/rates.ts): used only when the rates table has no rows at all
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
 * Convert `amount` from `from`-currency into `to`-currency via the USD pivot. A
 * currency with no stored rate uses the static one, as the write path does; null
 * when it has neither. Never 1:1: 1,000 KWD is not 1,000 USD.
 */
export function convertViaRates(
  amount: number,
  from: string,
  to: string,
  rateMap: Map<string, number>,
): number | null {
  if (from === to) return amount;
  const rf = rateMap.get(from) ?? FALLBACK_USD_PER_UNIT[from];
  const rt = rateMap.get(to) ?? FALLBACK_USD_PER_UNIT[to];
  if (rf == null || rt == null || rt === 0) return null;
  return (amount * rf) / rt;
}

/** USD-per-1-unit of `currency` at `date` from the stored rates alone: the nearest on
 *  or before `date`, else the nearest after it, else null. 'derived' rows are never
 *  rates. Reads only. */
export function storedRateToHubAt(rates: readonly ExchangeRate[], currency: string, date: string): number | null {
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
  return (before ?? after)?.rate ?? null;
}

/** The same, matching the write path's `rateToHub`: with no stored rate at all it is
 *  the static fallback, else null. */
export function rateToHubAt(rates: readonly ExchangeRate[], currency: string, date: string): number | null {
  return storedRateToHubAt(rates, currency, date) ?? FALLBACK_USD_PER_UNIT[currency] ?? null;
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
  const rf = rateToHubAt(rates, from, date);
  const rt = rateToHubAt(rates, to, date);
  if (rf == null || rt == null || rt === 0) return null;
  return (amount * rf) / rt;
}
