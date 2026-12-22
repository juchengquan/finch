// One currency's exchange rates, as Currencies & rates shows them. A rate is stored as
// US dollars per unit (lib/fx.ts); people read whichever direction is above one.

import type { ExchangeRate } from '@/lib/db/domain/_app/system.types';
import { HUB_CURRENCY } from '@/lib/fx';

/** A currency's rates, newest first. Without the 'derived' copies: nothing converts
 *  with them (see latestRateMap). */
export function rateHistory(rates: readonly ExchangeRate[], currency: string): ExchangeRate[] {
  return rates
    .filter((r) => r.currency === currency && r.source !== 'derived')
    .sort((a, b) => b.date.localeCompare(a.date));
}

/** Whether a currency reads "1 USD = 161.71 JPY" rather than "1 JPY = 0.0062 USD".
 *  Ask it of the latest rate and use the answer for the whole history. */
export const readsInverted = (usdPerUnit: number | undefined): boolean =>
  usdPerUnit != null && usdPerUnit > 0 && usdPerUnit < 1;

/** The figure of `rateText`: up to six significant digits. */
export const rateFigure = (usdPerUnit: number, inverted: boolean): number =>
  inverted && usdPerUnit > 0 ? 1 / usdPerUnit : usdPerUnit;

/** "1 EUR = 1.07065 USD", or the other way round when `inverted`. */
export function rateText(usdPerUnit: number, currency: string, locale: string, inverted = readsInverted(usdPerUnit)): string {
  const [one, other] = inverted ? [HUB_CURRENCY, currency] : [currency, HUB_CURRENCY];
  const figure = rateFigure(usdPerUnit, inverted).toLocaleString(locale, { maximumSignificantDigits: 6 });
  return `1 ${one} = ${figure} ${other}`;
}

export interface CurrencyListing {
  code: string;
  /** Offered in pickers. The hub always is. */
  tracked: boolean;
  /** The rate conversions use now. */
  latest: ExchangeRate | null;
}

/** Every currency there is anything to say about: the hub first, then by code. That
 *  is the ones finch knows, plus any the ledger file tracks or has rates for (iOS
 *  offers more). Turning one off never moves its row. */
export function currencyListings(known: readonly string[], tracked: readonly string[], rates: readonly ExchangeRate[]): CurrencyListing[] {
  const codes = new Set([...known, ...tracked, ...rates.map((r) => r.currency)]);
  codes.delete(HUB_CURRENCY);
  return [HUB_CURRENCY, ...[...codes].sort()].map((code) => ({
    code,
    tracked: code === HUB_CURRENCY || tracked.includes(code),
    latest: rateHistory(rates, code)[0] ?? null,
  }));
}

/** A currency's name in the reader's language: "Japanese Yen". */
export function currencyName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'currency' }).of(code) ?? code;
  } catch {
    return code; // not a currency code
  }
}
