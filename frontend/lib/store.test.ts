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

test('confirmAllPending with a day flips only the rows due by then, and sends that day', async () => {
  const before = useFinanceStore.getState();
  const row = (id: string, date: string, over = {}) =>
    ({ id, merchant: id, category: null, amount: -1, account: 'chk', date, pending: true, ledgerId: 'personal', ...over });
  const rows = [
    row('due', '2026-05-25', { pendingKind: 'upcoming' }), // stale cache: its date has arrived
    row('out', '2026-05-24', { kind: 'transfer', entryId: 'e1' }),
    row('in', '2026-05-24', { kind: 'transfer', entryId: 'e1', amount: 1 }),
    row('later', '2026-05-26'),
    row('elsewhere', '2026-05-24', { ledgerId: 'family' }),
  ];
  const pendingIds = () => useFinanceStore.getState().transactions.filter((t) => t.pending).map((t) => t.id);
  try {
    useFinanceStore.setState({ transactions: rows as never });
    useFinanceStore.getState().confirmAllPending('personal', '2026-05-25');
    expect(pendingIds()).toEqual(['later', 'elsewhere']);
    await new Promise((r) => setTimeout(r, 10));
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      action: 'confirmAllPending', args: { ledgerId: 'personal', dueAsOf: '2026-05-25' },
    });

    // With no day it still confirms the whole ledger.
    useFinanceStore.setState({ transactions: rows as never });
    useFinanceStore.getState().confirmAllPending('personal');
    expect(pendingIds()).toEqual(['elsewhere']);
    await new Promise((r) => setTimeout(r, 10));
    expect(JSON.parse(String(calls[1]!.init?.body)).args).toEqual({ ledgerId: 'personal' });
  } finally {
    useFinanceStore.setState(before, true);
  }
});
