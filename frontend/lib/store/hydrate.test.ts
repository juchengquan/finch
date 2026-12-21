import { afterEach, beforeEach, expect, test } from 'bun:test';
import { syncMutation, SYNC_FAILED_EVENT } from './hydrate';
import { useFinanceStore } from './index';

// syncMutation only runs in a browser; give it a window to dispatch on.
const g = globalThis as { window?: EventTarget };

let respond: () => Response;
let realFetch: typeof fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
  g.window = new EventTarget();
  respond = () => new Response('{}', { status: 200 });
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
    new Response(
      JSON.stringify({
        error: { message: 'This looks like a duplicate', code: 'error.duplicate.txn', params: {} },
      }),
      { status: 409 },
    );
  const failed = nextSyncFailure();
  const logged = console.error;
  console.error = () => {};
  try {
    syncMutation('addTransaction', { amount: -5 });
    const e = await failed;
    expect(e.detail.action).toBe('addTransaction');
    expect(e.detail.error.message).toBe('This looks like a duplicate');
    expect(e.detail.error.code).toBe('error.duplicate.txn');
  } finally {
    console.error = logged;
  }
});

test('an accepted mutation replaces the store with the server state and announces nothing', async () => {
  respond = () => new Response(JSON.stringify({ transactions: [] }), { status: 200 });
  let announced = false;
  g.window!.addEventListener(SYNC_FAILED_EVENT, () => (announced = true));
  syncMutation('setBackupRetention', { retention: 30 });
  await new Promise((r) => setTimeout(r, 10));
  expect(useFinanceStore.getState().transactions).toEqual([]);
  expect(announced).toBe(false);
});

test('a legacy skippedLocked count is ignored (nothing is locked now)', async () => {
  respond = () =>
    new Response(JSON.stringify({ transactions: [] }), {
      status: 200,
      headers: { 'x-finch-skipped-locked': '2' },
    });
  syncMutation('bulkRecategorize', { ids: ['a', 'b', 'c'], categoryId: 'food' });
  await new Promise((r) => setTimeout(r, 10));
  expect(useFinanceStore.getState().transactions).toEqual([]);
});
