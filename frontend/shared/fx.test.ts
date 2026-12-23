import { test, expect } from 'bun:test';
import { latestRateMap, convertViaRates, rateToHubAt, convertAtDate, FALLBACK_USD_PER_UNIT } from '@/shared/fx';

const rates = [
  { date: '2026-05-13', currency: 'SGD', rate: 0.74570, source: 'ECB' },
  { date: '2026-05-24', currency: 'SGD', rate: 0.7460, source: 'ECB' }, // newest SGD
  { date: '2026-05-13', currency: 'JPY', rate: 0.00650, source: 'ECB' },
  { date: '2026-05-20', currency: 'JPY', rate: 0.00647, source: 'Yahoo' }, // newest JPY
];

test('latestRateMap picks the most recent date per currency + USD = 1', () => {
  const m = latestRateMap(rates);
  expect(m.get('SGD')).toBeCloseTo(0.7460, 4);
  expect(m.get('JPY')).toBeCloseTo(0.00647, 6);
  expect(m.get('USD')).toBe(1);
});

test('convertViaRates: same currency → identity', () => {
  const m = latestRateMap(rates);
  expect(convertViaRates(123.45, 'USD', 'USD', m)).toBe(123.45);
});

test('convertViaRates pivots through USD using latest rates', () => {
  const m = latestRateMap(rates);
  // 100 USD → SGD = 100 * 1 / 0.7460 ≈ 134.05
  expect(convertViaRates(100, 'USD', 'SGD', m)!).toBeCloseTo(100 / 0.7460, 4);
  // 1000 JPY → USD = 1000 * 0.00647 / 1 = 6.47
  expect(convertViaRates(1000, 'JPY', 'USD', m)!).toBeCloseTo(1000 * 0.00647, 4);
});

test('convertViaRates returns null when a currency is unknown', () => {
  const m = latestRateMap(rates);
  expect(convertViaRates(100, 'USD', 'XYZ', m)).toBeNull();
  expect(convertViaRates(100, 'ABC', 'SGD', m)).toBeNull();
});

test('convertViaRates uses the static rate of a currency without a stored one, side by side with stored rates', () => {
  // The one static table: 1 EUR = 1.087 USD, the same as the write path's.
  expect(convertViaRates(100, 'EUR', 'USD', new Map())).toBeCloseTo(108.7, 6);
  expect(convertViaRates(74.6, 'EUR', 'SGD', latestRateMap(rates))).toBeCloseTo((74.6 * 1.087) / 0.746, 6);
  // Neither stored nor static: no rate, never 1:1.
  expect(convertViaRates(1000, 'KWD', 'USD', new Map())).toBeNull();
  expect(convertViaRates(1000, 'USD', 'KWD', new Map())).toBeNull();
});

// A 'derived' row is a copy older versions saved of the rate a conversion used.
// The write path's lookup never reads one (queries/rates.ts), so a copy of a rate
// since corrected must not show, or convert, here either.
test('latestRateMap ignores derived copies, even when they are newer', () => {
  const m = latestRateMap([
    { date: '2026-05-10', currency: 'KRW', rate: 0.00073, source: 'manual' },   // the corrected rate
    { date: '2026-05-20', currency: 'KRW', rate: 0.0073, source: 'derived' },   // copy of the mistyped one
  ]);
  expect(m.get('KRW')).toBe(0.00073);
});

test('latestRateMap: a currency with only derived rows has no rate', () => {
  const m = latestRateMap([{ date: '2026-05-20', currency: 'THB', rate: 1, source: 'derived' }]);
  expect(m.has('THB')).toBe(false);
  expect(convertViaRates(100, 'THB', 'USD', m)).toBeNull();
});

test('rateToHubAt mirrors the write path: on-or-before, on-or-after, then static fallback', () => {
  const rates = [
    { date: '2026-05-01', currency: 'JPY', rate: 0.0060, source: 'ECB' },
    { date: '2026-05-20', currency: 'JPY', rate: 0.0100, source: 'ECB' },
    { date: '2026-05-10', currency: 'GBP', rate: 9, source: 'derived' },
  ];
  expect(rateToHubAt(rates, 'USD', '2026-05-15')).toBe(1);
  expect(rateToHubAt(rates, 'JPY', '2026-05-15')).toBe(0.0060); // nearest on or before
  expect(rateToHubAt(rates, 'JPY', '2026-04-01')).toBe(0.0060); // falls forward to nearest after
  expect(rateToHubAt(rates, 'GBP', '2026-05-15')).toBe(FALLBACK_USD_PER_UNIT.GBP); // derived skipped, static used
  expect(rateToHubAt(rates, 'KRW', '2026-05-15')).toBeNull(); // neither stored nor static
  expect(convertAtDate(1000, 'JPY', 'USD', rates, '2026-05-20')).toBeCloseTo(10, 6);
  expect(convertAtDate(1000, 'KRW', 'USD', rates, '2026-05-20')).toBeNull();
});
