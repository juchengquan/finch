import { test, expect } from 'bun:test';
import { currencyListings, currencyName, rateHistory, rateText } from '@/lib/rate-history';

const rate = (currency: string, date: string, value: number, source: string | null = 'ECB') => ({ currency, date, rate: value, source });
const rates = [
  rate('EUR', '2026-12-20', 1.08),
  rate('EUR', '2026-12-22', 1.07065234847593),
  rate('EUR', '2026-12-23', 9, 'derived'),
  rate('JPY', '2026-12-22', 0.00618390946756539),
  rate('CAD', '2026-12-22', 0.693721817551162),
];

test('history is newest first, without the copies nothing converts with', () => {
  expect(rateHistory(rates, 'EUR').map((r) => r.date)).toEqual(['2026-12-22', '2026-12-20']);
});

test('a rate reads in the direction that is above one, as on iOS', () => {
  expect(rateText(1.07065234847593, 'EUR', 'en')).toBe('1 EUR = 1.07065 USD');
  expect(rateText(0.00618390946756539, 'JPY', 'en')).toBe('1 USD = 161.71 JPY');
  expect(rateText(0.000729927, 'KRW', 'en')).toBe('1 USD = 1,370 KRW');
  // A history keeps the latest rate's direction even where one of its rates crossed over.
  expect(rateText(1.02, 'CHF', 'en', true)).toBe('1 USD = 0.980392 CHF');
});

test('one row per currency, dollar first, including those only the ledger file knows', () => {
  const rows = currencyListings(['USD', 'JPY', 'EUR', 'SGD'], ['CAD', 'EUR'], rates);
  expect(rows.map((r) => [r.code, r.tracked, r.latest?.rate ?? null])).toEqual([
    ['USD', true, null],
    ['CAD', true, 0.693721817551162],
    ['EUR', true, 1.07065234847593],
    ['JPY', false, 0.00618390946756539],
    ['SGD', false, null],
  ]);
});

test('currency names are in the reader’s language; an unknown code stands for itself', () => {
  expect(currencyName('JPY', 'en')).toBe('Japanese Yen');
  expect(currencyName('JPY', 'zh-CN')).toBe('日元');
  expect(currencyName('??', 'en')).toBe('??');
});
