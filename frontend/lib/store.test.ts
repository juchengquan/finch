import { afterEach, beforeEach, test, expect } from 'bun:test';
import { BASE_PATH } from '@/lib/base-path';
import { useFinanceStore } from '@/lib/store';

// `syncMutation` short-circuits when `typeof window === 'undefined'`, so
// install a window-shaped object before exercising the action.
const g = globalThis as { window?: EventTarget };

type FetchCall = { url: string; init?: RequestInit };
let calls: FetchCall[];

let realFetch: typeof fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
  g.window = new EventTarget();
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
});

afterEach(() => {
  delete g.window;
  globalThis.fetch = realFetch;
});

test('unarchiveAccount store action fires syncMutation with the right name + payload', async () => {
  useFinanceStore.getState().unarchiveAccount('acct-xyz');
  // syncMutation is async: void import(...) → mutate(...) → setState(...).
  // Wait a few macrotask cycles so the chain settles.
  await new Promise((r) => setTimeout(r, 10));
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe(`${BASE_PATH}/api/mutate`);
  expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
    action: 'unarchiveAccount',
    args: { id: 'acct-xyz' },
  });
});

test('reset returns the server sync outcome instead of firing and forgetting', async () => {
  const result = await useFinanceStore.getState().reset();
  expect(result).toEqual({ ok: true });
  expect(calls).toHaveLength(1);
  expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ action: 'reset' });
});

test('createScheduled carries the ledger id on the optimistic template', async () => {
  const id = useFinanceStore.getState().createScheduled({
    name: 'Rent', type: 'expense', amount: 1200, accountId: 'chk', ledgerId: 'family',
  });
  await new Promise((r) => setTimeout(r, 10));
  const created = useFinanceStore.getState().scheduled.find((t) => t.id === id);
  expect(created?.ledgerId).toBe('family');
  expect(calls).toHaveLength(1);
  const body = JSON.parse(String(calls[0]!.init?.body));
  expect(body.action).toBe('createScheduled');
  expect(body.args.ledgerId).toBe('family');
});

test('updateTransaction maps pending to status and sends null for cleared note/time', async () => {
  useFinanceStore.getState().updateTransaction('t-1', {
    pending: true,
    note: undefined,
    time: undefined,
  });
  await new Promise((r) => setTimeout(r, 10));
  expect(calls).toHaveLength(1);
  const body = JSON.parse(String(calls[0]!.init?.body));
  expect(body.action).toBe('updateTransaction');
  expect(body.args).toEqual({
    id: 't-1',
    patch: { status: 'pending', note: null, time: null },
  });
});

test('updateTransaction leaves absent note/time out of a partial patch', async () => {
  useFinanceStore.getState().updateTransaction('t-1', { category: 'food' });
  await new Promise((r) => setTimeout(r, 10));
  const body = JSON.parse(String(calls[0]!.init?.body));
  expect(body.args).toEqual({ id: 't-1', patch: { category: 'food' } });
});

test('updateScheduled sends account changes with the patch', async () => {
  useFinanceStore.getState().updateScheduled('sch-1', { accountId: 'sav', fromAccountId: 'chk' });
  await new Promise((r) => setTimeout(r, 10));
  expect(calls).toHaveLength(1);
  const body = JSON.parse(String(calls[0]!.init?.body));
  expect(body.action).toBe('updateScheduled');
  expect(body.args).toEqual({
    id: 'sch-1',
    patch: { accountId: 'sav', fromAccountId: 'chk' },
  });
});
