import { describe, expect, test } from 'bun:test';
import { cleanAmount, cleanBalance, cleanDecimal } from './number-text';

const reads = (read: (text: string) => string, cases: Record<string, string>) =>
  expect(Object.fromEntries(Object.keys(cases).map((text) => [text, read(text)]))).toEqual(cases);

describe('an amount', () => {
  test('a comma is the decimal sign', () => reads(cleanAmount, {
    '10,50': '10.50', '0,0064': '0.0064', '10,': '10.', ',5': '.5', '1234,5': '1234.5', '10，50': '10.50', '1 234,50 €': '1234.50',
  }));

  test('one comma with three digits after it groups thousands, where there can be thousands', () => reads(cleanAmount, {
    '1,234': '1234', '12,345': '12345', '123,456': '123456',
    // Nobody writes a thousands sign after a zero or after four digits.
    '0,125': '0.125', '1234,567': '1234.567', ',125': '.125',
    '1,2345': '1.2345',
  }));

  test('of both signs the last one is the decimal sign', () => reads(cleanAmount, {
    '1,234.50': '1234.50', '1.234,50': '1234.50', '1,234,567.89': '1234567.89', '1.234.567,89': '1234567.89',
    '1,234.50 USD': '1234.50', '1.234,': '1234.',
  }));

  test('several commas group thousands', () => reads(cleanAmount, {
    '1,234,567': '1234567', '12,34,567': '1234567',
    '1,234,': '1234.',
  }));

  test('a last comma without three digits after it is the decimal sign: some phones offer no point', () => reads(cleanAmount, {
    '1,234,56': '1234.56', '1,234,5': '1234.5', '1,234,567,89': '1234567.89',
  }));

  test('a zero that was in the field changes nothing', () => reads(cleanAmount, {
    '01,234': '1234', '01,234,567': '1234567', '00,125': '0.125', '010,50': '10.50',
  }));

  test('a sign too many does not make it a hundred times as much', () => reads(cleanAmount, {
    '10,50,': '10.50', '0,0064,': '0.0064', '1,234.50,': '1234.50', '1.234,50.': '1234.50', '1.2.3': '1.23',
    '10.50,': '10.50', '10,50.': '10.50', '1,234.50.': '1234.50', '1.0850,': '1.0850', '10.50,.': '10.50',
  }));

  test('without a comma it is as before', () => reads(cleanAmount, {
    '': '', '12': '12', '1.234': '1.234', '10.50': '10.50', '12-3': '123', 'abc': '',
  }));
});

test('however an amount is written, and with a stray sign after it, it is the same amount', () => {
  const group = (whole: string, sign: string) => whole.replace(/\B(?=(\d{3})+$)/g, sign);
  const wrong: string[] = [];
  for (const whole of ['0', '7', '10', '999', '1000', '12345', '1234567']) {
    for (const cents of ['5', '50', '05']) {
      for (const [thousands, decimal] of [['', ','], ['', '.'], [',', '.'], ['.', ','], [',', ',']]) {
        for (const stray of ['', ',', '.', ',.', '.,']) {
          const typed = group(whole, thousands) + decimal + cents + stray;
          for (const read of [cleanAmount, cleanDecimal]) {
            if (Number(read(typed)) !== Number(`${whole}.${cents}`)) wrong.push(`${typed} → ${read(typed)}`);
          }
        }
      }
    }
  }
  expect(wrong).toEqual([]);
});

test('a balance keeps its minus', () => reads(cleanBalance, {
  '-10,50': '-10.50', '-1,234': '-1234', ' -1,234.5': '-1234.5', '-': '-', '--5': '-5', '12-3': '123', '-0,5': '-0.5',
}));

test('for a rate one comma is always the decimal sign', () => reads(cleanDecimal, {
  '1,234': '1.234', '0,0064': '0.0064', '1,234.50': '1234.50', '1.234,50': '1234.50', '1,234,567': '1234567', '7.1': '7.1',
  // A stray sign after it is not one more group.
  '1.0850,': '1.0850', '1,0850.': '1.0850', '1,234,': '1.234', '1.234,': '1.234', '10.850,': '10.850',
}));
