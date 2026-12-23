import { createHash } from 'node:crypto';
import { test, expect } from 'bun:test';
import { MINOR_UNIT_EXCEPTIONS } from '@/shared/currency';
import { FALLBACK_USD_PER_UNIT } from '@/shared/fx';
import {
  ALL_CURRENCY_CODES,
  currenciesInUse,
  effectiveTrackedCurrencies,
  normalizeTrackedCurrencies,
  trackedAfterActivating,
} from '@/shared/currencies';

test('normalizeTrackedCurrencies: trims, uppercases, drops USD and empties, de-dupes, sorts', () => {
  expect(normalizeTrackedCurrencies([' eur ', 'JPY', 'eur', 'USD', '', ' gbp'])).toEqual(['EUR', 'GBP', 'JPY']);
});

test('currenciesInUse: those of accounts, ledgers and rates, without the hub', () => {
  expect(currenciesInUse(
    [{ currency: 'KRW' }, { currency: 'USD' }],
    [{ base: 'EUR' }, { base: 'USD' }],
    [{ currency: 'EUR' }, { currency: 'JPY' }],
  )).toEqual(['EUR', 'JPY', 'KRW']);
});

test('effectiveTrackedCurrencies: unset means those in use, empty stays empty', () => {
  expect(effectiveTrackedCurrencies(null, ['EUR', 'KRW'])).toEqual(['EUR', 'KRW']);
  expect(effectiveTrackedCurrencies([], ['EUR'])).toEqual([]);
  expect(effectiveTrackedCurrencies(['JPY'], ['EUR'])).toEqual(['JPY']);
});

test('trackedAfterActivating: the whole list with the new one, or nothing to write', () => {
  // The first change keeps what was on automatically, so iOS goes on counting it in use.
  expect(trackedAfterActivating('CHF', ['EUR', 'KRW'])).toEqual(['CHF', 'EUR', 'KRW']);
  expect(trackedAfterActivating('EUR', ['EUR'])).toBeNull();
  expect(trackedAfterActivating('USD', ['EUR'])).toBeNull();
});

test('every currency offered: the very list of FinchCore’s Currencies.iso', () => {
  // The hash is that of the Swift list, joined by spaces. Change both apps together.
  expect(createHash('sha256').update(ALL_CURRENCY_CODES.join(' ')).digest('hex'))
    .toBe('b58ef3c755ff8d0d421d7f48411449d3650ed66bdf452849e399a48f483c01fb');
  expect([...new Set(ALL_CURRENCY_CODES)].sort()).toEqual([...ALL_CURRENCY_CODES]);
  // Whatever finch knows about a currency is about one it offers.
  for (const code of [...Object.keys(MINOR_UNIT_EXCEPTIONS), ...Object.keys(FALLBACK_USD_PER_UNIT)]) expect(ALL_CURRENCY_CODES).toContain(code);
});
