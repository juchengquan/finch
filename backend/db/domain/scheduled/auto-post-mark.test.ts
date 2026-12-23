// The day the generator last ran (app_state `scheduledAutoPostThrough`), shared
// with the native app: what is before it is settled, and never generated again.
// FinchCore's AutoPostDueTests drive the same rules through the app's generator,
// and GenerateDueTests through this one's mirror.

import { test, expect } from 'bun:test';
import { applyMutation } from '@/backend/db/mutate';
import { seededAndAudited } from '@/backend/db/core/test-utils';
import type { Exec } from '@/backend/db/core/repo';
import { projectState } from '@/backend/db/state';
import { resumeOccurrence, scheduledPostedMap } from '@/shared/select';

const MARK = 'scheduledAutoPostThrough';
const SINCE = 'scheduledAutoPostSince';
const REFUSED = 'scheduledRefused';

/** A ledger with none of the seed's own templates. */
async function ledger(): Promise<Exec> {
  const exec = await seededAndAudited();
  await exec('DELETE FROM scheduled_templates');
  return exec;
}
/** What the native app leaves: its values are JSON, like this. */
const store = (exec: Exec, key: string, value: unknown) =>
  exec("INSERT INTO app_state (key,value,created_at,updated_at) VALUES (?, ?, 'x', 'x')", [key, JSON.stringify(value)]);
async function stored(exec: Exec, key: string): Promise<unknown> {
  const [row] = await exec('SELECT value FROM app_state WHERE key = ?', [key]);
  return row ? JSON.parse(String(row.value)) : null;
}
const create = (exec: Exec, id: string, over: Record<string, unknown> = {}) =>
  applyMutation(exec, 'createScheduled', {
    id, ledgerId: 'personal', name: id, type: 'expense', amount: 50, frequency: 'monthly', dayOfMonth: 1,
    accountId: 'chk', autoPost: true, startDate: '2025-01-01', ...over,
  });
const load = (exec: Exec, today: string) => applyMutation(exec, 'generateDueScheduled', { today, time: '09:00' });
const booked = async (exec: Exec, id: string) =>
  (await exec('SELECT COALESCE(occurrence_date, date) AS d FROM entries WHERE source_template_id = ? ORDER BY 1', [id])).map((r) => String(r.d));
const balance = async (exec: Exec) => Number((await exec("SELECT current_balance AS b FROM accounts WHERE id = 'chk'"))[0].b);
/** The date the item's row prints, and Post acts on. */
async function next(exec: Exec, id: string, today: string) {
  const state = await projectState(exec);
  return resumeOccurrence(state.scheduled.find((t) => t.id === id)!, scheduledPostedMap(state.transactions), state.scheduledSkips[id], today);
}

test('a ledger the native app settled gains no old entries on load, and no balance moves', async () => {
  const exec = await ledger();
  await create(exec, 'auto');
  await create(exec, 'manual', { autoPost: false });
  await create(exec, 'move', { type: 'transfer', accountId: 'sav', fromAccountId: 'chk' });
  await store(exec, MARK, '2026-12-10');
  const before = await balance(exec);
  await load(exec, '2026-12-22');
  expect([await booked(exec, 'auto'), await booked(exec, 'manual'), await booked(exec, 'move')]).toEqual([[], [], []]);
  expect(await balance(exec)).toBe(before);
  expect(await stored(exec, MARK)).toBe('2026-12-22');
});

test('from the day after the mark on, what fell due is caught up', async () => {
  const exec = await ledger();
  await create(exec, 'daily', { frequency: 'daily', startDate: '2026-12-01' });
  await store(exec, MARK, '2026-12-19');
  await load(exec, '2026-12-22');
  expect(await booked(exec, 'daily')).toEqual(['2026-12-20', '2026-12-21', '2026-12-22']);
  await load(exec, '2026-12-23');
  expect((await booked(exec, 'daily')).at(-1)).toBe('2026-12-23');
  expect(await stored(exec, MARK)).toBe('2026-12-23');
});

test('changing an item’s day or amount books none of the months already paid again', async () => {
  const exec = await ledger();
  await create(exec, 'rent', { amount: 1850, startDate: '2026-10-01' });
  await load(exec, '2026-12-22');
  const paid = ['2026-10-01', '2026-11-01', '2026-12-01'];
  expect(await booked(exec, 'rent')).toEqual(paid);
  const before = await balance(exec);

  await applyMutation(exec, 'updateScheduled', { id: 'rent', patch: { dayOfMonth: 3, amount: 1900 } });
  await load(exec, '2026-12-22');
  await load(exec, '2026-12-31');
  expect(await booked(exec, 'rent')).toEqual(paid);
  expect(await balance(exec)).toBe(before);
  // Only the date after the last payment reads overdue, as on iOS; October's and
  // November's new dates do not.
  expect(await next(exec, 'rent', '2026-12-31')).toBe('2026-12-03');
  await load(exec, '2027-01-04');
  expect(await booked(exec, 'rent')).toEqual([...paid, '2027-01-03']);
  expect(await balance(exec)).toBeCloseTo(before - 1900, 2);
});

test('a ledger without a mark catches up from each start, and is marked', async () => {
  const exec = await ledger();
  await create(exec, 'rent', { startDate: '2026-10-01' });
  await load(exec, '2026-12-22');
  expect(await booked(exec, 'rent')).toEqual(['2026-10-01', '2026-11-01', '2026-12-01']);
  expect(await stored(exec, MARK)).toBe('2026-12-22');
});

