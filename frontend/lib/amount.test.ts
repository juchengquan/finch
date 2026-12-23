import { test, expect } from 'bun:test';
import {
  AMOUNT_KIND_CLASS,
  amountKindClass,
  amountKindFor,
  amountSign,
  formatAmount,
  plainAmount,
  plainAmountShort,
  wantsSigned,
} from '@/lib/amount';
import { fmtNative } from '@/lib/data';
import { convertViaRates } from '@/shared/fx';
import { MONEY_MASK } from '@/lib/money-mask';

test('every amount kind has a semantic class, no hexes', () => {
  for (const cls of Object.values(AMOUNT_KIND_CLASS)) {
    expect(cls).not.toContain('#');
  }
  expect(amountKindClass('expense')).toBe('text-negative');
  expect(amountKindClass('income')).toBe('text-success');
  expect(amountKindClass('refund')).toBe('text-chart-5');
  expect(amountKindClass('transfer')).toBe('text-chart-4');
  expect(amountKindClass('adjustment')).toBe('text-muted-foreground');
  expect(amountKindClass('neutral')).toBe('text-foreground');
  // A hero card on a coloured background supplies its own text colour.
  expect(amountKindClass('inherit')).toBe('');
  // Default is the plain balance.
  expect(amountKindClass()).toBe('text-foreground');
});

test('transaction kinds map to the amount grammar', () => {
  expect(amountKindFor('expense', -10)).toBe('expense');
  expect(amountKindFor('income', 10)).toBe('income');
  expect(amountKindFor('refund', 10)).toBe('refund');
  expect(amountKindFor('transfer', -10)).toBe('transfer');
  expect(amountKindFor('interledger', 10)).toBe('transfer');
  expect(amountKindFor('adjustment', 3)).toBe('adjustment');
});

test('a row without a kind falls back to its sign', () => {
  expect(amountKindFor(undefined, -5)).toBe('expense');
  expect(amountKindFor(null, 5)).toBe('income');
  expect(amountKindFor(undefined, 0)).toBe('neutral');
});

test('signs: negatives always, positives only when signed, zero never', () => {
  expect(amountSign(-12.5)).toBe('−');
  expect(amountSign(-12.5, true)).toBe('−');
  expect(amountSign(12.5)).toBe('');
  expect(amountSign(12.5, true)).toBe('+');
  expect(amountSign(0)).toBe('');
  expect(amountSign(0, true)).toBe('');
});

test('wantsSigned is the rule Amount uses: only positive, signed, non-zero', () => {
  expect(wantsSigned(12.5)).toBe(false);
  expect(wantsSigned(12.5, true)).toBe(true);
  expect(wantsSigned(-12.5, true)).toBe(false); // the formatter carries the minus
  expect(wantsSigned(0, true)).toBe(false); // deleting the zero guard fails here
});

test('formatAmount formats in the amount’s own currency (no conversion)', () => {
  expect(formatAmount(100, { currency: 'SGD' })).toBe(fmtNative(100, 'SGD'));
  // A converted value is a different figure: only callers that mean to
  // convert (useMoney) should pass the converted number.
  const converted = convertViaRates(100, 'SGD', 'USD', new Map())!;
  expect(fmtNative(converted, 'USD')).not.toBe(formatAmount(100, { currency: 'SGD' }));
});

test('formatAmount carries the currency sign convention', () => {
  expect(formatAmount(-12.5, { currency: 'USD' })).toBe('−$12.50');
  expect(formatAmount(12.5, { currency: 'USD', signed: true })).toBe('+$12.50');
  expect(formatAmount(0, { currency: 'USD' })).toBe('$0.00');
  expect(formatAmount(0, { currency: 'USD', signed: true })).toBe('$0.00');
});

test('privacy mode masks the figure, sign and all', () => {
  expect(formatAmount(-12.5, { currency: 'USD', privacy: true })).toBe(MONEY_MASK);
  expect(formatAmount(0, { currency: 'USD', privacy: true })).toBe(MONEY_MASK);
});

test('a calendar cell’s figure is exact, unsigned, and has cents only when there are any', () => {
  expect([-1850, 9.99, 88.3, 4200.004].map((v) => plainAmount(v, 'USD'))).toEqual(['1,850', '9.99', '88.30', '4,200']);
  expect(plainAmount(-12000.4, 'JPY')).toBe('12,000');
  expect([1850.5, -1234567, 88.3].map(plainAmountShort)).toEqual(['1.85K', '1.23M', '88.3']);
});
