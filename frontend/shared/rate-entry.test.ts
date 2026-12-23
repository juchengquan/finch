// The cases of the native app's FxManualRateTests, and that a typed rate converts back to
// itself through the write path's lookup.

import { expect, test } from 'bun:test';
import type { ExchangeRate } from '@/shared/types/exchangeRates';
import { convertAtDate } from '@/shared/fx';
import { quoteTerms, rateFieldText, rateQuote, usdPerUnit } from '@/shared/rate-entry';

const rates: ExchangeRate[] = [
  { date: '2026-05-01', currency: 'EUR', rate: 1.1, source: 'ECB' },
  { date: '2026-06-01', currency: 'EUR', rate: 1.2, source: 'ECB' },
];
const DAY = '2026-05-09';

test('against the dollar what is typed is stored, and the other way round its reciprocal', () => {
  const q = rateQuote('KRW', 'USD', DAY, rates);
  expect(q).toEqual({ currency: 'KRW', against: 'USD', usdPerAgainst: 1 });
  expect(quoteTerms(q, false)).toEqual({ one: 'KRW', other: 'USD' });
  expect(quoteTerms(q, true)).toEqual({ one: 'USD', other: 'KRW' });
  expect(usdPerUnit(q, 0.00073, false)).toBe(0.00073);
  expect(usdPerUnit(q, 1370, true)).toBe(1 / 1370);
});

test('against another base it goes through that one’s rate of the day', () => {
  const at = (date: string, more: ExchangeRate[] = []) => rateQuote('KRW', 'EUR', date, [...rates, ...more]);
  expect(at(DAY)).toEqual({ currency: 'KRW', against: 'EUR', usdPerAgainst: 1.1 });
  expect(at('2026-06-15').usdPerAgainst).toBe(1.2);
  // Before the first one: the nearest after it.
  expect(at('2026-01-01').usdPerAgainst).toBe(1.1);
  expect(at(DAY, [{ date: '2026-05-08', currency: 'EUR', rate: 9, source: 'derived' }]).usdPerAgainst).toBe(1.1);
});

test('a base without a stored rate, or the currency itself, is asked against the dollar', () => {
  // finch has a built-in rate for the euro, which must not end up in a stored figure.
  expect(rateQuote('KRW', 'EUR', DAY, [])).toEqual({ currency: 'KRW', against: 'USD', usdPerAgainst: 1 });
  expect(rateQuote('EUR', 'EUR', DAY, rates).against).toBe('USD');
  expect(rateQuote('KRW', 'EUR', DAY, [{ date: DAY, currency: 'EUR', rate: 0, source: 'manual' }]).against).toBe('USD');
});

test('stored, it converts one unit back to what was typed, whichever way round', () => {
  const q = rateQuote('KRW', 'EUR', DAY, rates);
  for (const [typed, inverted] of [[0.0007, false], [1430, true]] as const) {
    const rate = usdPerUnit(q, typed, inverted)!;
    const stored = [...rates, { date: DAY, currency: 'KRW', rate, source: 'manual' }];
    const [from, to] = inverted ? ['EUR', 'KRW'] : ['KRW', 'EUR'];
    expect(convertAtDate(1, from, to, stored, DAY)!).toBeCloseTo(typed, 9);
  }
});

test('only a figure above zero is a rate', () => {
  const q = rateQuote('KRW', 'USD', DAY, rates);
  for (const typed of [0, -1, NaN, Infinity, -0]) {
    for (const inverted of [false, true]) expect([typed, inverted, usdPerUnit(q, typed, inverted)]).toEqual([typed, inverted, null]);
  }
});

test('a rate as text: six digits, no exponent, no grouping', () => {
  expect([0.00073, 1369.863013, 0.0000393, 1.1, 1234567.8, 0.00000012].map(rateFieldText))
    .toEqual(['0.00073', '1369.86', '0.0000393', '1.1', '1234570', '0.00000012']);
});
