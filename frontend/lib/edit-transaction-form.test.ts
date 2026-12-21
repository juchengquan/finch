// Money handling in the edit-transaction form: the form edits the transaction
// in its own currency (not the account's blindly), and switching to an account
// in another currency converts the amount at the row's date before saving.

import { test, expect } from 'bun:test';
import type { ExchangeRate } from '@/lib/db/domain/_app/system.types';
import {
  convertAmountAtDate,
  convertOnAccountChange,
  hubRateAtDate,
  initialEditMoney,
} from '@/components/edit-transaction-form';

const rates: ExchangeRate[] = [
  { date: '2026-05-10', currency: 'JPY', rate: 0.0064, source: 'ECB' },
  { date: '2026-05-10', currency: 'JPY', rate: 9.9999, source: 'derived' },
  { date: '2026-05-13', currency: 'JPY', rate: 0.0065, source: 'ECB' },
  { date: '2026-05-13', currency: 'EUR', rate: 1.0872, source: 'ECB' },
];

test('initialEditMoney prefills the native figure in the transaction own currency', () => {
  // The t-jpy-1 shape: ¥3820 on a USD card. The old form labelled this $3820.
  expect(initialEditMoney({ amount: -24.83, nativeAmount: -3820, currency: 'JPY' }, 'USD')).toEqual({
    amount: '3820',
    currency: 'JPY',
  });
  // No typed currency: the account's currency, with its own digits.
  expect(initialEditMoney({ amount: -12.5, currency: undefined }, 'USD')).toEqual({
    amount: '12.50',
    currency: 'USD',
  });
  // 3-decimal currency keeps all three.
  expect(initialEditMoney({ amount: -1.234, currency: 'BHD' }, 'BHD')).toEqual({
    amount: '1.234',
    currency: 'BHD',
  });
});

test('hubRateAtDate mirrors the server lookup: on-or-before, else on-or-after, derived skipped', () => {
  expect(hubRateAtDate(rates, 'USD', '2026-05-13')).toBe(1);
  expect(hubRateAtDate(rates, 'JPY', '2026-05-13')).toBe(0.0065);
  expect(hubRateAtDate(rates, 'JPY', '2026-05-12')).toBe(0.0064); // on-or-before
  expect(hubRateAtDate(rates, 'JPY', '2026-05-01')).toBe(0.0064); // else on-or-after (derived ignored)
  expect(hubRateAtDate(rates, 'XYZ', '2026-05-13')).toBeNull();
});

test('convertAmountAtDate converts through the USD pivot at the row date', () => {
  // ¥3820 at 0.0065 USD/JPY = $24.83.
  expect(convertAmountAtDate(3820, 'JPY', 'USD', '2026-05-13', rates)).toBe(24.83);
  // ¥3820 → € at 1.0872 USD/EUR = €22.839… → €22.84.
  expect(convertAmountAtDate(3820, 'JPY', 'EUR', '2026-05-13', rates)).toBe(22.84);
  expect(convertAmountAtDate(100, 'USD', 'JPY', '2026-05-13', rates)).toBe(15385);
  expect(convertAmountAtDate(50, 'USD', 'USD', '2026-05-13', rates)).toBe(50);
  expect(convertAmountAtDate(10, 'XYZ', 'USD', '2026-05-13', rates)).toBeNull();
});

test('convertOnAccountChange shows the converted figure in the new account currency', () => {
  // Switching the USD card to a EUR account converts ¥3820 to €22.84.
  expect(convertOnAccountChange('3820', 'JPY', 'EUR', '2026-05-13', rates)).toEqual({
    amount: '22.84',
    currency: 'EUR',
  });
  // Same-currency account switch leaves the figure untouched.
  expect(convertOnAccountChange('3820', 'JPY', 'JPY', '2026-05-13', rates)).toEqual({
    amount: '3820',
    currency: 'JPY',
  });
  // The converted amount stays editable in minor units of the new currency.
  expect(convertOnAccountChange('1538.5', 'USD', 'JPY', '2026-05-13', rates)).toEqual({
    amount: '236692',
    currency: 'JPY',
  });
});

test('no rate means no fabricated conversion: the form must ask for an amount', () => {
  // KRW has no rate in the table or the static fallback — never invent one.
  expect(convertAmountAtDate(3820, 'JPY', 'KRW', '2026-05-13', rates)).toBeNull();
  expect(convertOnAccountChange('3820', 'JPY', 'KRW', '2026-05-13', rates)).toBeNull();
  // A currency in the shared static fallback still converts.
  expect(convertAmountAtDate(100, 'USD', 'GBP', '2026-05-13', rates)).toBe(78.99);
});
