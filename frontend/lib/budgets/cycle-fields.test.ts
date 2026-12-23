// The budget fields that came over from iOS, through the write path: a cycle change that
// keeps the turnover time, the end of a budget, and the limit on what it carries over.

import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { ledgerFile } from '../db/ledger-file.fixtures';

const { act, refusal, sql, add, state } = ledgerFile();

beforeEach(() => { setSystemTime(new Date('2026-12-23T04:00:00Z')); });
afterEach(() => { setSystemTime(); });

const create = (over: Record<string, unknown> = {}) =>
  act('createBudget', { id: 'b', ledgerId: 'personal', name: 'Food', amount: 100, frequency: 'monthly', startDate: '2026-11-01', rollover: 1, categoryIds: ['food'], ...over });
const row = async (columns: string) => (await sql(`SELECT ${columns} FROM budgets WHERE id = 'b'`))[0];
const cycle = (patch: Record<string, unknown>) => refusal('updateBudgetCycle', { id: 'b', patch: { frequency: 'weekly', startDate: '2026-12-21', ...patch } });

test('a cycle change keeps what it doesn’t name: turnover time, end and limit', async () => {
  await create({ startTime: '18:00', endDate: '2027-06-30', endTime: '12:00', rolloverLimit: 25 });
  const kept = () => row('start_time AS startTime, end_date AS endDate, end_time AS endTime, rollover_limit AS most');
  const all = { startTime: '18:00', endDate: '2027-06-30', endTime: '12:00', most: 25 };
  expect(await cycle({})).toBe('done');
  expect(await kept()).toEqual(all);
  expect(await cycle({ startTime: null })).toBe('done');
  expect(await kept()).toEqual({ ...all, startTime: null });
  expect(await cycle({ startTime: '07:30', endDate: null, endTime: null })).toBe('done');
  expect(await kept()).toEqual({ startTime: '07:30', endDate: null, endTime: null, most: 25 });
  expect(await cycle({ startTime: '7:30' })).toBe('error.budget.timeFormat');
  expect(await kept()).toMatchObject({ startTime: '07:30' });
});

test('a cycle change starts over: nothing carried, nothing staged', async () => {
  await create();
  await act('updateBudget', { id: 'b', patch: { amount: 300 } });
  expect(await row('carry_forward, pending_amount')).toEqual({ carry_forward: 100, pending_amount: 300 });
  await cycle({});
  expect(await row('amount, carry_forward, pending_amount, start_date')).toEqual({ amount: 100, carry_forward: 0, pending_amount: null, start_date: '2026-12-21' });
});

test('a daily budget carries what is left from day to day, up to its limit', async () => {
  await create({ frequency: 'daily', startDate: '2026-12-20', amount: 10, rolloverLimit: 25 });
  await add({ date: '2026-12-21', amount: -4 });
  // The 20th leaves 10, the 21st 16, the 22nd 26: capped at 25.
  expect(await row('carry_forward, last_rolled_period')).toEqual({ carry_forward: 25, last_rolled_period: '2026-12-22' });
  await add({ date: '2026-12-22', amount: -11, time: '10:00' });
  expect(await row('carry_forward')).toEqual({ carry_forward: 15 });
  // An amount alone is staged, and counts from tomorrow. The switch isn't touched by it.
  await act('updateBudget', { id: 'b', patch: { amount: 20 } });
  expect(await row('amount, pending_amount, rollover, carry_forward')).toEqual({ amount: 10, pending_amount: 20, rollover: 1, carry_forward: 15 });
  setSystemTime(new Date('2026-12-24T04:00:00Z'));
  await state();
  expect(await row('amount, pending_amount, carry_forward')).toEqual({ amount: 20, pending_amount: null, carry_forward: 25 });
});

test('a limit changed later counts from the period in progress; 0 carries nothing, null has no limit', async () => {
  await create({ rolloverLimit: 30 });
  expect(await row('carry_forward')).toEqual({ carry_forward: 30 });
  const nextMonth = async (rolloverLimit: number | null, now: string) => {
    await act('updateBudget', { id: 'b', patch: { rolloverLimit } });
    const before = (await row('carry_forward')).carry_forward;
    setSystemTime(new Date(now));
    await state();
    return [before, (await row('carry_forward')).carry_forward];
  };
  expect(await nextMonth(0, '2027-01-05T04:00:00Z')).toEqual([30, 0]);
  expect(await nextMonth(null, '2027-02-05T04:00:00Z')).toEqual([0, 100]);
  expect(await nextMonth(50, '2027-03-05T04:00:00Z')).toEqual([100, 50]);
});

test('an end date and time are stored, projected and cleared; past it nothing is carried any more', async () => {
  await create({ endDate: '2026-12-31', endTime: '18:00' });
  const shown = async () => { const b = (await state()).budgets.find((x) => x.id === 'b')!; return [b.endDate, b.endTime]; };
  expect(await shown()).toEqual(['2026-12-31', '18:00']);
  await act('updateBudget', { id: 'b', patch: { name: 'Eating' } });
  expect(await shown()).toEqual(['2026-12-31', '18:00']);
  setSystemTime(new Date('2027-01-05T04:00:00Z'));
  await state();
  expect(await row('carry_forward, last_rolled_period')).toEqual({ carry_forward: 100, last_rolled_period: '2026-11-01' });
  await act('updateBudget', { id: 'b', patch: { endDate: null, endTime: null } });
  expect((await shown()).every((v) => v == null)).toBe(true);
  expect(await row('carry_forward, last_rolled_period')).toEqual({ carry_forward: 200, last_rolled_period: '2026-12-01' });
});
