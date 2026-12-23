import { test, expect } from 'bun:test';
import {
  currenciesInUse,
  effectiveTrackedCurrencies,
  normalizeTrackedCurrencies,
  trackedAfterActivating,
} from './currencies';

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
