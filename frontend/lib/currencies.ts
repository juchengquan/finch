// Currency helpers shared by the server (app_state projection) and the client
// (store, pickers). USD is the hub: every rate is quoted against it and it is
// never itself "tracked".

import type { ExchangeRate } from '@/lib/db/domain/_app/system.types';

/** Every currency finch offers, hub included: the active ISO 4217 codes, sorted. The
 *  same list as FinchCore's `Currencies.iso`; change both together. A ledger file can
 *  hold a code that isn't here, and it still shows and converts. */
export const ALL_CURRENCY_CODES: readonly string[] = [
  'AED', 'AFN', 'ALL', 'AMD', 'ANG', 'AOA', 'ARS', 'AUD', 'AWG', 'AZN', 'BAM', 'BBD',
  'BDT', 'BGN', 'BHD', 'BIF', 'BMD', 'BND', 'BOB', 'BRL', 'BSD', 'BTN', 'BWP', 'BYN',
  'BZD', 'CAD', 'CDF', 'CHF', 'CLP', 'CNY', 'COP', 'CRC', 'CUP', 'CVE', 'CZK', 'DJF',
  'DKK', 'DOP', 'DZD', 'EGP', 'ERN', 'ETB', 'EUR', 'FJD', 'FKP', 'GBP', 'GEL', 'GHS',
  'GIP', 'GMD', 'GNF', 'GTQ', 'GYD', 'HKD', 'HNL', 'HTG', 'HUF', 'IDR', 'ILS', 'INR',
  'IQD', 'IRR', 'ISK', 'JMD', 'JOD', 'JPY', 'KES', 'KGS', 'KHR', 'KMF', 'KPW', 'KRW',
  'KWD', 'KYD', 'KZT', 'LAK', 'LBP', 'LKR', 'LRD', 'LSL', 'LYD', 'MAD', 'MDL', 'MGA',
  'MKD', 'MMK', 'MNT', 'MOP', 'MRU', 'MUR', 'MVR', 'MWK', 'MXN', 'MYR', 'MZN', 'NAD',
  'NGN', 'NIO', 'NOK', 'NPR', 'NZD', 'OMR', 'PAB', 'PEN', 'PGK', 'PHP', 'PKR', 'PLN',
  'PYG', 'QAR', 'RON', 'RSD', 'RUB', 'RWF', 'SAR', 'SBD', 'SCR', 'SDG', 'SEK', 'SGD',
  'SHP', 'SLE', 'SOS', 'SRD', 'SSP', 'STN', 'SYP', 'SZL', 'THB', 'TJS', 'TMT', 'TND',
  'TOP', 'TRY', 'TTD', 'TWD', 'TZS', 'UAH', 'UGX', 'USD', 'UYU', 'UZS', 'VED', 'VES',
  'VND', 'VUV', 'WST', 'XAF', 'XCD', 'XOF', 'XPF', 'YER', 'ZAR', 'ZMW', 'ZWL',
];

/** The same normalisation the native `setTrackedCurrencies` applies: trim,
 *  uppercase, drop empties and USD, de-duplicate, sort. */
export function normalizeTrackedCurrencies(codes: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of codes) {
    const code = raw.trim().toUpperCase();
    if (code && code !== 'USD') out.add(code);
  }
  return [...out].sort();
}

/** The currencies the ledger file uses: of its accounts, its ledgers and its rates.
 *  FinchCore's `RateAutoUpdater.currenciesInUse`, but over the accounts of every
 *  ledger and not only the active one's, so the answer doesn't change with it. */
export function currenciesInUse(
  accounts: readonly { currency: string }[],
  ledgers: readonly { base: string }[],
  rates: readonly Pick<ExchangeRate, 'currency'>[],
): string[] {
  return normalizeTrackedCurrencies([
    ...accounts.map((a) => a.currency),
    ...ledgers.map((l) => l.base),
    ...rates.map((r) => r.currency),
  ]);
}

/** The currencies that are switched on. `null` means nobody ever chose, and then they
 *  are the ones in use, as on iOS (`fxEffectiveTracked`). An empty list stays empty:
 *  everything was switched off.
 *
 *  Change the list from this answer, never from the stored one: the first change
 *  writes the automatic list down, and what is missing from it is off on both apps. */
export function effectiveTrackedCurrencies(stored: readonly string[] | null, inUse: readonly string[]): string[] {
  return [...(stored ?? inUse)];
}

/** The switched-on list once `code` is part of it, or null when there is nothing to
 *  write: it is on already, or it is the hub, which always is (iOS's
 *  `fxTrackedAfterActivating`). */
export function trackedAfterActivating(code: string, tracked: readonly string[]): string[] | null {
  const next = normalizeTrackedCurrencies([...tracked, code]);
  return next.length > normalizeTrackedCurrencies(tracked).length ? next : null;
}
