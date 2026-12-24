import { afterEach, beforeEach, expect, test } from 'bun:test';
import { finchAnswer } from '@/lib/answer.fixtures';
import { mutationsSettled, savesAnswered, savesOnTheirWay, syncMutation, SYNC_FAILED_EVENT } from './hydrate';
import { _setWaitsForTests } from '@/lib/reach';
import { useFinanceStore } from './index';

// syncMutation only runs in a browser; give it a window to dispatch on.
const g = globalThis as { window?: EventTarget };

let respond: () => Response;
let realFetch: typeof fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
  g.window = new EventTarget();
  respond = () => finchAnswer('{}', { status: 200 });
  globalThis.fetch = (async () => respond()) as unknown as typeof fetch;
});
afterEach(() => {
  delete g.window;
  globalThis.fetch = realFetch;
});

function nextSyncFailure(): Promise<CustomEvent> {
  return new Promise((resolve) => {
    g.window!.addEventListener(SYNC_FAILED_EVENT, (e) => resolve(e as CustomEvent), { once: true });
  });
}

test('a rejected mutation is announced on window, not just logged', async () => {
  respond = () =>
    finchAnswer(
      JSON.stringify({
        error: { message: 'This looks like a duplicate', code: 'error.duplicate.txn', params: {} },
      }),
      { status: 409 },
    );
  const failed = nextSyncFailure();
  const logged = console.error;
  console.error = () => {};
  try {
    syncMutation('addTransaction', { ledgerId: 'personal', merchant: 'x', date: '2026-01-01', amount: -5 });
    const e = await failed;
    expect(e.detail.action).toBe('addTransaction');
    expect(e.detail.error.message).toBe('This looks like a duplicate');
    expect(e.detail.error.code).toBe('error.duplicate.txn');
  } finally {
    console.error = logged;
  }
});

test('an accepted mutation replaces the store with the server state and announces nothing', async () => {
  respond = () => finchAnswer(JSON.stringify({ transactions: [] }), { status: 200 });
  let announced = false;
  g.window!.addEventListener(SYNC_FAILED_EVENT, () => (announced = true));
  syncMutation('setBackupRetention', { retention: 30 });
  await new Promise((r) => setTimeout(r, 10));
  expect(useFinanceStore.getState().transactions).toEqual([]);
  expect(announced).toBe(false);
});

test('a legacy skippedLocked count is ignored (nothing is locked now)', async () => {
  respond = () =>
    finchAnswer(JSON.stringify({ transactions: [] }), {
      status: 200,
      headers: { 'x-finch-skipped-locked': '2' },
    });
  syncMutation('bulkRecategorize', { ids: ['a', 'b', 'c'], categoryId: 'food' });
  await new Promise((r) => setTimeout(r, 10));
  expect(useFinanceStore.getState().transactions).toEqual([]);
});

/** Hold every request; `answer(action)` lets one go. */
function heldRequests() {
  const sent: string[] = [];
  const waiting = new Map<string, (r: Response) => void>();
  globalThis.fetch = ((_: unknown, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string };
    sent.push(action);
    return new Promise<Response>((resolve) => waiting.set(action, resolve));
  }) as unknown as typeof fetch;
  const pause = () => new Promise((r) => setTimeout(r, 10));
  return {
    sent,
    pause,
    answer: async (action: string, status = 200) => {
      waiting.get(action)!(finchAnswer('{}', { status }));
      await pause();
    },
  };
}

const done = () => useFinanceStore.getState().reconcileAccount({
  accountId: 'chk', statementBalance: 10, statementDate: '2026-05-31', postAdjustment: false, expectedAdjustment: 0,
});

for (const [how, status] of [['has arrived', 200], ['has failed', 500]] as const) {
  test(`reconciling waits until the last tick ${how}, then goes ahead`, async () => {
    const { sent, pause, answer } = heldRequests();
    const logged = console.error;
    console.error = () => {};
    try {
      useFinanceStore.getState().setCleared('t1', true);
      const result = done();
      await pause();
      expect(sent).toEqual(['setCleared']);
      await answer('setCleared', status);
      expect(sent).toEqual(['setCleared', 'reconcileAccount']);
      await answer('reconcileAccount');
      expect((await result).ok).toBe(true);
      // Nothing is left to wait for, also after a failure.
      const again = done();
      await pause();
      expect(sent).toHaveLength(3);
      await answer('reconcileAccount');
      await again;
    } finally {
      console.error = logged;
    }
  });
}

test('a mutation the server never answers is waited for only so long', async () => {
  const { pause, answer } = heldRequests();
  const stuck = syncMutation('setCleared', { id: 't1', cleared: true });
  await pause();
  const started = Date.now();
  await mutationsSettled(40);
  expect(Date.now() - started).toBeGreaterThanOrEqual(35);
  expect(Date.now() - started).toBeLessThan(1000);
  await answer('setCleared');
  await stuck;
});

test('savesAnswered waits for a save within the 15 s limit, and not also for one gone silent', async () => {
  _setWaitsForTests({ readLimitMs: 300 });
  const held = new Map<string, () => void>();
  globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
    const { args } = JSON.parse(String(init!.body)) as { args: { name: string } };
    await new Promise<void>((resolve) => held.set(args.name, resolve));
    return finchAnswer('{}', { status: 200 });
  }) as unknown as typeof fetch;
  try {
    const silent = syncMutation('createTag', { name: 'silent' });
    await Bun.sleep(320);
    expect(savesOnTheirWay()).toBe(false);
    const fresh = syncMutation('createTag', { name: 'fresh' });
    await Bun.sleep(5);
    expect(savesOnTheirWay()).toBe(true);
    let done = false;
    const waited = savesAnswered().then(() => { done = true; });
    await Bun.sleep(20);
    expect(done).toBe(false);
    held.get('fresh')!();
    await fresh;
    await Bun.sleep(20);
    expect(done).toBe(true); // at once, not when the limit of the fresh one is over
    held.get('silent')!();
    await Promise.all([silent, waited]);
  } finally {
    _setWaitsForTests(null);
  }
});
