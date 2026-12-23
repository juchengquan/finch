import { FINEST_MINOR_UNITS, minorUnits } from '@/shared/currency';

// Money rounding to cents, half AWAY from zero: -10.125 → -10.13, 10.125 → 10.13.
//
// The same rule as FinchCore's `r2` (Swift `.rounded()` is
// .toNearestOrAwayFromZero) and as SQLite's ROUND, which the engine also uses.
// `Math.round` alone rounds half toward +∞, so a negative half-cent landed one
// cent away from the native app's figure (-10.12 here, -10.13 there).
export function r2(n: number): number {
  const v = Math.round(Math.abs(n) * 100) / 100;
  return n < 0 && v !== 0 ? -v : v;
}

/** Round an amount to its currency's own precision — ISO 4217 minor units
 *  (0 for JPY, 2 for USD, 3 for BHD) — half away from zero (#926). The rule
 *  for every amount the engine STORES, in the currency the amount is in: an
 *  account leg's amount in the account's currency, a base amount in the
 *  ledger's base currency.
 *
 *  For a two-decimal code this is `r2` to the bit: `roundTo` at 2 is `r2`'s
 *  expression, and `10 ** 2` is exactly 100. Mirror of FinchCore's
 *  `Currencies.roundToMinorUnits(_:for:)`. */
export function roundToMinorUnits(n: number, currency: string): number {
  return roundTo(n, minorUnits(currency));
}

/** Whether two figures in `currency` are the same amount once stored (#928):
 *  each rounded to the currency's minor units, then compared exactly. Rounding
 *  a figure always gives the same double for the same multiple of the minor
 *  unit, so no tolerance is needed. The rule for a same-currency transfer's two
 *  sides: 10.00 and 10.004 are the same dollar amount, 10.004 and 10.006 are
 *  not (10.00 and 10.01). Mirror of FinchCore's
 *  `Currencies.sameStoredAmount(_:_:for:)`. */
export function sameStoredAmount(a: number, b: number, currency: string): boolean {
  return roundToMinorUnits(a, currency) === roundToMinorUnits(b, currency);
}

/** A sum of stored amounts, rounded only to strip float dust (#926): to
 *  `FINEST_MINOR_UNITS` (3) decimals. Each stored amount has at most that many —
 *  its currency's own (newer rows) or two (older rows, stored to the cent
 *  whatever the currency) — so the sum is exact in any currency, and a yen sum
 *  keeps an older row's cents. Needs no currency, so a selector can use it.
 *
 *  For a sum of two-decimal amounts it is `r2`'s result to the bit: both land on
 *  the double nearest the same multiple of 0.01. Not for an average, a product
 *  or a typed figure, which can carry more decimals than any stored amount.
 *  Mirror of FinchCore's `Currencies.roundSum(_:)`. */
export function roundSum(n: number): number {
  return roundTo(n, FINEST_MINOR_UNITS);
}

/** Round to `digits` decimals, half away from zero — `r2`'s rule at any
 *  precision. For figures printed in a message, so both engines print the same
 *  digits (`toFixed` alone and Swift's `%.Nf` disagree on halves). Mirror of
 *  FinchCore's `Entries.roundTo`. */
export function roundTo(n: number, digits: number): number {
  const scale = 10 ** digits;
  const v = Math.round(Math.abs(n) * scale) / scale;
  return n < 0 && v !== 0 ? -v : v;
}
