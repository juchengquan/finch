import { expect, test } from 'bun:test';
import { limitUse, nextMonthDay } from './credit-card';

test('nextMonthDay: today counts, a past day is next month’s, a short month has its last day', () => {
  const cases: [number, string, string][] = [
    [15, '2026-12-10', '2026-12-15'], [15, '2026-12-15', '2026-12-15'], [15, '2026-12-16', '2027-01-15'],
    [31, '2026-12-31', '2026-12-31'], [31, '2027-01-31', '2027-01-31'], [31, '2027-02-01', '2027-02-28'], [31, '2028-02-10', '2028-02-29'],
    [31, '2027-04-30', '2027-04-30'], [30, '2027-01-31', '2027-02-28'], [29, '2027-02-28', '2027-02-28'], [1, '2026-12-02', '2027-01-01'],
  ];
  for (const [day, today, next] of cases) expect([day, today, nextMonthDay(day, today)]).toEqual([day, today, next]);
});

test('limitUse: left, used up, over, in credit, and a limit of 0', () => {
  expect(limitUse(-842.18, 5000, 'USD')).toEqual({ state: 'left', amount: 4157.82 });
  expect(limitUse(0, 5000, 'USD')).toEqual({ state: 'left', amount: 5000 });
  expect(limitUse(-5000, 5000, 'USD')).toEqual({ state: 'left', amount: 0 });
  expect(limitUse(-5000.01, 5000, 'USD')).toEqual({ state: 'over', amount: 0.01 });
  expect(limitUse(12.5, 5000, 'USD')).toEqual({ state: 'credit', amount: 12.5 });
  expect(limitUse(0, 0, 'USD')).toEqual({ state: 'left', amount: 0 });
  expect(limitUse(-1, 0, 'USD')).toEqual({ state: 'over', amount: 1 });
  // Float dust is not a cent over: 0.1 + 0.2 of 0.3, and a dinar has three decimals.
  expect(limitUse(-(0.1 + 0.2), 0.3, 'USD')).toEqual({ state: 'left', amount: 0 });
  expect(limitUse(-0.001, 0, 'KWD')).toEqual({ state: 'over', amount: 0.001 });
});