test('the mark’s own day is covered again: an item added after that day’s run still gets it', async () => {
  const exec = await ledger();
  await load(exec, '2026-12-22');
  await create(exec, 'today', { dayOfMonth: 22, startDate: '2026-10-22' });
  await load(exec, '2026-12-22');
  await load(exec, '2026-12-22');
  expect(await booked(exec, 'today')).toEqual(['2026-12-22']);
});

test('the mark never moves back, and an unreadable day neither sets it nor breaks a load', async () => {
  const exec = await ledger();
  await store(exec, MARK, '2026-12-22');
  await create(exec, 'rent', { startDate: '2026-10-01' });
  await load(exec, '2026-12-05');
  expect(await stored(exec, MARK)).toBe('2026-12-22');
  await load(exec, 'garbage');
  expect(await stored(exec, MARK)).toBe('2026-12-22');
  expect(await booked(exec, 'rent')).toEqual([]);

  // A mark that is not a day is no mark.
  await exec("UPDATE app_state SET value = '\"soon\"' WHERE key = ?", [MARK]);
  await load(exec, '2026-12-22');
  expect(await booked(exec, 'rent')).toEqual(['2026-10-01', '2026-11-01', '2026-12-01']);
});

test('posting one date by hand leaves the mark alone: the other items are still to be caught up', async () => {
  const exec = await ledger();
  await store(exec, MARK, '2026-11-30');
  await create(exec, 'a');
  await create(exec, 'b');
  await applyMutation(exec, 'postScheduled', { templateId: 'a', date: '2026-12-22', occurrenceDate: '2026-12-01' });
  expect(await stored(exec, MARK)).toBe('2026-11-30');
  await load(exec, '2026-12-22');
  expect([await booked(exec, 'a'), await booked(exec, 'b')]).toEqual([['2026-12-01'], ['2026-12-01']]);
});

test('an item covered from a day on is not overdue for the dates before it', async () => {
  const exec = await ledger();
  await load(exec, '2026-12-10');
  await create(exec, 'auto');
  await create(exec, 'manual', { autoPost: false });
  await load(exec, '2026-12-22');
  expect(await stored(exec, SINCE)).toEqual({ auto: '2026-12-11' });
  expect(await next(exec, 'auto', '2026-12-22')).toBe('2027-01-01');
  // One added later starts later, and the first keeps its day.
  await create(exec, 'another');
  await load(exec, '2026-12-23');
  expect(await stored(exec, SINCE)).toEqual({ another: '2026-12-23', auto: '2026-12-11' });
  // Switched off it is dropped, so switching it on again starts afresh.
  await applyMutation(exec, 'updateScheduled', { id: 'auto', patch: { autoPost: 0 } });
  await load(exec, '2026-12-24');
  expect(await stored(exec, SINCE)).toEqual({ another: '2026-12-23' });
});

test('the first catch-up covers an item from its start, so a date it could not book stays owed', async () => {
  const exec = await ledger();
  await exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at) VALUES ('krw','personal','Seoul','cash','KRW',0,99,1,1,'x','x')",
  );
  await create(exec, 'seoul', { accountId: 'krw', startDate: '2026-11-01' });
  await load(exec, '2026-12-22');
  await load(exec, '2026-12-23');
  expect(await booked(exec, 'seoul')).toEqual([]);
  expect(await stored(exec, SINCE)).toEqual({ seoul: '2026-11-01' });
  expect(await next(exec, 'seoul', '2026-12-23')).toBe('2026-11-01');
});

test('a date without a rate is written down until it is posted, skipped, or its item is gone', async () => {
  const exec = await ledger();
  await exec(
    "INSERT INTO accounts (id,ledger_id,name,type,currency,current_balance,sort_order,include_in_net_worth,is_active,created_at,updated_at) VALUES ('krw','personal','Seoul','cash','KRW',0,99,1,1,'x','x')",
  );
  await create(exec, 'usd', { startDate: '2026-10-01' });
  await create(exec, 'seoul', { accountId: 'krw', autoPost: false, startDate: '2026-09-01' });
  await load(exec, '2026-11-20');
  expect(await stored(exec, REFUSED)).toEqual({ seoul: ['2026-09-01', '2026-10-01', '2026-11-01'] });
  // A later one joins them.
  await load(exec, '2026-12-01');
  expect(await stored(exec, REFUSED)).toEqual({ seoul: ['2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01'] });

  // With a rate, today's is booked on the same day's next run; the older ones wait.
  await applyMutation(exec, 'setExchangeRate', { date: '2026-12-01', currency: 'KRW', rate: 0.0007 });
  await applyMutation(exec, 'skipScheduledOccurrence', { templateId: 'seoul', date: '2026-09-01' });
  await applyMutation(exec, 'postScheduled', { templateId: 'seoul', date: '2026-12-01', occurrenceDate: '2026-10-01' });
  await load(exec, '2026-12-01');
  expect(await booked(exec, 'seoul')).toEqual(['2026-10-01', '2026-12-01']);
  expect(await stored(exec, REFUSED)).toEqual({ seoul: ['2026-11-01'] });
  await applyMutation(exec, 'deleteScheduled', { id: 'seoul' });
  await load(exec, '2026-12-02');
  expect(await stored(exec, REFUSED)).toEqual({});
});

test('a load with nothing new writes nothing', async () => {
  const exec = await ledger();
  await create(exec, 'rent', { startDate: '2026-10-01' });
  await load(exec, '2026-12-22');
  await exec("UPDATE app_state SET updated_at = 'sentinel'");
  await load(exec, '2026-12-22');
  expect(await exec("SELECT key FROM app_state WHERE updated_at <> 'sentinel'")).toEqual([]);
});
