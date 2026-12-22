// Saving an item that falls due today books it with the save, not on the next load:
// by then the day may be behind the generator's mark, and never booked. The native
// app does the same when its sheet saves.

import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { useFinanceStore, type ScheduledTemplate } from '@/lib/store';

const g = globalThis as { window?: EventTarget };
let sent: { action: string; args: Record<string, unknown>; origin?: string }[];
let refuse: string | null;
let realFetch: typeof fetch;
let before: ReturnType<typeof useFinanceStore.getState>;

beforeEach(() => {
  setSystemTime(new Date('2026-12-22T12:00:00'));
  realFetch = globalThis.fetch;
  before = useFinanceStore.getState();
  g.window = new EventTarget();
  sent = [];
  refuse = null;
  globalThis.fetch = (async (_: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (body.action) sent.push(body);
    return body.action === refuse ? new Response('{}', { status: 400 }) : new Response('{}', { status: 200 });
  }) as typeof fetch;
});
afterEach(() => {
  setSystemTime();
  delete g.window;
  globalThis.fetch = realFetch;
  useFinanceStore.setState(before, true);
});

const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
const actions = () => sent.map((s) => s.action);
const store = () => useFinanceStore.getState();
const input = { name: 'Rent', amount: 50, accountId: 'chk', startDate: '2026-10-22', dayOfMonth: 22 };

test('a new item due today is booked with the save, and the run is not counted as the user’s change', async () => {
  store().createScheduled(input);
  await settled();
  expect(actions()).toEqual(['createScheduled', 'generateDueScheduled']);
  expect(sent[1]).toEqual({ action: 'generateDueScheduled', args: { today: '2026-12-22' }, origin: 'ambient' });
});

test('one that is not due today asks for nothing more', async () => {
  store().createScheduled({ ...input, dayOfMonth: 21 });
  store().createScheduled({ ...input, startDate: '2026-12-23' });
  await settled();
  expect(actions()).toEqual(['createScheduled', 'createScheduled']);
});

test('nor does a save that was refused', async () => {
  refuse = 'createScheduled';
  store().createScheduled(input);
  await settled();
  expect(actions()).toEqual(['createScheduled']);
});

test('an edit that makes an item due today does the same', async () => {
  useFinanceStore.setState({
    scheduled: [{ id: 's', ...input, type: 'expense', frequency: 'monthly', dayOfMonth: 1, account: '', autoPost: 0, nextRun: '', lastRun: '' } as ScheduledTemplate],
  });
  store().updateScheduled('s', { amount: 60 });
  await settled();
  expect(actions()).toEqual(['updateScheduled']);
  store().updateScheduled('s', { dayOfMonth: 22 });
  await settled();
  expect(actions()).toEqual(['updateScheduled', 'updateScheduled', 'generateDueScheduled']);
});
