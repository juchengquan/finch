'use client';

import { useMemo } from 'react';
import { useLedger } from '@/components/ledger-provider';
import { useCurrency } from '@/components/use-currency';
import { useFinanceStore } from '@/lib/store';
import { plainAmount, plainAmountShort } from '@/lib/amount';
import { fmtNative, fmtNativeShort } from '@/lib/data';
import { latestRateMap, convertViaRates } from '@/shared/fx';
import { usePrivacy, MONEY_MASK } from '@/lib/use-privacy';

// Amounts are stored in the active ledger's base currency. `useMoney` converts
// them into the user's chosen display currency and formats them. Conversion
// goes through the projected exchange_rates table (latest rate per currency,
// USD-pivoted), then the static rates of shared/fx.ts. A currency with neither is never
// converted 1:1: its amounts are shown in their own currency and left out of sums.
//
// Privacy mode masks every formatter here (fmt/short/fmtFrom/shortFrom and the
// own-currency native/nativeShort). Components must format personal amounts
// through this hook — calling lib/data's fmtNative directly bypasses the mask.
export function useMoney() {
  const { active } = useLedger();
  const { currency: chosen } = useCurrency();
  const { privacy } = usePrivacy();
  const rates = useFinanceStore((s) => s.exchangeRates);
  const base = active.base;

  const rateMap = useMemo(() => latestRateMap(rates), [rates]);
  // Between any two currencies; null without a rate.
  const convertCur = (amount: number, from: string, to: string) => convertViaRates(amount, from, to, rateMap);
  const hasRate = (from: string, to: string = base) => convertCur(1, from, to) !== null;
  // Without a rate to the chosen currency everything stays in the base, symbol included.
  const display: string = hasRate(base, chosen) ? chosen : base;
  const convert = (amount: number) => convertCur(amount, base, display) ?? amount;
  /** The amount in the display currency, or in its own when that has no rate. */
  const shown = (amount: number, from: string): [number, string] => {
    const converted = convertCur(amount, from, display);
    return converted === null ? [amount, from] : [converted, display];
  };

  return {
    display,
    base,
    privacy,
    // Ledger-base → display (use for store/MOCK amounts already in the ledger base).
    fmt: (amount: number, opts?: { signed?: boolean }) =>
      privacy ? MONEY_MASK : fmtNative(convert(amount), display, opts),
    short: (amount: number) => (privacy ? MONEY_MASK : fmtNativeShort(convert(amount), display)),
    // The same two without a sign or a symbol, for a calendar's small cells.
    plain: (amount: number) => (privacy ? MONEY_MASK : plainAmount(convert(amount), display)),
    plainShort: (amount: number) => (privacy ? MONEY_MASK : plainAmountShort(convert(amount))),
    // The same in the amount's own currency, for the calendar of one account.
    plainNative: (amount: number, currency: string) => (privacy ? MONEY_MASK : plainAmount(amount, currency)),
    plainNativeShort: (amount: number) => (privacy ? MONEY_MASK : plainAmountShort(amount)),
    // Re-express an account-currency amount into the ledger base (for cross-account
    // sums like net worth) or into the display currency (for an "≈" secondary line).
    // Numeric — feeds further math, so privacy doesn't touch it. 0 without a rate: the
    // amount is left out of the sum, and NoRateNote says so.
    toBase: (amount: number, from: string) => convertCur(amount, from, base) ?? 0,
    hasRate,
    // Ledger-base → display, as a number: for a chart, whose axis steps must be round
    // in the currency they are printed in.
    toDisplay: convert,
    // Between any two currencies, for figures of a ledger that isn't the active one.
    // null without a rate.
    convert: convertCur,
    fmtFrom: (amount: number, from: string, opts?: { signed?: boolean }) =>
      privacy ? MONEY_MASK : fmtNative(...shown(amount, from), opts),
    shortFrom: (amount: number, from: string) =>
      privacy ? MONEY_MASK : fmtNativeShort(...shown(amount, from)),
    // An amount already denominated in its own currency — no conversion, just
    // format-or-mask. The privacy-aware replacement for calling fmtNative
    // directly in a component.
    native: (amount: number, currency: string, opts?: { signed?: boolean }) =>
      privacy ? MONEY_MASK : fmtNative(amount, currency, opts),
    nativeShort: (amount: number, currency: string) =>
      privacy ? MONEY_MASK : fmtNativeShort(amount, currency),
  };
}
