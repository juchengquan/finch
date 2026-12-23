// The held-back rates kept beside the ledger: when a new one is believed, and when it is
// forgotten.

import { expect, test } from 'bun:test';
import { agreeing, noteHeld, pruneHeld, type HeldRates } from './held';

const day = (date: string, rate: number) => ({ date, rate });

test('three different days agree when each is within a factor of 3 of the others', () => {
  expect(agreeing([day('2027-03-01', 1.25), day('2027-03-02', 1.2), day('2027-03-03', 1.3)])).toBe(true);
  expect(agreeing([day('2027-03-01', 1), day('2027-03-02', 1), day('2027-03-03', 3)])).toBe(true);
  expect(agreeing([day('2027-03-01', 1), day('2027-03-02', 1), day('2027-03-03', 3.01)])).toBe(false);
  expect(agreeing([day('2027-03-01', 1), day('2027-03-02', 1)])).toBe(false);
  // Only the newest three count: an old outlier is no reason to keep holding.
  expect(agreeing([day('2027-03-01', 100), day('2027-03-02', 1), day('2027-03-03', 1), day('2027-03-04', 1)])).toBe(true);
});

test('one day per date, newest kept, and the same date replaces what it had', () => {
  let h: HeldRates = {};
  h = noteHeld(h, 'EUR', day('2027-03-01', 1.25));
  h = noteHeld(h, 'EUR', day('2027-03-01', 1.3));
  h = noteHeld(h, 'EUR', day('2027-03-02', 1.2));
  expect(h.EUR).toEqual([day('2027-03-01', 1.3), day('2027-03-02', 1.2)]);
});

test('a day more than 90 days ago is forgotten, and so is one after tomorrow', () => {
  const h: HeldRates = {
    EUR: [day('2027-01-29', 1.25), day('2027-01-30', 1.25), day('2027-03-02', 1.25), day('2027-03-03', 1.25)],
    JPY: [day('2099-01-01', 0.006)],
  };
  // The 30th of January is 91 days before the 1st of May: the 31st is 90 days before.
  expect(pruneHeld(h, '2027-05-01')).toEqual({ EUR: [day('2027-03-02', 1.25), day('2027-03-03', 1.25)] });
  const held: HeldRates = { EUR: [day('2027-01-30', 1.25), day('2027-01-31', 1.25)] };
  expect(pruneHeld(held, '2027-05-01')).toEqual({ EUR: [day('2027-01-31', 1.25)] });
});
