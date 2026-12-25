import { describe, expect, test } from 'bun:test';
import { cleanAmount, cleanBalance, cleanDecimal, shownNumber } from './number-text';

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
    '01.234.567': '1234567', '01.234.567,89': '1234567.89', '01.5': '01.5', '01,234': '1234', '01,234,567': '1234567', '00,125': '0.125', '010,50': '10.50',
  }));

  test('a sign too many does not make it a hundred times as much', () => reads(cleanAmount, {
    '10,50,': '10.50', '0,0064,': '0.0064', '1,234.50,': '1234.50', '1.234,50.': '1234.50', '1.2.3': '1.23',
    '10.50,': '10.50', '10,50.': '10.50', '1,234.50.': '1234.50', '1.0850,': '1.0850', '10.50,.': '10.50',
  }));

  test('a sign too many in the middle never makes thousands that were not typed', () => reads(cleanAmount, {
    '1,2,50': '1.250', '10,5.00': '10.500', '10,5,00': '10.500', '10,50,0': '10.500', '10,50,5': '10.505', '10,5,50': '10.550', '10,50.5': '10.505',
    '1,234.50.5': '1234.505', '10..5': '10.5', '1,234,.5': '1234.5', '1.234.567..5': '1234567.5',
  }));

  test('a sign in front does not make it tiny', () => reads(cleanAmount, {
    'Rs. 1,234.50': '1234.50', 'Fr. 10,50': '10.50', 'Rs. 1234': '1234', '10,50 kr.': '10.50', '.1,234.50': '1234.50', ',10,50': '10.50',
    '.5': '.5', ',5': '.5', '.5,': '.5',
  }));

  test('several points group thousands', () => reads(cleanAmount, {
    '1.234.567': '1234567', '1.234.567.': '1234567', '1.234.56': '1234.56', '1.234.': '1.234', '0.123.456': '0.123456',
  }));

  test('what a Chinese keyboard types', () => reads(cleanAmount, {
    '１０，５０': '10.50', '10。50': '10.50', '10．50': '10.50', '1½': '1',
  }));

  test('without a comma it is as before', () => reads(cleanAmount, {
    '': '', '12': '12', '1.234': '1.234', '10.50': '10.50', '12-3': '123', 'abc': '',
  }));
});

/** The text typed one key at a time into a field, which shows `shownNumber` after each. */
const typedIn = (text: string, read: (text: string) => string, field = '') => {
  for (const key of text) field = shownNumber(field + key, read(field + key));
  return read(field);
};

test('however an amount is written, pasted or typed, and with a stray sign after it, it is the same amount', () => {
  const group = (whole: string, sign: string) => whole.replace(/\B(?=(\d{3})+$)/g, sign);
  const wrong: string[] = [];
  for (const whole of ['0', '7', '10', '999', '1000', '12345', '1234567', '1234567890']) {
    for (const cents of ['5', '50', '05']) {
      for (const [thousands, decimal] of [['', ','], ['', '.'], [',', '.'], ['.', ','], [',', ',']]) {
        for (const stray of ['', ',', '.', ',.', '.,']) {
          const typed = group(whole, thousands) + decimal + cents + stray;
          for (const read of [cleanAmount, cleanDecimal]) {
            for (const got of [read(typed), typedIn(typed, read), typedIn(typed, read, '0')]) {
              if (Number(got) !== Number(`${whole}.${cents}`)) wrong.push(`${typed} → ${got}`);
            }
          }
        }
      }
    }
  }
  expect(wrong).toEqual([]);
});

test('one sign too many anywhere adds or moves no digits: the amount stays below ten times itself', () => {
  const wrong: string[] = [];
  for (const [text, amount] of [['10,50', 10.5], ['10.50', 10.5], ['1234,50', 1234.5], ['1,234.50', 1234.5], ['1.234,50', 1234.5]] as const) {
    for (let at = 1; at <= text.length; at++) {
      for (const stray of [',', '.']) {
        const typed = text.slice(0, at) + stray + text.slice(at);
        for (const got of [cleanAmount(typed), typedIn(typed, cleanAmount)]) {
          if (Number(got) >= amount * 10 || got.replace('.', '') !== text.replace(/[.,]/g, '')) wrong.push(`${typed} → ${got}`);
        }
      }
    }
  }
  expect(wrong).toEqual([]);
});

test('a balance keeps its minus', () => reads(cleanBalance, {
  '-10,50': '-10.50', '-1,234': '-1234', ' -1,234.5': '-1234.5', '-': '-', '--5': '-5', '12-3': '123', '-0,5': '-0.5',
  '－10，50': '-10.50', '−10,50': '-10.50',
}));

test('for a rate one comma is always the decimal sign', () => reads(cleanDecimal, {
  '1,234': '1.234', '0,0064': '0.0064', '1,234.50': '1234.50', '1.234,50': '1234.50', '1,234,567': '1234567', '7.1': '7.1',
  // A stray sign after it is not one more group.
  '1.085.0': '1.0850', '7.123.4': '7.1234', '1.234.567.89': '1234567.89', '1.0850,': '1.0850', '1,0850.': '1.0850', '1,234,': '1.234', '1.234,': '1.234', '10.850,': '10.850',
}));
