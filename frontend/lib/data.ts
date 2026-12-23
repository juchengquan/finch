import accountsData from '@/shared/data/accounts.json';
import accountGroupsData from '@/shared/data/account-groups.json';
import categoriesData from '@/shared/data/categories.json';
import ledgersData from '@/shared/data/ledgers.json';
import transferGroupsData from '@/shared/data/transfer-groups.json';
import counterpartiesData from '@/shared/data/counterparties.json';
import exchangeRatesData from '@/shared/data/exchange-rates.json';
import currenciesData from '@/shared/data/currencies.json';
import { minorUnits } from '@/shared/currency';

// Static reference data used as a pre-hydration fallback by a handful of
// screens. Everything else (monthly spending, cashflow, insights, MoM deltas)
// is derived from live transactions in shared/select.ts.
export const MOCK = {
  accounts: accountsData,
  accountGroups: accountGroupsData,
  categories: categoriesData,
};

export const LEDGER = {
  ledgers: ledgersData,
  transferGroups: transferGroupsData,
  counterparties: counterpartiesData,
  exchangeRates: exchangeRatesData,
};

// How the currencies with a symbol of their own are written; the symbols are FinchCore's
// (`Money.symbols`), but for the yuan, which iOS writes like the yen. Which currencies
// can be picked is ALL_CURRENCY_CODES (shared/currencies.ts), and how many decimals one has
// is `minorUnits` (shared/currency.ts). Read it through the two functions below: most
// currencies are not in here.
const CURRENCY_STYLES: Record<string, { sym: string; locale: string } | undefined> = currenciesData;

// Id → name lookups live in components/use-lookups.ts (they read the store;
// these seed lists are only their pre-hydration fallback).

/** How a currency's amounts are written. One we have no symbol for goes by its code
 *  (`KWD 12.500`), never by another currency's symbol. */
export function currencyStyle(currency: string): { sym: string; locale: string } {
  return CURRENCY_STYLES[currency] ?? { sym: `${currency}\u00a0`, locale: 'en-US' };
}

/** "€", or null for a currency that goes by its code. */
export const currencySymbol = (currency: string): string | null => CURRENCY_STYLES[currency]?.sym ?? null;

// Formats an amount that is already denominated in `currency` (no FX
// conversion). Use for ledger data where amounts are stored natively.
export function fmtNative(amount: number, currency: string, opts: { signed?: boolean } = {}) {
  const c = currencyStyle(currency);
  const decimals = minorUnits(currency);
  const abs = Math.abs(amount).toLocaleString(c.locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  const sign = amount < 0 ? '−' : opts.signed ? '+' : '';
  return sign + c.sym + abs;
}

export function fmtNativeShort(amount: number, currency: string) {
  const c = currencyStyle(currency);
  const v = Math.abs(amount);
  const sign = amount < 0 ? '−' : '';
  if (v >= 1000) return sign + c.sym + (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  return sign + c.sym + Math.round(v);
}
