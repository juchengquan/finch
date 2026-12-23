// A rate typed by hand. finch stores a rate as US dollars per unit, which nobody knows by
// heart, so the form asks in words, "1 KRW = ___ EUR" against the ledger's base, or the
// other way round, "1 EUR = ___ KRW", as banks and receipts write it. Pure; the same
// arithmetic as the native app's `FxManualQuote` (FxManualRate.swift).

import type { ExchangeRate } from '@/lib/db/domain/_app/system.types';
import { HUB_CURRENCY, storedRateToHubAt } from '@/lib/fx';

/** The source of a rate someone typed. What fetches rates on iOS never overwrites one. */
export const MANUAL_SOURCE = 'manual';

export interface RateQuote {
  /** The currency the rate is for. */
  currency: string;
  /** What one of it is worth in: the ledger's base, or the hub where the base can't be. */
  against: string;
  /** US dollars per unit of `against`. */
  usdPerAgainst: number;
}

/** Quote against `base`, unless it is the currency itself or has no rate to go through:
 *  then against the US dollar. The base's rate is the one of `date`, looked up as the
 *  write path does, so the typed figure converts back to itself on that day. The static
 *  rates don't count: they would go into the stored figure for good. */
export function rateQuote(currency: string, base: string, date: string, rates: readonly ExchangeRate[]): RateQuote {
  const usd = base === currency ? null : storedRateToHubAt(rates, base, date);
  return usd !== null && usd > 0
    ? { currency, against: base, usdPerAgainst: usd }
    : { currency, against: HUB_CURRENCY, usdPerAgainst: 1 };
}

/** The two ends of the sentence: "1 KRW = ___ EUR", or inverted, "1 EUR = ___ KRW". */
export const quoteTerms = (quote: RateQuote, inverted: boolean): { one: string; other: string } =>
  inverted ? { one: quote.against, other: quote.currency } : { one: quote.currency, other: quote.against };

/** The figure to store for what was typed; null unless it is one above zero. */
export function usdPerUnit(quote: RateQuote, typed: number, inverted: boolean): number | null {
  const usd = inverted ? quote.usdPerAgainst / typed : typed * quote.usdPerAgainst;
  return typed > 0 && Number.isFinite(usd) && usd > 0 ? usd : null;
}

/** A rate as text for a field: six significant digits, no grouping, no exponent. */
export const rateFieldText = (value: number): string =>
  value.toLocaleString('en-US', { maximumSignificantDigits: 6, useGrouping: false });
