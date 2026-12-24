// The generator also runs after a save, not only on load, where waiting for the next
// load would go wrong: that one may come tomorrow and starts after today, and until it
// runs an auto-post item has no first day, so its past dates read overdue. The native
// sheet does the same on Save.

import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { finchAnswer } from '@/lib/answer.fixtures';
import { useFinanceStore } from '@/lib/store';
import type { ScheduledTemplate } from '@/shared/types/scheduled';
import { _resetStampsForTests, applyServerState, trySync } from '@/lib/store/hydrate';

const g = globalThis as { window?: EventTarget };
let sent: { action: string; args: Record<string, unknown>; origin?: string }[];
let refuse: string | null;
let realFetch: typeof fetch;
let before: ReturnType<typeof useFinanceStore.getState>;

beforeEach(() => {
  setSystemTime(new Date('2026-12-22T12:00:00'));
  _resetStampsForTests();
  realFetch = globalThis.fetch;
  before = useFinanceStore.getState();
  g.window = new EventTarget();
  sent = [];
  refuse = null;
  globalThis.fetch = (async (_: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (body.action) sent.push(body);
    if (body.action === refuse) return finchAnswer('{}', { status: 400 });
    // As the server answers: the scheduled items as saved.
    return finchAnswer(JSON.stringify({ scheduled: useFinanceStore.getState().scheduled }), { status: 200 });
  }) as typeof fetch;
});
afterEach(() => {
  setSystemTime();
  _resetStampsForTests();
  delete g.window;
  globalThis.fetch = realFetch;
  useFinanceStore.setState(before, true);
});

const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
const actions = () => sent.map((s) => s.action);
const store = () => useFinanceStore.getState();
const input = { name: 'Rent', amount: 50, accountId: 'chk', startDate: '2026-10-22', dayOfMonth: 22 };
const has = (over: Partial<ScheduledTemplate> = {}) => useFinanceStore.setState({
  scheduled: [{ id: 's', ...input, type: 'expense', frequency: 'monthly', account: '', autoPost: 0, nextRun: '', lastRun: '', ...over } as ScheduledTemplate],
});

test('a new item due today is booked with the save, and the run is not counted as the user’s change', async () => {
  store().createScheduled(input);
  await settled();
  expect(actions()).toEqual(['createScheduled', 'generateDueScheduled']);
  expect(sent[1]).toEqual({ action: 'generateDueScheduled', args: { today: '2026-12-22' }, origin: 'ambient' });
});

test('an auto-post item is covered from its save, whatever day it is due', async () => {
  store().createScheduled({ ...input, dayOfMonth: 1, autoPost: true });
  await settled();
  expect(actions()).toEqual(['createScheduled', 'generateDueScheduled']);
});

test('one confirmed by hand and not due today asks for nothing more', async () => {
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

test('an edit that makes an item due today, or auto-post, does the same', async () => {
  has({ dayOfMonth: 1 });
  store().updateScheduled('s', { amount: 60 });
  await settled();
  expect(actions()).toEqual(['updateScheduled']);
  store().updateScheduled('s', { dayOfMonth: 22 });
  await settled();
  store().updateScheduled('s', { dayOfMonth: 1, autoPost: 1 });
  await settled();
  expect(actions()).toEqual(['updateScheduled', 'updateScheduled', 'generateDueScheduled', 'updateScheduled', 'generateDueScheduled']);
});

test('so does a form that sends its save itself', async () => {
  has();
  await trySync('updateScheduled', { id: 's', patch: { amount: 60 } });
  await settled();
  expect(actions()).toEqual(['updateScheduled', 'generateDueScheduled']);
});

test('unskipping today’s date books it; another date’s has nothing to wait for', async () => {
  has();
  useFinanceStore.setState({ scheduledSkips: { s: ['2026-11-22', '2026-12-22'] } });
  await store().unskipScheduledOccurrence('s', '2026-11-22');
  await settled();
  expect(actions()).toEqual(['unskipScheduledOccurrence']);
  await store().unskipScheduledOccurrence('s', '2026-12-22');
  await settled();
  expect(actions()).toEqual(['unskipScheduledOccurrence', 'unskipScheduledOccurrence', 'generateDueScheduled']);
});

const item = (over: Partial<ScheduledTemplate> = {}): ScheduledTemplate => ({
  id: 'made', ledgerId: 'personal', name: 'Rent', type: 'expense', amount: 50, frequency: 'monthly', dayOfMonth: 22,
  accountId: 'chk', account: '', autoPost: 0, nextRun: '', lastRun: '', startDate: '2026-10-22', ...over,
} as ScheduledTemplate);
const stamped = (state: object, stamp: string) => finchAnswer(JSON.stringify(state), { status: 200, headers: { 'x-finch-state': stamp } });
const isState = (url: unknown) => String(url).endsWith('/api/state');

// Two situations in which the save's answer is older than what is on screen, so the store
// doesn't have the item: the run after it must still follow the state in its own answer.
// The read states are synthetic: a real later state would hold the item too, but the rule
// is that the answer, not the screen, decides.
for (const kind of ['createScheduled', 'updateScheduled'] as const) {
  for (const how of ['slow save, read shown meanwhile', 'another change refused, its read shown first'] as const) {
    test(`${kind}: the run follows its own answer after ${how}`, async () => {
      let replySave!: (r: Response) => void;
      let replyRead!: (r: Response) => void;
      const heldSave = new Promise<Response>((resolve) => (replySave = resolve));
      const heldRead = new Promise<Response>((resolve) => (replyRead = resolve));
      globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) as { action?: string } : {};
        if (body.action) {
          sent.push(body as never);
          if (body.action === kind) return heldSave;
          if (body.action === 'createTag') return finchAnswer(JSON.stringify({ error: { message: 'no' } }), { status: 400 });
          return finchAnswer('{}', { status: 200 });
        }
        if (isState(url)) return heldRead;
        return finchAnswer('{}', { status: 200 });
      }) as typeof fetch;
      const old = item({ id: 's', dayOfMonth: 1 });
      if (kind === 'updateScheduled') has({ id: 's', dayOfMonth: 1 });
      let refused: Promise<unknown> | null = null;
      if (kind === 'createScheduled') {
        store().createScheduled(input);
        await settled();
      } else {
        void store().updateScheduled('s', { dayOfMonth: 22 });
        await settled();
      }
      const made = kind === 'createScheduled' ? (sent[0].args.id as string) : 's';
      const saved = item(kind === 'createScheduled' ? { id: made } : { id: 's' });
      if (how === 'slow save, read shown meanwhile') {
        // A read stamped later, answering before the save: the screen is left without the item.
        applyServerState({ scheduled: kind === 'createScheduled' ? [] : [old] }, 'srv:8');
      } else {
        refused = trySync('createTag', { name: 'x' });
        await settled();
        replyRead(stamped({ scheduled: kind === 'createScheduled' ? [] : [old] }, 'srv:8'));
        await settled();
      }
      // The save's own answer is older than that read: it isn't put on screen.
      replySave(stamped({ scheduled: [saved] }, 'srv:7'));
      await Promise.all([store().scheduled.length ? Promise.resolve() : Promise.resolve(), refused]);
      await settled();
      expect(actions()).toContain('generateDueScheduled');
      expect(sent.filter((x) => x.action === 'generateDueScheduled')).toHaveLength(1);
    });
  }
}
