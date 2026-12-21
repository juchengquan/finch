import { test, expect } from 'bun:test';
import {
  TRACKABLE_CURRENCY_CODES,
  effectiveTrackedCurrencies,
  normalizeTrackedCurrencies,
} from './currencies';

test('normalizeTrackedCurrencies: trims, uppercases, drops USD and empties, de-dupes, sorts', () => {
  expect(normalizeTrackedCurrencies([' eur ', 'JPY', 'eur', 'USD', '', ' gbp'])).toEqual(['EUR', 'GBP', 'JPY']);
});

test('effectiveTrackedCurrencies: unset means every currency, empty stays empty', () => {
  expect(effectiveTrackedCurrencies(null)).toEqual(TRACKABLE_CURRENCY_CODES);
  expect(effectiveTrackedCurrencies([])).toEqual([]);
  expect(effectiveTrackedCurrencies(['EUR'])).toEqual(['EUR']);
  expect(TRACKABLE_CURRENCY_CODES).not.toContain('USD');
});
