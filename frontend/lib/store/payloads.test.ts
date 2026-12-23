// What the store sends for the actions that came with the new forms, and what it does with
// the answers: the store and the server only meet in these requests.

import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { MUTATION_COUNT_HEADER } from '@/lib/mutation-count';
import { UNDO_HEADER } from '@/lib/undo';
import { useFinanceStore, type Tx } from '@/lib/store';
import { SYNC_FAILED_EVENT } from './hydrate';
import { undoShown } from './undo-offer';

const g = globalThis as { window?: EventTarget };
let sent: { action: string; args: Record<string, unknown> }[];
let answer: (action: string) => Response;
let realFetch: typeof fetch;
let before: ReturnType<typeof useFinanceStore.getState>;
const store = () => useFinanceStore.getState();
const ok = (headers: Record<string, string> = {}, body: unknown = {}) => new Response(JSON.stringify(body), { status: 200, headers });

beforeEach(() => {
  setSystemTime(new Date('2026-12-22T23:30:00'));
  realFetch = globalThis.fetch;
  before = store();
  g.window = new EventTarget();
  sent = [];
  answer = () => ok();
  globalThis.fetch = (async (_: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (!body.action) return ok();
    sent.push({ action: body.action, args: body.args });
    return answer(body.action);
  }) as typeof fetch;
});
afterEach(() => {
  setSystemTime();
  delete g.window;
  globalThis.fetch = realFetch;
  useFinanceStore.setState(before, true);
});
const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
const draft = { merchant: 'Cafe', category: 'food', amount: -5, account: 'cc', date: '2026-06-01', ledgerId: 'personal', pending: false };

test('an add says everything the form can: split, tags, status, scheduled date', async () => {
  await store().addTransactionWithAttachments({
    ...draft, amount: -6.5, nativeAmount: -1000, currency: 'JPY', pending: true, tags: ['t1'], newTags: [{ id: 't2', name: 'New' }],
    splits: [{ id: 'x', categoryId: 'food', amount: -400, amountBase: -2.6, description: 'bread' }, { id: 'y', categoryId: null, amount: -600, amountBase: -3.9, description: null }],
    sourceTemplateId: 's', occurrenceDate: '2026-05-31',
  }, [], 'e-abc-0123456789ab');
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ action: 'addTransaction', args: {
    id: 'e-abc-0123456789ab', amount: -1000, currency: 'JPY', status: 'pending', tagIds: ['t1'], newTags: [{ id: 't2', name: 'New' }],
    splits: [{ categoryId: 'food', amount: -400, description: 'bread' }, { categoryId: null, amount: -600, description: null }],
    sourceTemplateId: 's', occurrenceDate: '2026-05-31', expectOpen: true,
  } });
  // One that is for no scheduled date doesn't ask for the check, and says nothing it hasn't.
  store().addTransaction(draft);
  await settled();
  expect(Object.keys(sent[1].args).filter((key) => ['splits', 'expectOpen', 'sourceTemplateId', 'newTags', 'tagIds', 'id'].includes(key))).toEqual([]);
});

test('every way of deleting has the scheduled date skipped, by the day it is here', async () => {
  answer = () => ok({ [UNDO_HEADER]: 'token', [MUTATION_COUNT_HEADER]: '2' });
  const results = [await store().deleteTransaction('p1'), await store().deleteTransfer('e1'), await store().cancelPending('p2'), await store().deleteTransactions(['a', 'b'])];
  expect(sent).toEqual([
    ...['p1', 'e1', 'p2'].map((id) => ({ action: 'deleteTransactionSkippingOccurrence', args: { id, today: '2026-12-22' } })),
    { action: 'deleteTransactions', args: { ids: ['a', 'b'], today: '2026-12-22' } },
  ]);
  for (const result of results) expect(result).toMatchObject({ ok: true, undo: 'token', count: 2 });
});

test('several are not taken off the list before the server has done it; a refusal leaves them', async () => {
  const rows = ['a', 'b'].map((id) => ({ ...draft, id, entryId: `e-${id}` } as Tx));
  useFinanceStore.setState({ transactions: rows });
  answer = () => new Response(JSON.stringify({ error: { message: 'no', code: 'error.invalidArgs' } }), { status: 400 });
  const running = store().deleteTransactions(['a', 'b']);
  expect(store().transactions).toBe(rows);
  expect((await running).ok).toBe(false);
  expect(store().transactions.map((t) => t.id)).toEqual(['a', 'b']);
});

test('nothing picked asks for nothing', async () => {
  expect(await store().bulkRecategorize([], 'food')).toEqual({ ok: true, count: 0 });
  expect(sent).toEqual([]);
});

test('an order is written row by row, groups first, and stops at the first refusal', async () => {
  const changes = {
    groups: [{ id: 'g1', patch: { sortOrder: 1 } }],
    accounts: [{ id: 'a1', patch: { sortOrder: 0, groupId: 'g1' } }, { id: 'a2', patch: { sortOrder: 1 } }],
  };
  expect((await store().saveAccountOrder(changes)).ok).toBe(true);
  const all = [
    { action: 'updateAccountGroup', args: changes.groups[0] }, { action: 'updateAccount', args: changes.accounts[0] }, { action: 'updateAccount', args: changes.accounts[1] },
  ];
  expect(sent).toEqual(all);
  sent = [];
  let told = 0;
  g.window!.addEventListener(SYNC_FAILED_EVENT, () => { told++; });
  answer = (action) => (action === 'updateAccount' ? new Response('{}', { status: 400 }) : ok());
  expect((await store().saveAccountOrder(changes)).ok).toBe(false);
  expect(sent).toEqual(all.slice(0, 2));
  expect(told).toBe(1);
  sent = [];
  expect(await store().saveAccountOrder({ groups: [], accounts: [] })).toEqual({ ok: true });
  expect(sent).toEqual([]);
});

test('an Undo on screen goes with another change made here, but not with a mark, a refusal or finch’s own run', async () => {
  let closed = 0;
  const offer = () => { closed = 0; undoShown(() => { closed++; }); };
  offer();
  store().setCleared('p1', true);
  await store().markAllReviewed('personal', { entryIds: [] });
  await settled();
  // All marked at once is a change; the server ends the offer for it too.
  expect(closed).toBe(1);
  offer();
  store().setCleared('p1', false);
  await settled();
  expect(closed).toBe(0);
  answer = () => new Response('{}', { status: 400 });
  await store().bulkRecategorize(['p1'], 'food');
  expect(closed).toBe(0);
  answer = () => ok();
  await store().bulkRecategorize(['p1'], 'food');
  expect(closed).toBe(1);
  offer();
  const second = undoShown(() => {});
  expect(closed).toBe(1);
  second();
});
