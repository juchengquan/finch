import { describe, expect, test } from 'bun:test';
import { FINEST_MINOR_UNITS, halfMinorUnit, minorUnits, MINOR_UNIT_EXCEPTIONS } from '@/shared/currency';
import { r2, roundSum, roundToMinorUnits } from '@/shared/round';
import { fmtNative } from './data';

describe('ISO 4217 minor units', () => {
  test('zero-decimal currencies', () => {
    for (const code of ['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'UGX', 'XOF']) {
      expect(minorUnits(code)).toBe(0);
    }
  });

  test('three-decimal currencies', () => {
    for (const code of ['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']) {
      expect(minorUnits(code)).toBe(3);
    }
  });

  test('default is two, unknown included', () => {
    expect(minorUnits('USD')).toBe(2);
    expect(minorUnits('EUR')).toBe(2);
    expect(minorUnits('ZZZ')).toBe(2);
  });

  test('exceptions table lists only non-2 values', () => {
    // 2 belongs to the default case; a 2 in the table is dead weight that can drift.
    for (const [code, digits] of Object.entries(MINOR_UNIT_EXCEPTIONS)) {
      expect(digits === 0 || digits === 3).toBe(true);
      expect(code).toMatch(/^[A-Z]{3}$/);
    }
  });
});

describe('halfMinorUnit', () => {
  test('is half the smallest unit, and exactly 0.005 for two-decimal codes', () => {
    expect(halfMinorUnit('JPY')).toBe(0.5);
    expect(halfMinorUnit('USD')).toBe(0.005);
    expect(halfMinorUnit('ZZZ')).toBe(0.005);
    expect(halfMinorUnit('BHD')).toBe(0.0005);
  });
});

describe('fmtNative follows the table', () => {
  test('zero-decimal currency shows no cents', () => {
    // KRW fell into the "everything but JPY gets 2 digits" bucket before.
    expect(fmtNative(1234, 'KRW')).not.toContain('.');
  });

  test('three-decimal currency keeps its third digit', () => {
    expect(fmtNative(1.234, 'BHD')).toContain('1.234');
  });

  test('existing behavior unchanged for USD and JPY', () => {
    expect(fmtNative(1234.5, 'USD')).toBe('$1,234.50');
    expect(fmtNative(1234, 'JPY')).toBe('¥1,234');
  });
});

describe('rounding to a currency (#926)', () => {
  test('roundToMinorUnits is r2 to the bit for two-decimal codes', () => {
    for (let i = -20_000; i <= 20_000; i++) {
      const n = i * 0.000_731 - 0.5;
      for (const code of ['USD', 'EUR', 'SGD', 'ZZZ']) expect(Object.is(roundToMinorUnits(n, code), r2(n))).toBe(true);
    }
  });

  test('roundToMinorUnits keeps each currency to its own digits, half away from zero', () => {
    expect(roundToMinorUnits(-1234.5, 'JPY')).toBe(-1235);
    expect(roundToMinorUnits(1.2346, 'BHD')).toBe(1.235);
    expect(roundToMinorUnits(-1.234, 'BHD')).toBe(-1.234);
  });

  test('roundSum is r2 to the bit for a running sum of cents', () => {
    let sum = 0;
    for (let i = 0; i < 5_000; i++) {
      sum += (((i * 7919) % 100_001) - 50_000) / 100;
      expect(Object.is(roundSum(sum), r2(sum))).toBe(true);
    }
  });

  test('the finest minor unit is three', () => {
    expect(FINEST_MINOR_UNITS).toBe(3);
  });
});
