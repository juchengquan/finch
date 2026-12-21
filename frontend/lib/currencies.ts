// Currency helpers shared by the server (app_state projection) and the client
// (store, pickers). USD is the hub: every rate is quoted against it and it is
// never itself "tracked".

import { CURRENCIES } from './data';

/** Every currency the web knows about, hub included. */
export const ALL_CURRENCY_CODES = Object.keys(CURRENCIES).sort();

/** The currencies a tracked set can hold: everything but the hub. */
export const TRACKABLE_CURRENCY_CODES = ALL_CURRENCY_CODES.filter((c) => c !== 'USD');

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

/** What the pickers and FX manager should offer.
 *
 *  `null` means the user never chose: the native app treats that as the seeded
 *  default, which on the web is every currency we know. An explicit empty list
 *  stays empty (the user turned everything off). */
export function effectiveTrackedCurrencies(stored: readonly string[] | null): string[] {
  return stored === null ? TRACKABLE_CURRENCY_CODES : [...stored];
}
